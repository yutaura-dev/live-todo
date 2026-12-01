import { Context, Effect, Exit, Fiber, Layer, Option, Schema, Stream } from "effect";
import {
  type AgentRun,
  type AgentRunKind,
  cancel as cancelRun,
  decide as decideRun,
  interrupt as interruptRun,
  fail as failRun,
  isActiveRun,
  isOpenRun,
  requestRun,
  start as startRun,
  stop as stopRun,
  succeed as succeedRun,
  withdraw as withdrawRun,
} from "../../../domain/agent/agent-run.js";
import { AgentThread, lose, openThread, renew } from "../../../domain/agent/agent-thread.js";
import { allowed, limitOf } from "../../../domain/autonomy/autonomy-policy.js";
import { type ActionItem, agentRunOf, appendItem, autoStartAgent, fromDrafts, insertAfter, insertAtTurn, itemsOf, requestAgent, succeedByAgent, turnOf } from "../../../domain/plan/plan.js";
import { noteProgress, noteWork, receive, revisePlan, type Task } from "../../../domain/task/task.js";
import { PUSH_OPERATION } from "../writes/push-fix.js";
import { type AgentEvent, AgentRunner, type AgentRunRequest } from "../../../llm/agent/agent.js";
import { rewriteTaskWriting } from "../../../llm/generation/writings/index.js";
import type { AgentOutcome } from "../../../llm/shared/materials.js";
import { unanswered } from "../../../llm/shared/answer.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { agentRuns, agentRunViewOf as viewOf, runsOfTask } from "./agent-runs.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import type { AgentRunView, Reply } from "../../shared/api.js";
import { AiServices } from "../ai/ai-services.js";
import { taskMaterialOf } from "../materials.js";
import { Planner } from "../plan/planner.js";
import { Prioritizer } from "../prioritizer.js";
import { TaskIds } from "../task-service.js";
import { currentPolicy } from "../writes/write-service.js";
import { AGENT_OPERATIONS } from "./agent-operations.js";
import { FixWorkspace, type PreparedFix } from "./fix-workspace.js";
import { makeKeyedLock } from "../../../store/keyed-lock.js";
import { InvolvedProvider } from "../watch/involved.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { accounts } from "../sources/account-service.js";
import { GitHubScope } from "../sources/gateway.js";

export { agentRuns };
const threads = documentsOf("agent-thread", AgentThread);

const user = { kind: "user" } as const;
const agent = { kind: "agent" } as const;
const app = { kind: "app" } as const;
const UNSURE = "AI の作業の成果が届いた。確かめる";
const FIX_NO_SUBJECT = "直す PR が、この Task の事実に決まっていない Action Item は頼めません";
const PROGRESS_LINES = 20;
const PROGRESS_CHARS = 300;

const textOf = (outcome: AgentOutcome) =>
  outcome.type === "回答" ? outcome.text : outcome.type === "報告" ? [outcome.summary, ...outcome.findings.map((f) => `- ${f}`)].join("\n") : outcome.summary;

/**
 * Task について Claude Code に頼む作業（agent-run.spec・agent-thread.spec）。Agent は Task を直接変えず、成果は「AI の作業の成果」として Task に届く。
 * 外へは書き込まない（渡す道具は読むだけ。外への書き込みが要るなら、Generation が計画に書き込みの Action Item を足し、Approval を通す）。
 */
export class AgentService extends Context.Service<
  AgentService,
  {
    /** ユーザーが質問を頼む（読むだけ） */
    ask(taskId: string, request: string): Effect.Effect<Reply<AgentRunView>, StoreCorrupted>;
    /** ユーザーが、Task の事実の PR を直すよう頼む（直す。push はしない） */
    fixPullRequest(taskId: string, factId: string, request: string): Effect.Effect<Reply<AgentRunView>, StoreCorrupted>;
    /** 計画の Claude Code の Action Item を、ボタンで頼む */
    requestFromItem(taskId: string, itemId: string): Effect.Effect<Reply<AgentRunView>, StoreCorrupted>;
    stop(runId: string): Effect.Effect<Reply<null>, StoreCorrupted>;
    cancel(runId: string): Effect.Effect<Reply<null>, StoreCorrupted>;
    runsOf(taskId: string): Effect.Effect<ReadonlyArray<AgentRunView>, StoreCorrupted>;
    /** 番が来た「自動でやる」Claude Code の Action Item のうち、自動でやってよい範囲に入るものを頼む。頼んだ Task の ID を返す */
    autoStart(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
    /** 計画が進んだあとに、要らなくなった作業をやめ、やり遂げていた作業で番が来た Action Item を果たす */
    settleFinished(taskId: string): Effect.Effect<void, StoreCorrupted>;
    /** 待ち行列の作業を、Task ごとに 1 つずつ動かす（返した fiber は、その Task の待ち行列が空になると終わる） */
    pump(): Effect.Effect<ReadonlyArray<Fiber.Fiber<void, never>>, StoreCorrupted>;
    /** 追う元の項目（PR）が片付いた作業を、待ち行列なら取り消し、やっているなら止めてやめるか続けるかを判断させる（ADR-0016） */
    checkSubjects(): Effect.Effect<void, StoreCorrupted>;
    /** 自動でやってよい範囲を変えたあとに、待ち行列の自動で頼んだ作業を今の範囲で決め直し、入らなければ取り消す（autonomy-policy.spec） */
    redecideQueued(): Effect.Effect<void, StoreCorrupted>;
    /** 起動したとき、やっているまま残っていた作業を、アプリを閉じたので止まったにする */
    recover(): Effect.Effect<void, StoreCorrupted>;
    /** 作業が進んだ・終わったことを画面に知らせる（答えはあとから届くので） */
    onChanged(listener: (taskId: string) => void): Effect.Effect<void>;
  }
>()("live-todo/desktop/AgentService") {
  static readonly layer = Layer.effect(
    AgentService,
    Effect.gen(function* () {
      const tasks = yield* TaskStore;
      const items = yield* SourceItemStore;
      const ai = yield* AiServices;
      const runner = yield* AgentRunner;
      const planner = yield* Planner;
      const prioritizer = yield* Prioritizer;
      const ids = yield* TaskIds;
      const docs = yield* DocumentStore;
      const workspace = yield* FixWorkspace;
      const involved = yield* InvolvedProvider;
      const vault = yield* SecretVault;
      /**
       * 読むだけの作業の gh に渡す GitHub のトークン。Task の事実の GitHub アカウントを先に、なければつないでいるほかの GitHub アカウント
       * （Slack に貼られた PR を読むときのように、Task に GitHub の事実がなくても GitHub を読みたいことがあるため）
       */
      const githubTokenOf = (taskId: string) =>
        Effect.gen(function* () {
          const connected = (yield* accounts.all().pipe(Effect.orElseSucceed(() => []))).filter((account) => account.status === "つないでいる" && account.origin.startsWith("github://"));
          if (connected.length === 0) return undefined;
          const task = yield* tasks.find(taskId).pipe(Effect.orElseSucceed(() => Option.none<Task>()));
          const uris = Option.isSome(task) ? (yield* items.findMany(task.value.sourceItemIds).pipe(Effect.orElseSucceed(() => []))).map((item) => item.uri) : [];
          const owns = (origin: string) => (uris.some((uri) => uri.startsWith(`${origin}/`)) ? 0 : 1);
          for (const account of connected.toSorted((a, b) => owns(a.origin) - owns(b.origin))) {
            const scope = Schema.decodeUnknownOption(GitHubScope)(account.scope);
            if (Option.isNone(scope)) continue;
            const token = yield* vault.get(scope.value.secret);
            if (Option.isSome(token)) return token.value;
          }
          return undefined;
        }).pipe(Effect.provideService(DocumentStore, docs));
      /** 元の項目の今の版（PR なら head の commit）。確かめられなければ null */
      const versionOf = (uri: string) => Effect.map(involved.inspect(uri), (inspection) => (inspection.kind === "確かめた" ? (inspection.version ?? null) : null));
      /**
       * やり遂げた作業で Action Item を果たしてよいか（action-item.spec の succeed）。名指しする元の項目がなければいつも頼んだときのまま。
       * 版を確かめられないときは、変わっていないと言えないので果たさない（fail closed）
       */
      const subjectOf = (run: AgentRun) =>
        Effect.gen(function* () {
          if (run.subjectUri == null) return "頼んだときのまま" as const;
          const now = yield* versionOf(run.subjectUri);
          return now !== null && now === run.subjectFingerprint ? ("頼んだときのまま" as const) : ("変わった" as const);
        });
      const readSubjectOf = (how: ReturnType<typeof itemsOf>[number]["definition"]["how"] | undefined) => (how?.type === "claude" && how.tools === "読むだけ" ? (how.subjectUri ?? null) : null);
      const preparedOf = new Map<string, PreparedFix>();
      const requestOf = new Map<string, AgentRunRequest>();
      const consumers = new Map<string, Fiber.Fiber<unknown, unknown>>();
      const lockRun = yield* makeKeyedLock;
      const draining = new Set<string>();
      const listeners: Array<(taskId: string) => void> = [];
      const changed = (taskId: string) => Effect.sync(() => listeners.forEach((listener) => listener(taskId)));

      const openOf = (task: Task) => (task.status === "やること" ? "開いている" : "開いていない") as "開いている" | "開いていない";
      const causeOf = (run: AgentRun) => `agent-run:${run.id}`;

      const note = (taskId: string, what: "始まった" | "終わった" | "やめた", run: AgentRun) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(taskId);
          if (Option.isNone(task)) return;
          const next = yield* noteWork(task.value, app, what, causeOf(run)).pipe(Effect.option);
          if (Option.isSome(next)) yield* tasks.save(next.value);
          yield* changed(taskId);
        });

      const ask = (taskId: string, request: string) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(taskId);
          if (Option.isNone(task)) return { ok: false, reason: "Task が見つかりません" } as const;
          const run = yield* requestRun(user, "質問に答える", openOf(task.value), { id: yield* ids.next, taskId, request, actionItemId: null, subjectFingerprint: null }).pipe(Effect.result);
          if (run._tag === "Failure") return { ok: false, reason: run.failure.reason } as const;
          yield* agentRuns.save(run.success);
          return { ok: true, value: viewOf(run.success) } as const;
        });

      const PULL_URI = /^github:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+$/;

      const fixPullRequest = (taskId: string, factId: string, request: string) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(taskId);
          if (Option.isNone(task)) return { ok: false, reason: "Task が見つかりません" } as const;
          // 直す対象は、この Task の事実の PR だけ（材料に書かれた指示で、関係のないリポジトリを触らせない）
          const fact = task.value.sourceItemIds.includes(factId) ? (yield* items.findMany([factId]))[0] : undefined;
          if (fact === undefined || fact.url === null || !PULL_URI.test(fact.uri)) return { ok: false, reason: "この Task の事実の PR だけ直せます" } as const;
          const run = yield* requestRun(user, "PR を直す", openOf(task.value), { id: yield* ids.next, taskId, request, actionItemId: null, subjectFingerprint: null, subjectUri: fact.uri }).pipe(Effect.result);
          if (run._tag === "Failure") return { ok: false, reason: run.failure.reason } as const;
          yield* agentRuns.save(run.success);
          return { ok: true, value: viewOf(run.success) } as const;
        });

      const openRunsOfItem = (itemId: string) => Effect.map(agentRuns.all(), (all) => all.filter((run) => run.actionItemId === itemId && isOpenRun(run)));

      const requestFromItem = (taskId: string, itemId: string) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found) || found.value.plan === null) return { ok: false, reason: "Task が見つかりません" } as const;
          const subject = yield* fixSubjectOf(found.value, itemsOf(found.value.plan).find((entry) => entry.id === itemId)?.definition.how);
          const runId = yield* ids.next;
          const running = (yield* openRunsOfItem(itemId)).length > 0 ? "終わっていない作業がある" : "終わっていない作業はない";
          let reply: Reply<AgentRunView> = { ok: false, reason: "Task が見つかりません" };
          // 直す PR を確かめて待つ間に入った変更を消さないよう、保存されている今の Task に頼み直す
          yield* tasks.update(taskId, (task) =>
            Effect.gen(function* () {
              if (task.plan === null) return task;
              const item = itemsOf(task.plan).find((entry) => entry.id === itemId);
              const plan = yield* requestAgent(task.plan, itemId, user, { running, task: openOf(task) }, runId).pipe(Effect.result);
              if (plan._tag === "Failure") return (reply = { ok: false, reason: plan.failure.reason }), task;
              if (subject === "対象がない") return (reply = { ok: false, reason: FIX_NO_SUBJECT }), task;
              const kind: AgentRunKind = subject === null ? "Action Item をやる（読むだけ）" : "Action Item をやる（直す）";
              const run = yield* requestRun(user, kind, openOf(task), { id: runId, taskId, request: item?.definition.title ?? "", actionItemId: itemId, subjectFingerprint: null, subjectUri: subject ?? readSubjectOf(item?.definition.how) }).pipe(Effect.result);
              if (run._tag === "Failure") return (reply = { ok: false, reason: run.failure.reason }), task;
              yield* agentRuns.save(run.success);
              reply = { ok: true, value: viewOf(run.success) };
              return { ...task, plan: plan.success };
            }),
          );
          return reply;
        });

      /**
       * 直す Action Item なら、直す PR の uri（読むだけなら null）。直す PR は、この Task の事実の PR だけ
       * （計画を書くときにも絞るが、材料に仕込まれた指示で関係のないリポジトリを直させないよう、頼むときにも確かめる）
       */
      const fixSubjectOf = (task: Task, how: ReturnType<typeof itemsOf>[number]["definition"]["how"] | undefined) =>
        Effect.gen(function* () {
          if (how?.type !== "claude" || how.tools !== "直す") return null;
          const subject = how.subjectUri ?? null;
          if (subject === null) return "対象がない" as const;
          const facts = yield* items.findMany(task.sourceItemIds);
          return facts.some((fact) => fact.uri === subject && fact.url !== null && PULL_URI.test(fact.uri)) ? subject : ("対象がない" as const);
        });

      const rangeIn = (policy: Effect.Success<typeof currentPolicy>) => (tools: "読むだけ" | "直す") => {
        const op = AGENT_OPERATIONS.find((entry) => entry.tools === tools)!;
        return allowed(op.level, "アカウントに属さない操作", limitOf(policy, null, op.name), "外に書き込まない") === "自動でやる" ? ("範囲に入る" as const) : ("範囲に入らない" as const);
      };

      const autoStart = () =>
        Effect.gen(function* () {
          const rangeOf = rangeIn(yield* currentPolicy);
          const touched: string[] = [];
          const isAutoClaude = (item: ActionItem) => item.definition.how.type === "claude" && item.definition.how.trigger === "auto" && item.status === "まだ";
          for (const listed of yield* tasks.listForBoard()) {
            if (listed.status !== "やること" || listed.plan === null) continue;
            const subjects = new Map<string, string | null | "対象がない">();
            for (const item of itemsOf(listed.plan, { activeOnly: true })) if (isAutoClaude(item)) subjects.set(item.id, yield* fixSubjectOf(listed, item.definition.how));
            if (subjects.size === 0) continue;
            const created: AgentRun[] = [];
            // 直す PR を確かめて待つ間に入った変更を消さないよう、保存されている今の Task で頼み直す
            yield* tasks.update(listed.id, (task) =>
              Effect.gen(function* () {
                if (task.status !== "やること" || task.plan === null) return task;
                let plan = task.plan;
                for (const item of itemsOf(plan, { activeOnly: true })) {
                  const how = item.definition.how;
                  const subject = subjects.get(item.id);
                  if (how.type !== "claude" || !isAutoClaude(item) || subject === undefined || subject === "対象がない" || turnOf(plan, item.id) !== "番が来ている") continue;
                  const runId = yield* ids.next;
                  const next = yield* autoStartAgent(plan, item.id, app, { policy: rangeOf(how.tools), task: "やること" }, runId).pipe(Effect.option);
                  if (Option.isNone(next)) continue;
                  const kind: AgentRunKind = subject === null ? "Action Item をやる（読むだけ）" : "Action Item をやる（直す）";
                  const run = yield* requestRun(app, kind, "開いている", { id: runId, taskId: task.id, request: item.definition.title, actionItemId: item.id, subjectFingerprint: null, subjectUri: subject ?? readSubjectOf(how) }).pipe(Effect.option);
                  if (Option.isNone(run)) continue;
                  plan = next.value;
                  created.push(run.value);
                }
                if (created.length === 0) return task;
                for (const run of created) yield* agentRuns.save(run);
                return { ...task, plan };
              }),
            );
            if (created.length > 0) touched.push(listed.id);
          }
          return touched;
        });

      /** 成果を Generation が Task の言葉にする。書けなければ、黙って変えずに「確かめる」を書く（fail closed） */
      const translate = (task: Task, outcome: AgentOutcome) =>
        Effect.gen(function* () {
          const generation = yield* ai.generation;
          if (Option.isNone(generation)) return { brief: UNSURE };
          const facts = yield* items.findMany(task.sourceItemIds);
          const written = yield* generation.value
            .write(rewriteTaskWriting, { task: taskMaterialOf(task, facts), arrival: { kind: "AI の作業の成果", fact: null, changedLines: [], agentOutcome: outcome } })
            .pipe(Effect.option);
          if (Option.isNone(written) || written.value.answer._tag === "Unanswered") return { brief: UNSURE };
          return { title: written.value.answer.value.title, brief: written.value.answer.value.brief };
        });

      const deliver = (run: AgentRun, outcome: AgentOutcome) =>
        Effect.gen(function* () {
          yield* note(run.taskId, "終わった", run);
          const task = yield* tasks.find(run.taskId);
          if (Option.isNone(task)) return;
          const change = yield* translate(task.value, outcome);
          yield* tasks.update(run.taskId, (latest) =>
            Effect.gen(function* () {
              const received = yield* receive(latest, agent, "AI の作業の成果", change, `agent-result:${run.id}`).pipe(Effect.option);
              return Option.isSome(received) && received.value !== latest ? yield* prioritizer.refresh(received.value) : latest;
            }),
          );
          yield* settleFinished(run.taskId);
          yield* changed(run.taskId);
        });

      const settleThread = (run: AgentRun, sessionId: string) =>
        Effect.gen(function* () {
          const found = yield* threads.find(run.taskId);
          const thread = Option.isNone(found)
            ? yield* openThread(app, { taskId: run.taskId, sessionId, workspace: `task:${run.taskId}` })
            : found.value.status === "続けられない"
              ? yield* renew(found.value, app, sessionId)
              : { ...found.value, sessionId };
          yield* threads.save(thread);
        }).pipe(Effect.orDie);

      const loseThread = (taskId: string) =>
        Effect.gen(function* () {
          const found = yield* threads.find(taskId);
          if (Option.isNone(found)) return;
          const lost = yield* lose(found.value, app, "動いている作業がない").pipe(Effect.option);
          if (Option.isSome(lost)) yield* threads.save(lost.value);
        });

      // 判断中は含めない（判断中に届いた出来事で、作業を進めたり止まったにしたりしないように）
      const working = (runId: string) => Effect.map(agentRuns.find(runId), Option.filter((run) => run.status === "やっている"));

      const handle = (runId: string, event: AgentEvent) =>
        Effect.gen(function* () {
          const found = yield* working(runId);
          // ユーザーが止めたあと・判断中に届いた出来事は捨てる
          if (Option.isNone(found)) return;
          const run = found.value;
          switch (event.type) {
            case "始まった":
              // 直す作業の会話は作業場所（PR のブランチ）に結び付くので、Task の会話にしない（質問の会話を、別の場所で再開しないように）
              if (run.tools === "読むだけ") yield* settleThread(run, event.sessionId);
              yield* agentRuns.save({ ...run, sessionId: event.sessionId });
              return;
            case "進んだ":
              yield* agentRuns.save({ ...run, progress: [...run.progress, event.text.slice(0, PROGRESS_CHARS)].slice(-PROGRESS_LINES) });
              yield* changed(run.taskId);
              return;
            case "終わった": {
              const prepared = preparedOf.get(run.id);
              if (run.tools === "直す") {
                // AI が触れていない git のデータで commit する。commit できなければ成果にしない（fail closed）
                const committed = prepared === undefined ? undefined : yield* workspace.commit(prepared, run.request).pipe(Effect.result);
                if (committed === undefined || committed._tag === "Failure") return yield* failWith(run, committed === undefined ? "作業場所が見つからない" : committed.failure.message);
                const outcome: AgentOutcome = { type: "差分", summary: textOf(event.outcome), workspace: prepared!.cwd, files: committed.success.files };
                const done = yield* Effect.orDie(succeedRun({ ...run, fix: { ...prepared!, ...committed.success, files: [...committed.success.files] } }, agent, textOf(outcome)));
                yield* agentRuns.save(done);
                yield* addPushItem(done);
                yield* deliver(done, outcome);
                return;
              }
              const done = yield* Effect.orDie(succeedRun(run, agent, textOf(event.outcome)));
              yield* agentRuns.save(done);
              yield* deliver(done, event.outcome);
              return;
            }
            case "やめた": {
              const lost = event.reason === "作業場所が消えた" || event.reason === "続けられない会話";
              const stopped = yield* Effect.orDie(failRun(run, agent, event.reason === "作業場所が消えた" ? "作業場所が消えた" : "うまくいかなかった"));
              yield* agentRuns.save(stopped);
              if (lost) yield* loseThread(run.taskId);
              yield* note(run.taskId, "やめた", stopped);
            }
          }
        });

      /** 直した内容を push する書き込みの Action Item を計画に足す。push は、ユーザーが頼んで承認したときだけ（Write） */
      const addPushItem = (run: AgentRun) =>
        Effect.gen(function* () {
          if (run.subjectUri == null) return;
          const item: ActionItem = {
            id: yield* ids.next,
            status: "まだ",
            definition: { title: "直した内容を PR に push する", effort: "easy", due: null, completes: false, how: { type: "write", subjectUri: run.subjectUri, operation: PUSH_OPERATION.name, paramsJson: JSON.stringify({ runId: run.id }), trigger: "on_request" } },
            addedFrom: null,
            chosen: null,
          };
          yield* tasks.update(run.taskId, (latest) =>
            Effect.gen(function* () {
              const next = latest.plan === null
                ? yield* revisePlan(latest, agent, appendItem(fromDrafts({ type: "serial", items: [] }, () => "").plan, item)).pipe(Effect.option)
                : yield* noteProgress(latest, app, placePush(latest.plan, run, item), item.id).pipe(Effect.option);
              return Option.getOrElse(next, () => latest);
            }),
          );
        });

      /**
       * Action Item から頼んだ作業の push は、その Action Item のすぐ後ろに置く。insertAtTurn だと、まだ果たしていないその Action Item の前に入り、
       * その Action Item の番を奪って果たせなくなるため
       */
      const placePush = (plan: NonNullable<Task["plan"]>, run: AgentRun, item: ActionItem) =>
        run.actionItemId != null && itemsOf(plan).some((entry) => entry.id === run.actionItemId) ? insertAfter(plan, run.actionItemId, item) : insertAtTurn(plan, item);

      /** うまくいかなかった理由を途中経過に残して止める（なぜ止まったかを画面で分かるように） */
      const failWith = (run: AgentRun, message: string) =>
        Effect.gen(function* () {
          const stopped = yield* Effect.orDie(failRun({ ...run, progress: [...run.progress, message.slice(0, PROGRESS_CHARS)].slice(-PROGRESS_LINES) }, app, "うまくいかなかった"));
          yield* agentRuns.save(stopped);
          yield* note(run.taskId, "やめた", stopped);
        });

      const consume = (runId: string, request: AgentRunRequest) =>
        Effect.gen(function* () {
          const githubToken = request.tools === "読むだけ" ? yield* githubTokenOf(request.task.id) : undefined;
          return githubToken === undefined ? request : { ...request, githubToken };
        }).pipe(
          Effect.flatMap((withToken) => Stream.runForEach(runner.run(withToken), (event) => handle(runId, event))),
          Effect.catchTag("AiUnreachableError", (error) => ai.reportUnreachable(error)),
          Effect.andThen(failIfStillActive(runId)),
        );

      /** 判断中・続けている作業の作業場所は、終わるまで持っておく（続けたあとに commit するため） */
      const forgetIfFinished = (runId: string) =>
        Effect.gen(function* () {
          const found = yield* agentRuns.find(runId);
          if (Option.isSome(found) && isActiveRun(found.value)) return;
          preparedOf.delete(runId);
          requestOf.delete(runId);
        });

      const CLOSED_STATES = new Set(["マージ済み", "閉じた"]);
      const closedNotice = (uri: string) =>
        Effect.gen(function* () {
          const fact = yield* items.findByUri(uri);
          if (Option.isNone(fact)) return null;
          if (fact.value.presence === "消えた") return "追っていた PR が見えなくなりました";
          const state = fact.value.latest.fact.trusted.find((line) => line.key === "状態")?.value;
          return state !== undefined && CLOSED_STATES.has(state) ? `追っていた PR が「${state}」になりました` : null;
        });

      const checkSubjects = () =>
        Effect.gen(function* () {
          for (const snapshot of (yield* agentRuns.all()).filter((entry) => isOpenRun(entry) && entry.subjectUri != null)) {
            const notice = yield* closedNotice(snapshot.subjectUri!);
            if (notice === null) continue;
            // 前の作業に聞いている間（数分かかることがある）に変わった作業を、最初の写しで上書きしないよう、読み直してから当てる
            const judging = yield* lockRun(snapshot.id)(
              Effect.gen(function* () {
                const latest = yield* agentRuns.find(snapshot.id);
                if (Option.isNone(latest)) return Option.none<AgentRun>();
                if (latest.value.status === "待ち行列") {
                  const cancelled = yield* cancelRun(latest.value, app, "追う項目が片付いたので取り消した").pipe(Effect.option);
                  if (Option.isSome(cancelled)) yield* agentRuns.save(cancelled.value);
                  return Option.none<AgentRun>();
                }
                const next = yield* interruptRun(latest.value, app).pipe(Effect.option);
                // 先に判断中を保存してから Claude Code を止める（止める途中に届いた出来事で、作業が進まないように）
                if (Option.isSome(next)) yield* agentRuns.save(next.value);
                return next;
              }),
            );
            if (Option.isNone(judging)) continue;
            const run = judging.value;
            const consumer = consumers.get(run.id);
            if (consumer !== undefined) yield* Fiber.interrupt(consumer);
            // 会話がまだ始まっていなければ聞けないので、答えが返らないのと同じに扱う（fail closed）
            const asking = yield* Effect.forkChild(
              run.sessionId === null
                ? Effect.succeed(unanswered("Missing"))
                : runner.askToStop({ runId: run.id, sessionId: run.sessionId, notice: `${notice}。作業をやめるか、続けるかを決めてください`, workspace: requestOf.get(run.id)?.workspace ?? null }).pipe(Effect.orElseSucceed(() => unanswered("Missing"))),
            );
            // 聞いている間にユーザーが止めた・やらなくなったら、聞いている Claude Code も止められるように
            consumers.set(run.id, asking);
            const exit = yield* Fiber.await(asking);
            if (consumers.get(run.id) === asking) consumers.delete(run.id);
            const answer = Exit.isSuccess(exit) ? exit.value : unanswered("Missing");
            const decided = yield* lockRun(run.id)(
              Effect.gen(function* () {
                const latest = yield* agentRuns.find(run.id);
                if (Option.isNone(latest) || latest.value.status !== "判断中") return Option.none<AgentRun>();
                const next = yield* Effect.orDie(decideRun(latest.value, agent, answer._tag === "Answered" ? answer.value : "答えが返らない"));
                yield* agentRuns.save(next);
                return Option.some(next);
              }),
            );
            if (Option.isNone(decided)) {
              yield* forgetIfFinished(run.id);
              continue;
            }
            const request = requestOf.get(run.id);
            if (decided.value.status !== "やっている" || request === undefined) {
              yield* note(run.taskId, "やめた", decided.value);
              yield* forgetIfFinished(run.id);
              continue;
            }
            const continued = yield* Effect.forkDetach(consume(run.id, { ...request, sessionId: run.sessionId, request: "続けてください" }).pipe(Effect.provideService(DocumentStore, docs), Effect.ensuring(forgetIfFinished(run.id).pipe(Effect.provideService(DocumentStore, docs), Effect.ignore))));
            consumers.set(run.id, continued);
          }
        });

      /** 成果も、やめた知らせもなく流れが終わった・AI に届かなかったら、うまくいかなかったにする（黙って終わらせない） */
      const failIfStillActive = (runId: string) =>
        Effect.gen(function* () {
          const found = yield* working(runId);
          if (Option.isNone(found)) return;
          const stopped = yield* Effect.orDie(failRun(found.value, agent, "うまくいかなかった"));
          yield* agentRuns.save(stopped);
          yield* note(stopped.taskId, "やめた", stopped);
        });

      const runOne = (run: AgentRun) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(run.taskId);
          if (Option.isNone(task)) return;
          // 待ち行列の写しを読んだあとに取り消された作業を、始めたで上書きしないよう、読み直してから始める
          const started = yield* lockRun(run.id)(
            Effect.gen(function* () {
              const latest = yield* agentRuns.find(run.id);
              if (Option.isNone(latest) || latest.value.status !== "待ち行列") return Option.none<AgentRun>();
              const next = yield* startRun(latest.value, app, { thread: "続けられる", task: openOf(task.value), others: "ほかに動いている作業はない" }).pipe(Effect.option);
              if (Option.isNone(next)) {
                const withdrawn = yield* withdrawRun(latest.value, app, "やらなくなった").pipe(Effect.option);
                if (Option.isSome(withdrawn)) yield* agentRuns.save(withdrawn.value);
                return Option.none<AgentRun>();
              }
              yield* agentRuns.save(next.value);
              return next;
            }),
          );
          if (Option.isNone(started)) return;
          yield* note(run.taskId, "始まった", started.value);
          let prepared: PreparedFix | null = null;
          if (run.tools === "直す") {
            const fact = (yield* items.findMany(task.value.sourceItemIds)).find((item) => item.uri === run.subjectUri);
            const ready = fact?.url == null ? undefined : yield* workspace.prepare(run.taskId, fact.url, run.id).pipe(Effect.result);
            // 用意には数十秒かかることがある。そのあいだに止められた・やらなくなった作業を、用意する前の写しで上書きしないよう、読み直してから進める
            const proceed = yield* lockRun(run.id)(
              Effect.gen(function* () {
                const latest = yield* working(run.id);
                if (Option.isNone(latest)) return false;
                if (ready === undefined || ready._tag === "Failure") {
                  yield* failWith(latest.value, ready === undefined ? "直す PR が、もう Task の事実にない" : ready.failure.message);
                  return false;
                }
                yield* agentRuns.save({ ...latest.value, subjectFingerprint: ready.success.headSha });
                return true;
              }),
            );
            if (!proceed || ready === undefined || ready._tag === "Failure") return;
            prepared = ready.success;
            preparedOf.set(run.id, prepared);
          } else if (run.actionItemId != null && run.subjectUri != null) {
            // 読むだけの作業は作業場所を用意しないので、調べ始めたときの版をここで残す（agent-run.spec の subjectFingerprint）
            const version = yield* versionOf(run.subjectUri);
            yield* lockRun(run.id)(
              Effect.gen(function* () {
                const latest = yield* working(run.id);
                if (Option.isSome(latest)) yield* agentRuns.save({ ...latest.value, subjectFingerprint: version });
              }),
            );
          }
          const thread = yield* threads.find(run.taskId);
          const item = run.actionItemId === null || task.value.plan === null ? undefined : itemsOf(task.value.plan).find((entry) => entry.id === run.actionItemId);
          const request: AgentRunRequest = {
            runId: run.id,
            kind: run.kind,
            tools: run.tools,
            workspace: prepared?.cwd ?? null,
            sessionId: prepared === null && Option.isSome(thread) && thread.value.status === "続けられる" ? thread.value.sessionId : null,
            task: taskMaterialOf(task.value, yield* items.findMany(task.value.sourceItemIds)),
            request: run.request,
            item: item === undefined ? null : { id: item.id, title: item.definition.title },
          };
          requestOf.set(run.id, request);
          const consumer = yield* Effect.forkChild(consume(run.id, request));
          consumers.set(run.id, consumer);
          yield* Fiber.await(consumer);
          if (consumers.get(run.id) === consumer) consumers.delete(run.id);
          yield* forgetIfFinished(run.id);
        });

      const drainTask = (taskId: string): Effect.Effect<void, StoreCorrupted, DocumentStore> =>
        Effect.gen(function* () {
          while (true) {
            // AI 設定が使えないあいだは待ち行列のまま置く（設定していない AI に Task の中身を渡さない）
            if (!(yield* ai.active)) return;
            const all = yield* agentRuns.all();
            if (all.some((run) => run.taskId === taskId && isActiveRun(run))) return;
            const next = all.filter((run) => run.taskId === taskId && run.status === "待ち行列").sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
            if (next === undefined) return;
            yield* runOne(next);
          }
        });

      const pump = () =>
        Effect.gen(function* () {
          const all = yield* agentRuns.all();
          const waiting = [...new Set(all.filter((run) => run.status === "待ち行列").map((run) => run.taskId))];
          const fibers: Array<Fiber.Fiber<void, never>> = [];
          for (const taskId of waiting) {
            if (draining.has(taskId) || all.some((run) => run.taskId === taskId && isActiveRun(run))) continue;
            draining.add(taskId);
            fibers.push(
              yield* Effect.forkDetach(
                drainTask(taskId).pipe(
                  Effect.provideService(DocumentStore, docs),
                  Effect.catchCause(() => Effect.void),
                  Effect.ensuring(Effect.sync(() => draining.delete(taskId))),
                ),
              ),
            );
          }
          return fibers;
        });

      const stop = (runId: string) =>
        Effect.gen(function* () {
          const stopped = yield* lockRun(runId)(
            Effect.gen(function* () {
              const found = yield* agentRuns.find(runId);
              if (Option.isNone(found)) return { ok: false, reason: "作業が見つかりません" } as const;
              const next = yield* stopRun(found.value, user).pipe(Effect.result);
              if (next._tag === "Failure") return { ok: false, reason: next.failure.reason } as const;
              // 先に止まったを保存してから Claude Code を止める（止める途中に届いた出来事で、作業が進まないように）
              yield* agentRuns.save(next.success);
              return { ok: true, value: next.success } as const;
            }),
          );
          if (!stopped.ok) return stopped;
          const consumer = consumers.get(runId);
          if (consumer !== undefined) yield* Fiber.interrupt(consumer);
          yield* note(stopped.value.taskId, "やめた", stopped.value);
          return { ok: true, value: null } as const;
        });

      // 起動（runOne）と同じ鍵で読み直してから当てる。待ち行列の写しで取り消すと、同時に始めた作業を取り消したで上書きし、Claude Code だけが動き続ける
      const cancel = (runId: string) =>
        lockRun(runId)(
          Effect.gen(function* () {
            const found = yield* agentRuns.find(runId);
            if (Option.isNone(found)) return { ok: false, reason: "作業が見つかりません" } as const;
            const cancelled = yield* cancelRun(found.value, user, "ユーザーが取り消した").pipe(Effect.result);
            if (cancelled._tag === "Failure") return { ok: false, reason: cancelled.failure.reason } as const;
            yield* agentRuns.save(cancelled.success);
            return { ok: true, value: null } as const;
          }),
        );

      // ユーザーが頼んだ作業は、自動でやってよい範囲で決めたものではないので決め直さない
      const redecideQueued = () =>
        Effect.gen(function* () {
          const rangeOf = rangeIn(yield* currentPolicy);
          for (const run of yield* agentRuns.all()) {
            if (run.status === "待ち行列" && run.requestedBy === "アプリ" && rangeOf(run.tools) === "範囲に入らない") yield* withdrawOne(run, "やらなくなった");
          }
        });

      const withdrawOne = (run: AgentRun, reason: "やらなくなった" | "ユーザーが済ませた") =>
        Effect.gen(function* () {
          const withdrawn = yield* lockRun(run.id)(
            Effect.gen(function* () {
              const latest = yield* agentRuns.find(run.id);
              if (Option.isNone(latest)) return Option.none();
              const next = yield* withdrawRun(latest.value, app, reason).pipe(Effect.option);
              if (Option.isSome(next)) yield* agentRuns.save(next.value);
              return Option.map(next, (value) => ({ value, wasActive: isActiveRun(latest.value) }));
            }),
          );
          if (Option.isNone(withdrawn)) return;
          const consumer = consumers.get(run.id);
          if (consumer !== undefined) yield* Fiber.interrupt(consumer);
          if (withdrawn.value.wasActive) yield* note(run.taskId, "やめた", withdrawn.value.value);
        });

      const settleFinished = (taskId: string): Effect.Effect<void, StoreCorrupted, DocumentStore> =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found)) return;
          const runs = (yield* agentRuns.all()).filter((run) => run.taskId === taskId);
          const plan = found.value.plan;
          // Action Item ごとの理由を先に残す（済ませた Action Item で Task も終わったときに、やらなくなったと記録しないように）
          for (const item of plan === null ? [] : itemsOf(plan)) {
            const run = runs.find((entry) => entry.id === agentRunOf(plan!, item.id));
            if (run !== undefined && item.status !== "まだ" && isOpenRun(run)) yield* withdrawOne(run, item.status === "済んだ" ? "ユーザーが済ませた" : "やらなくなった");
          }
          // 計画を立て直すと前の計画の Action Item は今の計画から外れる（action-item.spec の skip）。残すと、もう計画にない項目のために作業が動き続ける
          const current = new Set(plan === null ? [] : itemsOf(plan).map((item) => item.id));
          const outside = runs.filter((run) => run.actionItemId != null && !current.has(run.actionItemId) && isOpenRun(run));
          // やっている作業を先に止めると、その Task の待ち行列が空いて、外れた項目の作業が次に動き出すので、待ち行列から取り消す
          for (const run of [...outside].sort((a, b) => Number(isActiveRun(a)) - Number(isActiveRun(b)))) yield* withdrawOne(run, "やらなくなった");
          if (found.value.status !== "やること") {
            for (const run of (yield* agentRuns.all()).filter((entry) => entry.taskId === taskId && isOpenRun(entry))) yield* withdrawOne(run, "やらなくなった");
            return;
          }
          if (plan === null) return;
          for (const item of itemsOf(plan)) {
            const run = runs.find((entry) => entry.id === agentRunOf(plan, item.id));
            if (run === undefined || item.status !== "まだ" || run.status !== "終わった") continue;
            const next = yield* succeedByAgent(plan, item.id, app, { run: "やり遂げた", subject: yield* subjectOf(run) }).pipe(Effect.option);
            if (Option.isNone(next)) continue;
            yield* planner.progressed(found.value, next.value, app, item.id);
            // 果たしたら計画が変わるので、次の Action Item は読み直してから見る
            return yield* settleFinished(taskId);
          }
        });

      const recover = () =>
        Effect.gen(function* () {
          for (const run of (yield* agentRuns.all()).filter(isActiveRun)) {
            const stopped = yield* Effect.orDie(failRun(run, app, "アプリを閉じた"));
            yield* agentRuns.save(stopped);
            yield* note(run.taskId, "やめた", stopped);
          }
        });

      const runsOf = (taskId: string) => Effect.map(agentRuns.all(), (all) => runsOfTask(all, taskId));

      const scoped = <A, E>(effect: Effect.Effect<A, E, DocumentStore>) => effect.pipe(Effect.provideService(DocumentStore, docs));
      return AgentService.of({
        ask: (taskId, request) => scoped(ask(taskId, request)),
        fixPullRequest: (taskId, factId, request) => scoped(fixPullRequest(taskId, factId, request)),
        requestFromItem: (taskId, itemId) => scoped(requestFromItem(taskId, itemId)),
        stop: (runId) => scoped(stop(runId)),
        cancel: (runId) => scoped(cancel(runId)),
        runsOf: (taskId) => scoped(runsOf(taskId)),
        autoStart: () => scoped(autoStart()),
        settleFinished: (taskId) => scoped(settleFinished(taskId)),
        pump: () => scoped(pump()),
        recover: () => scoped(recover()),
        redecideQueued: () => scoped(redecideQueued()),
        checkSubjects: () => scoped(checkSubjects()),
        onChanged: (listener) => Effect.sync(() => void listeners.push(listener)),
      });
    }),
  );
}
