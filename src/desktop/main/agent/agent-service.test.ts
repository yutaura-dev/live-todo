import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Fiber, Layer, Option, Redacted, Schema, Stream } from "effect";
import { AutonomyPolicy } from "../../../domain/autonomy/autonomy-policy.js";
import { TestClock } from "effect/testing";
import * as RunSpec from "../../../../specs/agent-run.spec.ts";
import * as ItemSpec from "../../../../specs/action-item.spec.ts";
import { agentRunOf, type Definition, fromDrafts, itemsOf, turnOf } from "../../../domain/plan/plan.js";
import { complete, create, dismiss, finishCompletion, receive, revisePlan, type Task } from "../../../domain/task/task.js";
import { type AgentEvent, AgentRunner, type AgentRunRequest } from "../../../llm/agent/agent.js";
import { type Answer, answered, unanswered } from "../../../llm/shared/answer.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { update as updateFact } from "../../../domain/source-item/source-item.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { rewriteTaskWriting } from "../../../llm/generation/writings/index.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { InvolvedProvider } from "../watch/involved.js";
import { Planner } from "../plan/planner.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { agentRuns, AgentService } from "./agent-service.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { accounts } from "../sources/account-service.js";
import { capture } from "../../../domain/source-item/source-item.js";
import { type CommittedFix, FixWorkspace, FixWorkspaceError, type PreparedFix } from "./fix-workspace.js";

const finished = (text: string): AgentEvent => ({ type: "終わった", outcome: { type: "回答", text } });
const DEFAULT_EVENTS: ReadonlyArray<AgentEvent> = [{ type: "始まった", sessionId: "sess-1" }, { type: "進んだ", text: "CI のログを読んでいる" }, finished("型エラーで落ちている")];

type WorkspaceScript = { prepare?: () => Effect.Effect<PreparedFix, FixWorkspaceError>; commit?: () => Effect.Effect<CommittedFix, FixWorkspaceError> };
const PREPARED: PreparedFix = { cwd: "/work/task-t1/fix", repository: "acme/app", headRef: "fix-login", headSha: "head1" };

function layerWith(
  opts: {
    events?: (request: AgentRunRequest) => Stream.Stream<AgentEvent>;
    rewrite?: () => ReturnType<typeof answered> | ReturnType<typeof unanswered> | Effect.Effect<ReturnType<typeof answered>>;
    inactive?: boolean;
    workspace?: WorkspaceScript;
    askToStop?: () => Answer<"やめる" | "続ける"> | Effect.Effect<Answer<"やめる" | "続ける">>;
    onFindMany?: (tasks: TaskStore["Service"]) => Effect.Effect<void, StoreCorrupted>;
    /** 保存の前に挟む（保存の途中で止めて、ほかの操作とぶつけるため） */
    onPut?: (kind: string, body: string) => Effect.Effect<void>;
    failWith?: AiUnreachableError;
    /** 追う元の項目（PR）の今の版。null なら確かめても分からない */
    head?: { value: string | null };
    /** 預かっている秘密（GitHub のトークンなど） */
    secrets?: Record<string, string>;
  } = {},
) {
  const head = opts.head ?? { value: PREPARED.headSha };
  const involved = Layer.succeed(
    InvolvedProvider,
    InvolvedProvider.of({
      list: () => Effect.succeed(Option.none()),
      inspect: (uri) =>
        Effect.sync(() =>
          head.value === null
            ? ({ kind: "分からない" } as const)
            : ({ kind: "確かめた", observed: { externalId: uri, uri, url: null, stream: "関わっている", snapshot: { title: "x", author: null, fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, fingerprint: null, version: head.value } as const),
        ),
    }),
  );
  const unreachable: AiUnreachableError[] = [];
  const asked: Array<{ runId: string; sessionId: string; notice: string; workspace: string | null }> = [];
  const prepared: Array<{ taskId: string; pullUrl: string; runId: string }> = [];
  const commits: number[] = [];
  const workspace = Layer.succeed(
    FixWorkspace,
    FixWorkspace.of({
      prepare: (taskId, pullUrl, runId) => Effect.suspend(() => (prepared.push({ taskId, pullUrl, runId }), opts.workspace?.prepare?.() ?? Effect.succeed(PREPARED))),
      commit: () => Effect.suspend(() => (commits.push(1), opts.workspace?.commit?.() ?? Effect.succeed({ commitSha: "c1", diff: "diff --git a/src/a.ts b/src/a.ts", files: ["src/a.ts"] }))),
      push: () => Effect.void,
    }),
  );
  const requests: AgentRunRequest[] = [];
  const runner = Layer.succeed(
    AgentRunner,
    AgentRunner.of({
      run: (request) =>
        Stream.suspend(() => {
          requests.push(request);
          if (opts.failWith !== undefined) return Stream.fail(opts.failWith);
          return opts.events?.(request) ?? Stream.fromIterable(DEFAULT_EVENTS);
        }),
      askToStop: (input) =>
        Effect.suspend(() => {
          asked.push(input);
          const answer = opts.askToStop?.() ?? unanswered("Missing");
          return Effect.isEffect(answer) ? answer : Effect.succeed(answer);
        }),
    }),
  );
  const g = generationTest({ [rewriteTaskWriting.purpose]: () => opts.rewrite?.() ?? answered({ title: null, brief: "CI は型エラーで落ちている。直すか決める", plan: null }) });
  const baseStores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const hookedItems = Layer.effect(
    SourceItemStore,
    Effect.gen(function* () {
      const store = yield* SourceItemStore;
      const taskStore = yield* TaskStore;
      return SourceItemStore.of({ ...store, findMany: (ids) => Effect.andThen(opts.onFindMany?.(taskStore) ?? Effect.void, store.findMany(ids)) });
    }),
  );
  const hookedDocs = Layer.effect(
    DocumentStore,
    Effect.gen(function* () {
      const store = yield* DocumentStore;
      return DocumentStore.of({ ...store, put: (kind, id, body) => Effect.andThen(opts.onPut?.(kind, body) ?? Effect.void, store.put(kind, id, body)) });
    }),
  );
  const withItems = opts.onFindMany === undefined ? baseStores : Layer.merge(baseStores, hookedItems.pipe(Layer.provide(baseStores)));
  const stores = opts.onPut === undefined ? withItems : Layer.merge(withItems, hookedDocs.pipe(Layer.provide(baseStores)));
  const ai = Layer.effect(
    AiServices,
    Effect.map(AiServices, (services) => AiServices.of({ ...services, active: Effect.succeed(!opts.inactive), reportUnreachable: (error) => Effect.sync(() => void unreachable.push(error)) })),
  ).pipe(Layer.provide(AiServices.fromContext), Layer.provide(g.layer));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  const core = Layer.mergeAll(prioritizer, sequentialIds("r"), runner, workspace, involved, SecretVault.memory(opts.secrets)).pipe(Layer.provideMerge(stores));
  return { requests, prepared, asked, commits, unreachable, layer: AgentService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core))))) };
}

const claude = (title: string, opts: { trigger?: "auto" | "on_request"; tools?: "読むだけ" | "直す"; completes?: boolean } = {}): Definition => ({
  title,
  effort: "easy",
  due: null,
  completes: opts.completes ?? true,
  how: { type: "claude", tools: opts.tools ?? "読むだけ", trigger: opts.trigger ?? "on_request" },
});
const human = (title: string): Definition => ({ title, effort: "easy", due: null, completes: false, how: { type: "human" } });

const seed = (items: ReadonlyArray<Definition> = []) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    let n = 0;
    const created = yield* create({ id: "t1", title: "CI を直す", actor: { kind: "user" }, origin: "手で足した" });
    const task = items.length === 0 ? created : yield* revisePlan(created, { kind: "agent" }, fromDrafts({ type: "serial", items: [...items] }, () => `a${++n}`).plan);
    yield* (yield* TaskStore).save(task);
  });
const taskOf = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});
const runningNow = (n: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < 1000; i++) {
      if ((yield* agentRuns.all()).filter((r) => r.status === "やっている").length >= n) return;
      yield* Effect.yieldNow;
    }
    assert.fail("作業が始まらなかった");
  });
const drain = Effect.gen(function* () {
  yield* Fiber.joinAll(yield* (yield* AgentService).pump());
});

describe("AgentService（Task について Claude Code に頼む）", () => {
  it.effect("質問を頼むと、まだ Claude Code を起動せずに待ち行列に入れる", () => {
    const { requests, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed();
      const reply = yield* (yield* AgentService).ask("t1", "なぜ CI が落ちている？");
      assert.deepStrictEqual(reply.ok ? [reply.value.status, reply.value.tools, reply.value.trigger] : reply, ["待ち行列", "読むだけ", "ユーザーが頼んだ"]);
      assert.deepStrictEqual(requests, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("順番が来たら読むだけの道具で起動し、成果を Generation が Task の言葉にする", () => {
    const { requests, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ CI が落ちている？");
      yield* drain;
      assert.deepStrictEqual(requests.map((r) => [r.kind, r.tools, r.sessionId, r.request]), [["質問に答える", "読むだけ", null, "なぜ CI が落ちている？"]]);
      const [run] = yield* service.runsOf("t1");
      assert.deepStrictEqual([run?.status, run?.result, run?.progress], ["終わった", "型エラーで落ちている", ["CI のログを読んでいる"]]);
      const task = yield* taskOf;
      assert.strictEqual(task.brief, "CI は型エラーで落ちている。直すか決める");
      const work = task.history.flatMap((a) => a.changes.filter((c) => c.field === "AI の作業").map((c) => [c.after, a.cause]));
      assert.deepStrictEqual(work, [["始まった", `agent-run:${run?.id}`], ["終わった", `agent-run:${run?.id}`]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("AI 設定が使えないあいだは、Claude Code を起動せずに待ち行列のまま置く", () => {
    const { requests, layer } = layerWith({ inactive: true });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ？");
      yield* drain;
      assert.deepStrictEqual([requests.length, (yield* service.runsOf("t1"))[0]?.status], [0, "待ち行列"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("Claude Code の認証が通らなかったら、AI 設定に知らせる（直すまでアプリ全体を使えないにするため）", () => {
    const { unreachable, layer } = layerWith({ failWith: new AiUnreachableError({ role: "Agent", purpose: "agent-run", reason: "Authentication" }) });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ？");
      yield* drain;
      assert.deepStrictEqual([unreachable.map((error) => [error.role, error.reason]), (yield* service.runsOf("t1"))[0]?.status], [[["Agent", "Authentication"]], "止まった"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("作業が進んだ・終わったら、画面に知らせる", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      const changed: string[] = [];
      yield* service.onChanged((taskId) => changed.push(taskId));
      yield* service.ask("t1", "なぜ？");
      yield* drain;
      assert.isAtLeast(changed.length, 3);
      assert.deepStrictEqual([...new Set(changed)], ["t1"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("次の作業は、同じ会話を続ける", () => {
    const { requests, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ CI が落ちている？");
      yield* drain;
      yield* service.ask("t1", "どのファイル？");
      yield* drain;
      assert.deepStrictEqual(requests.map((r) => r.sessionId), [null, "sess-1"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("成果を Task の言葉にできなかったら、黙って変えずに「確かめる」を書く", () => {
    const { layer } = layerWith({ rewrite: () => unanswered("Refused") });
    return Effect.gen(function* () {
      yield* seed();
      yield* (yield* AgentService).ask("t1", "なぜ CI が落ちている？");
      yield* drain;
      assert.strictEqual((yield* taskOf).brief, "AI の作業の成果が届いた。確かめる");
    }).pipe(Effect.provide(layer));
  });

  it.effect("うまくいかなかったら止まったにし、Task には作業をやめたことだけを残す", () => {
    const { layer } = layerWith({ events: () => Stream.fromIterable<AgentEvent>([{ type: "始まった", sessionId: "s" }, { type: "やめた", reason: "うまくいかなかった" }]) });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ CI が落ちている？");
      yield* drain;
      const [run] = yield* service.runsOf("t1");
      assert.deepStrictEqual([run?.status, run?.stopReason], ["止まった", "うまくいかなかった"]);
      const task = yield* taskOf;
      assert.deepStrictEqual([task.brief, task.history.at(-1)?.changes[0]?.after], [null, "やめた"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("成果も、やめた知らせもなく終わったら、うまくいかなかったにする（黙って終わらせない）", () => {
    const { layer } = layerWith({ events: () => Stream.fromIterable<AgentEvent>([{ type: "始まった", sessionId: "s" }]) });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ？");
      yield* drain;
      assert.deepStrictEqual((yield* service.runsOf("t1")).map((r) => [r.status, r.stopReason]), [["止まった", "うまくいかなかった"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.withdraw, "終わっていないときだけ") + "（やり遂げた作業は、その Action Item が済んだあとも、やめたにしない）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([claude("CI のログを読む")]);
      const service = yield* AgentService;
      yield* service.requestFromItem("t1", "a1");
      yield* drain;
      yield* service.settleFinished("t1");
      assert.deepStrictEqual([(yield* service.runsOf("t1")).map((r) => [r.status, r.stopReason]), turnOf((yield* taskOf).plan!, "a1")], [[["終わった", null]], "済んだ"]);
    }).pipe(Effect.provide(layer));
  });

  for (const [how, end] of [
    ["自分で完了にした（complete）", (task: Task) => complete(task, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" })],
    ["完了したときにすることを待つ（complete で完了待ち）", (task: Task) => complete(task, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがある", added: "足した項目はすべて済んだ" })],
    ["やらないことにした（dismiss）", (task: Task) => dismiss(task, { kind: "user" }, "自分で片付けた", "頼んだものはない")],
    [
      "完了したときにすることが済んで終えた（finishCompletion）",
      (task: Task) =>
        Effect.flatMap(complete(task, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがある", added: "足した項目はすべて済んだ" }), (pending) => finishCompletion(pending, { kind: "app" }, "すべて済んだ")),
    ],
  ] as const) {
    it.effect(`Task を${how}ら、終わっていない作業をアプリがやめる（やっているなら止め、待ち行列なら取り消す。理由はやらなくなった。task.spec）`, () => {
      const { layer } = layerWith({ events: (request) => (request.request === "1 つめ" ? Stream.concat(Stream.make({ type: "始まった", sessionId: "s" } as AgentEvent), Stream.never) : Stream.empty) });
      return Effect.gen(function* () {
        yield* seed();
        const service = yield* AgentService;
        yield* service.ask("t1", "1 つめ");
        yield* service.ask("t1", "2 つめ");
        yield* service.pump();
        yield* runningNow(1);
        const tasks = yield* TaskStore;
        yield* tasks.save(yield* end(yield* taskOf));
        yield* service.settleFinished("t1");
        assert.sameDeepMembers((yield* service.runsOf("t1")).map((r) => [r.request, r.status, r.stopReason]), [["1 つめ", "止まった", "やらなくなった"], ["2 つめ", "取り消した", "やらなくなった"]]);
      }).pipe(Effect.provide(layer));
    });
  }

  it.effect("完了待ち・終わった Task には、作業を頼まない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed();
      const tasks = yield* TaskStore;
      yield* tasks.save(yield* complete(yield* taskOf, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      assert.deepStrictEqual(yield* (yield* AgentService).ask("t1", "なぜ？"), { ok: false, reason: "Task がやること のときだけ（完了待ち・終わった Task には頼まない）" });
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.start, "この Task で、ほかに動いている作業がないときだけ（同時に動くのは 1 つまで）"), () => {
    const { requests, layer } = layerWith({ events: () => Stream.concat(Stream.make({ type: "始まった", sessionId: "s" } as AgentEvent), Stream.never) });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "1 つめ");
      yield* service.ask("t1", "2 つめ");
      yield* service.pump();
      yield* runningNow(1);
      yield* service.pump();
      yield* Effect.yieldNow;
      assert.deepStrictEqual((yield* service.runsOf("t1")).map((r) => r.status), ["やっている", "待ち行列"]);
      assert.strictEqual(requests.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.stop, "やっている・判断中のときだけ") + "（ユーザーが止めたら、Claude Code を止めて止まったにする）", () => {
    const { layer } = layerWith({ events: () => Stream.concat(Stream.make({ type: "始まった", sessionId: "s" } as AgentEvent), Stream.never) });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      const asked = yield* service.ask("t1", "なぜ？");
      const id = asked.ok ? asked.value.id : "";
      assert.deepStrictEqual(yield* service.stop(id), { ok: false, reason: "やっている・判断中のときだけ" });
      const fibers = yield* service.pump();
      yield* runningNow(1);
      assert.deepStrictEqual(yield* service.stop(id), { ok: true, value: null });
      yield* Fiber.joinAll(fibers);
      assert.deepStrictEqual((yield* service.runsOf("t1")).map((r) => [r.status, r.stopReason]), [["止まった", "ユーザーが止めた"]]);
      assert.strictEqual((yield* taskOf).history.at(-1)?.changes[0]?.after, "やめた");
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.cancel, "待ち行列のときだけ") + "（待ち行列のうちなら取り消せる）", () => {
    const { requests, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      const asked = yield* service.ask("t1", "なぜ？");
      const id = asked.ok ? asked.value.id : "";
      assert.deepStrictEqual(yield* service.cancel(id), { ok: true, value: null });
      yield* drain;
      assert.deepStrictEqual([(yield* service.runsOf("t1"))[0]?.status, requests.length], ["取り消した", 0]);
      assert.deepStrictEqual(yield* service.cancel(id), { ok: false, reason: "待ち行列のときだけ" });
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.fail, "やっている・判断中のときだけ") + "（起動したとき、やっているまま残っていた作業は、アプリを閉じたので止まったにする）", () => {
    const { layer } = layerWith({ events: () => Stream.concat(Stream.make({ type: "始まった", sessionId: "s" } as AgentEvent), Stream.never) });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ？");
      yield* service.pump();
      yield* runningNow(1);
      yield* service.recover();
      assert.deepStrictEqual((yield* agentRuns.all()).map((r) => [r.status, r.stopReason]), [["止まった", "アプリを閉じた"]]);
    }).pipe(Effect.provide(layer));
  });
});

describe("AgentService（計画の Claude Code の Action Item）", () => {
  it.effect("ボタンで頼んだ作業がやり遂げたら、番が来ている Action Item を果たし、完了条件を満たした Task を終える", () => {
    const { requests, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([claude("CI のログを読む")]);
      const service = yield* AgentService;
      const reply = yield* service.requestFromItem("t1", "a1");
      assert.deepStrictEqual(reply.ok ? [reply.value.trigger, reply.value.actionItemId] : reply, ["Action Item から", "a1"]);
      yield* drain;
      assert.deepStrictEqual(requests.map((r) => [r.kind, r.item?.id]), [["Action Item をやる（読むだけ）", "a1"]]);
      const task = yield* taskOf;
      assert.deepStrictEqual([turnOf(task.plan!, "a1"), task.status], ["済んだ", "終わった"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(ItemSpec.succeed, "番が来ているときだけ（番が来る前にやり遂げたら、番が来るまで待つ）") + "（番が来たら果たす）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([human("先に読む"), claude("CI のログを読む")]);
      const service = yield* AgentService;
      yield* service.requestFromItem("t1", "a2");
      yield* drain;
      assert.strictEqual(turnOf((yield* taskOf).plan!, "a2"), "番待ち");
      yield* (yield* Planner).act("t1", { _tag: "CompleteItem", itemId: "a1" });
      yield* service.settleFinished("t1");
      assert.strictEqual(turnOf((yield* taskOf).plan!, "a2"), "済んだ");
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(ItemSpec.request, "この Action Item の作業が終わっているときだけ（待ち行列も含む）"), () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([claude("CI のログを読む")]);
      const service = yield* AgentService;
      yield* service.requestFromItem("t1", "a1");
      assert.deepStrictEqual(yield* service.requestFromItem("t1", "a1"), { ok: false, reason: "この Action Item の作業が終わっているときだけ（待ち行列も含む）" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("直す対象（PR）が決まっていない直す Action Item は、頼まない（fail closed）", () => {
    const { requests, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([claude("型エラーを直す", { tools: "直す" })]);
      const reply = yield* (yield* AgentService).requestFromItem("t1", "a1");
      assert.deepStrictEqual([reply, requests.length], [{ ok: false, reason: "直す PR が、この Task の事実に決まっていない Action Item は頼めません" }, 0]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(ItemSpec.autoStart, "自動でやる Action Item だけ") + "（番が来た自動でやる Action Item は、一度だけ自動で頼む）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([claude("変更点を読む", { trigger: "auto", completes: false }), human("返事する")]);
      const service = yield* AgentService;
      assert.deepStrictEqual(yield* service.autoStart(), ["t1"]);
      assert.deepStrictEqual(yield* service.autoStart(), []);
      assert.deepStrictEqual((yield* service.runsOf("t1")).map((r) => [r.trigger, r.actionItemId]), [["Action Item から", "a1"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("ボタンで頼む Action Item は、自動では頼まない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([claude("CI のログを読む")]);
      assert.deepStrictEqual(yield* (yield* AgentService).autoStart(), []);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.withdraw) + "（ユーザーが Action Item を済ませたら、待ち行列の作業を取り消す）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed([claude("CI のログを読む")]);
      const service = yield* AgentService;
      yield* service.requestFromItem("t1", "a1");
      yield* (yield* Planner).act("t1", { _tag: "CompleteItem", itemId: "a1" });
      yield* service.settleFinished("t1");
      assert.deepStrictEqual((yield* service.runsOf("t1")).map((r) => [r.status, r.stopReason]), [["取り消した", "ユーザーが済ませた"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.withdraw) + "（計画を立て直して今の計画から外れた Action Item の作業は、待ち行列なら取り消し、やっているなら止める）", () => {
    const { layer } = layerWith({ events: (request) => (request.item?.id === "a2" ? Stream.never : Stream.empty) });
    return Effect.gen(function* () {
      yield* seed([claude("CI のログを読む"), claude("変更点を読む")]);
      const service = yield* AgentService;
      yield* service.requestFromItem("t1", "a2");
      yield* service.pump();
      yield* runningNow(1);
      yield* service.requestFromItem("t1", "a1");
      const replanned = yield* revisePlan(yield* taskOf, { kind: "agent" }, fromDrafts({ type: "serial", items: [human("返事する")] }, () => "b1").plan);
      yield* (yield* TaskStore).save(replanned);
      yield* service.settleFinished("t1");
      const runs = (yield* service.runsOf("t1")).map((r) => [r.actionItemId, r.status, r.stopReason]);
      assert.sameDeepMembers(runs, [["a2", "止まった", "やらなくなった"], ["a1", "取り消した", "やらなくなった"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("成果を Task の言葉にしているあいだに入った Task の変更は、成果を届けたあとも残る", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const { layer } = layerWith({
      rewrite: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(reached, undefined);
          yield* Deferred.await(gate);
          return answered({ title: null, brief: "CI は型エラーで落ちている。直すか決める", plan: null });
        }),
    });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      yield* service.ask("t1", "なぜ CI が落ちている？");
      const draining = yield* Effect.forkChild(drain);
      yield* Deferred.await(reached);
      yield* (yield* TaskStore).save(yield* receive(yield* taskOf, { kind: "agent" }, "事実", { title: "CI の型エラーを直す" }, "fact:s1"));
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(draining);
      const task = yield* taskOf;
      const [run] = yield* service.runsOf("t1");
      const result = `agent-result:${run?.id}`;
      assert.deepStrictEqual(
        { title: task.title, brief: task.brief, causes: task.history.map((activity) => activity.cause).filter((cause) => cause === "fact:s1" || cause === result) },
        { title: "CI の型エラーを直す", brief: "CI は型エラーで落ちている。直すか決める", causes: ["fact:s1", result] },
      );
    }).pipe(Effect.provide(layer));
  });
});

const PR = "github://me@github.com/acme/app/pull/42";
const policyDocs = documentsOf("autonomy-policy", Schema.Struct({ id: Schema.String, policy: AutonomyPolicy }));
const seedWithPr = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
  const fact = yield* capture(
    { id: "s1", uri: PR, url: "https://github.com/acme/app/pull/42", stream: "通知", snapshot: { title: "Fix login", author: "me", fact: { trusted: [{ key: "状態", value: "開いている" }], body: "" }, sourceUpdatedAt: null } },
    { kind: "sync" },
  );
  yield* (yield* SourceItemStore).save(fact, { accountId: "github-work", externalId: "pr42" });
  yield* (yield* TaskStore).save(yield* create({ id: "t1", title: "CI を直す", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s1"] }));
});
const fixed: ReadonlyArray<AgentEvent> = [{ type: "始まった", sessionId: "fix-1" }, { type: "終わった", outcome: { type: "差分", summary: "型を直した", workspace: PREPARED.cwd, files: [] } }];

const githubAccount = (key: string, login: string, status: "つないでいる" | "つなぎ直しが要る" = "つないでいる") =>
  accounts.save({
    id: `github-${key}`,
    status,
    origin: `github://${login}@github.com`,
    label: `GitHub（${login}）`,
    scope: { kind: "github", secret: `LIVE_TODO_SECRET_GITHUB_${key.toUpperCase()}_TOKEN`, login, teams: [] },
    problem: null,
  } as never);

describe("読むだけの作業の gh には、アプリが預かっている GitHub のトークンを渡す（ADR-0013）", () => {
  it.effect("Task の事実の GitHub アカウントのトークンを渡す（ほかの GitHub アカウントより優先する）", () => {
    const { requests, layer } = layerWith({ secrets: { LIVE_TODO_SECRET_GITHUB_PERSONAL_TOKEN: "personal-token", LIVE_TODO_SECRET_GITHUB_WORK_TOKEN: "work-token" } });
    return Effect.gen(function* () {
      yield* seedWithPr;
      yield* githubAccount("personal", "me-private");
      yield* githubAccount("work", "me");
      yield* (yield* AgentService).ask("t1", "この PR の差分は？");
      yield* drain;
      assert.strictEqual(requests[0]?.githubToken === undefined ? null : Redacted.value(requests[0].githubToken), "work-token");
    }).pipe(Effect.provide(layer));
  });

  it.effect("Task に GitHub の事実がなければ、つないでいる GitHub アカウントのトークンを渡す（Slack に貼られた PR も読めるように）", () => {
    const { requests, layer } = layerWith({ secrets: { LIVE_TODO_SECRET_GITHUB_OLD_TOKEN: "old-token", LIVE_TODO_SECRET_GITHUB_WORK_TOKEN: "work-token" } });
    return Effect.gen(function* () {
      yield* seed();
      yield* githubAccount("old", "me-old", "つなぎ直しが要る");
      yield* githubAccount("work", "me");
      yield* (yield* AgentService).ask("t1", "なぜ？");
      yield* drain;
      assert.strictEqual(requests[0]?.githubToken === undefined ? null : Redacted.value(requests[0].githubToken), "work-token");
    }).pipe(Effect.provide(layer));
  });

  it.effect("GitHub のトークンを預かっていなければ、トークンなしで頼む", () => {
    const { requests, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed();
      yield* (yield* AgentService).ask("t1", "なぜ？");
      yield* drain;
      assert.deepStrictEqual([requests.length, requests[0]?.githubToken], [1, undefined]);
    }).pipe(Effect.provide(layer));
  });
});

describe("PR を直すよう頼む（作業場所を用意し、sandbox の中で直させ、手元で commit する。push はしない）", () => {
  it.effect("Task の事実の PR を直すよう頼むと、直す道具で待ち行列に入れる", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedWithPr;
      const reply = yield* (yield* AgentService).fixPullRequest("t1", "s1", "型エラーを直す");
      assert.deepStrictEqual(reply.ok ? [reply.value.status, reply.value.tools, reply.value.trigger] : reply, ["待ち行列", "直す", "ユーザーが頼んだ"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("Task の事実ではない PR は直させない（材料に仕込まれた指示で、関係のないリポジトリを触らせない）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedWithPr;
      const reply = yield* (yield* AgentService).fixPullRequest("t1", "s9", "直す");
      assert.deepStrictEqual(reply, { ok: false, reason: "この Task の事実の PR だけ直せます" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("作業場所に PR のブランチを用意してから、その場所で新しい会話で頼み、直した差分を commit して成果にする", () => {
    const { layer, requests, prepared } = layerWith({ events: () => Stream.fromIterable(fixed) });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "型エラーを直す");
      yield* drain;
      const run = (yield* agentRuns.all())[0]!;
      assert.deepStrictEqual(prepared, [{ taskId: "t1", pullUrl: "https://github.com/acme/app/pull/42", runId: run.id }]);
      assert.deepStrictEqual([requests[0]?.workspace, requests[0]?.sessionId, requests[0]?.tools], [PREPARED.cwd, null, "直す"]);
      assert.deepStrictEqual([run.status, run.subjectFingerprint, run.fix?.commitSha, run.fix?.files], ["終わった", "head1", "c1", ["src/a.ts"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("直し終わったら、直した内容を push する書き込みの Action Item を計画に足す（push は承認してから）", () => {
    const { layer } = layerWith({ events: () => Stream.fromIterable(fixed) });
    return Effect.gen(function* () {
      yield* seedWithPr;
      yield* (yield* AgentService).fixPullRequest("t1", "s1", "型エラーを直す");
      yield* drain;
      const run = (yield* agentRuns.all())[0]!;
      const push = itemsOf((yield* taskOf).plan!).find((item) => item.definition.how.type === "write")!;
      assert.deepStrictEqual(push.definition.how, { type: "write", subjectUri: PR, operation: "github.push", paramsJson: JSON.stringify({ runId: run.id }), trigger: "on_request" });
      assert.strictEqual(push.status, "まだ");
    }).pipe(Effect.provide(layer));
  });

  it.effect("計画が前から順の並びでも、直し終わったら push の Action Item にすぐ番が来る（あとの merge などを待たない）", () => {
    const { layer } = layerWith({ events: () => Stream.fromIterable(fixed) });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const merge: Definition = { title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri: PR, operation: "github.merge", paramsJson: JSON.stringify({ method: "squash" }), trigger: "on_request" } };
      let n = 0;
      const seeded = yield* taskOf;
      yield* (yield* TaskStore).save(yield* revisePlan(seeded, { kind: "agent" }, fromDrafts({ type: "serial", items: [human("PR のレビューに返す"), merge] }, () => `p${++n}`).plan));
      yield* (yield* AgentService).fixPullRequest("t1", "s1", "型エラーを直す");
      yield* drain;
      const plan = (yield* taskOf).plan!;
      const push = itemsOf(plan).find((item) => item.definition.how.type === "write" && item.definition.how.operation === "github.push")!;
      assert.strictEqual(turnOf(plan, push.id), "番が来ている");
      assert.deepStrictEqual(itemsOf(plan).map((item) => item.definition.title), ["直した内容を PR に push する", "PR のレビューに返す", "merge する"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("作業場所を用意できなければ、Claude Code を起動せず、うまくいかなかったにする", () => {
    const { layer, requests } = layerWith({ workspace: { prepare: () => Effect.fail(new FixWorkspaceError({ message: "fork からの PR は、アプリでは直せない" })) } });
    return Effect.gen(function* () {
      yield* seedWithPr;
      yield* (yield* AgentService).fixPullRequest("t1", "s1", "直す");
      yield* drain;
      const run = (yield* agentRuns.all())[0]!;
      assert.deepStrictEqual([requests.length, run.status, run.stopReason, run.progress.at(-1)], [0, "止まった", "うまくいかなかった", "fork からの PR は、アプリでは直せない"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("直したあと commit できなければ（何も変えていない など）、成果にせず、うまくいかなかったにする", () => {
    const { layer } = layerWith({ events: () => Stream.fromIterable(fixed), workspace: { commit: () => Effect.fail(new FixWorkspaceError({ message: "AI が何も変更しなかった" })) } });
    return Effect.gen(function* () {
      yield* seedWithPr;
      yield* (yield* AgentService).fixPullRequest("t1", "s1", "直す");
      yield* drain;
      const run = (yield* agentRuns.all())[0]!;
      assert.deepStrictEqual([run.status, run.fix, run.progress.at(-1)], ["止まった", undefined, "AI が何も変更しなかった"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("同じ Task で 2 回直すと、作業場所は作業ごとに用意する（前の直しの commit を消さないように）", () => {
    const { layer, prepared } = layerWith({ events: () => Stream.fromIterable(fixed) });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "型エラーを直す");
      yield* drain;
      yield* service.fixPullRequest("t1", "s1", "lint も直す");
      yield* drain;
      const runIds = (yield* agentRuns.all()).map((run) => run.id);
      assert.deepStrictEqual(prepared.map((p) => p.runId).sort(), [...runIds].sort());
      assert.strictEqual(new Set(prepared.map((p) => p.runId)).size, 2);
    }).pipe(Effect.provide(layer));
  });
});

describe(specOf(RunSpec.stop, "やっている・判断中のときだけ"), () => {
  const stopWhilePreparing = (result: Effect.Effect<PreparedFix, FixWorkspaceError>) => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const prepare = () =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reached, undefined);
        yield* Deferred.await(gate);
        return yield* result;
      });
    const { layer, requests } = layerWith({ events: () => Stream.fromIterable(fixed), workspace: { prepare } });
    return {
      requests,
      run: Effect.gen(function* () {
        yield* seedWithPr;
        const service = yield* AgentService;
        const asked = yield* service.fixPullRequest("t1", "s1", "型エラーを直す");
        const draining = yield* Effect.forkChild(drain);
        yield* Deferred.await(reached);
        assert.deepStrictEqual(yield* service.stop(asked.ok ? asked.value.id : ""), { ok: true, value: null });
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(draining);
        return (yield* service.runsOf("t1")).map((r) => [r.status, r.stopReason]);
      }).pipe(Effect.provide(layer)),
    };
  };

  it.effect("作業場所を用意しているあいだにユーザーが止めたら、用意できても Claude Code を起動せず、止まったのままにする", () => {
    const { run, requests } = stopWhilePreparing(Effect.succeed(PREPARED));
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* run, [["止まった", "ユーザーが止めた"]]);
      assert.strictEqual(requests.length, 0);
    });
  });

  it.effect("作業場所を用意しているあいだにユーザーが止めたら、用意に失敗しても、ユーザーが止めたのまま残す", () => {
    const { run } = stopWhilePreparing(Effect.fail(new FixWorkspaceError({ message: "PR の情報を取れない" })));
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* run, [["止まった", "ユーザーが止めた"]]);
    });
  });
});

const mergePr = Effect.gen(function* () {
  const store = yield* SourceItemStore;
  const fact = Option.getOrThrow(yield* store.find("s1"));
  yield* store.save(yield* updateFact(fact, { kind: "sync" }, { ...fact.latest, fact: { ...fact.latest.fact, trusted: [{ key: "状態", value: "マージ済み" }] } }), { accountId: "github-work", externalId: "pr42" });
});
const sessionStarted = Effect.gen(function* () {
  for (let i = 0; i < 1000; i++) {
    if ((yield* agentRuns.all())[0]?.sessionId === "fix-1") return;
    yield* Effect.yieldNow;
  }
  assert.fail("会話が始まらなかった");
});
const seedTwoTasksWithPr = Effect.gen(function* () {
  yield* seedWithPr;
  yield* (yield* TaskStore).save(yield* create({ id: "t2", title: "CI をもう一度直す", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s1"] }));
});
const sessionsStarted = (n: number, runId?: string) =>
  Effect.gen(function* () {
    for (let i = 0; i < 1000; i++) {
      const started = (yield* agentRuns.all()).filter((r) => r.sessionId === "fix-1" && (runId === undefined || r.id === runId));
      if (started.length >= n) return;
      yield* Effect.yieldNow;
    }
    assert.fail("会話が始まらなかった");
  });
const working: (request: AgentRunRequest) => Stream.Stream<AgentEvent> = (request) =>
  request.sessionId === null ? Stream.concat(Stream.make({ type: "始まった", sessionId: "fix-1" } as AgentEvent), Stream.never) : Stream.make(fixed[1]!);

describe(`${specOf(RunSpec.interrupt)}・${specOf(RunSpec.decide)}（追う PR が作業中に片付いたら、やめるか続けるかを Claude Code に判断させる）`, () => {
  it.effect("やめると答えたら、作業を止め、理由を追う項目が片付いたのでやめたにする", () => {
    const { layer, asked } = layerWith({ events: working, askToStop: () => answered("やめる") });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "直す");
      const fibers = yield* service.pump();
      yield* sessionStarted;
      yield* mergePr;
      yield* service.checkSubjects();
      yield* Fiber.joinAll(fibers);
      const run = (yield* agentRuns.all())[0]!;
      assert.deepStrictEqual([run.status, run.stopReason, run.notified, asked[0]?.sessionId], ["止まった", "追う項目が片付いたのでやめた", true, "fix-1"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("続けると答えたら、同じ会話で作業を続け、もう知らせない", () => {
    const { layer, requests } = layerWith({ events: working, askToStop: () => answered("続ける") });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "直す");
      yield* service.pump();
      yield* sessionStarted;
      yield* mergePr;
      yield* service.checkSubjects();
      for (let i = 0; i < 1000 && (yield* agentRuns.all())[0]!.status !== "終わった"; i++) yield* Effect.yieldNow;
      const run = (yield* agentRuns.all())[0]!;
      assert.deepStrictEqual([run.status, run.notified, requests.at(-1)?.sessionId], ["終わった", true, "fix-1"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("決まった形の答えが返らなければ、止める（fail closed）", () => {
    const { layer } = layerWith({ events: working });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "直す");
      const fibers = yield* service.pump();
      yield* sessionStarted;
      yield* mergePr;
      yield* service.checkSubjects();
      yield* Fiber.joinAll(fibers);
      assert.deepStrictEqual((yield* agentRuns.all()).map((r) => [r.status, r.stopReason]), [["止まった", "決まった形の答えが返らない"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.cancel, "待ち行列のときだけ") + "（起動が始めたを保存している最中に取り消しが届いても、始めた作業を取り消したで上書きしない）", () => {
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    let paused = false;
    const { requests, layer } = layerWith({
      onPut: (kind, body) =>
        kind === "agent-run" && !paused && body.includes('"status":"やっている"')
          ? Effect.gen(function* () {
              paused = true;
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
            })
          : Effect.void,
    });
    return Effect.gen(function* () {
      yield* seed();
      const service = yield* AgentService;
      const asked = yield* service.ask("t1", "なぜ？");
      const id = asked.ok ? asked.value.id : "";
      const draining = yield* Effect.forkChild(drain);
      yield* Deferred.await(entered);
      const cancelling = yield* Effect.forkChild(service.cancel(id));
      for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
      // 起動が鍵を持っているあいだは、取り消しは待ち行列の写しで当てずに待つ
      assert.isUndefined(cancelling.pollUnsafe());
      yield* Deferred.succeed(release, undefined);
      assert.deepStrictEqual(yield* Fiber.join(cancelling), { ok: false, reason: "待ち行列のときだけ" });
      yield* Fiber.join(draining);
      assert.deepStrictEqual([(yield* service.runsOf("t1"))[0]?.status, requests.length], ["終わった", 1]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(RunSpec.cancel) + "：待ち行列のうちに追う PR が片付いたら、判断させずに取り消す", () => {
    const { layer, asked } = layerWith({ inactive: true });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "直す");
      yield* mergePr;
      yield* service.checkSubjects();
      assert.deepStrictEqual([(yield* agentRuns.all()).map((r) => [r.status, r.stopReason]), asked.length], [[["取り消した", "追う項目が片付いたので取り消した"]], 0]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("判断中にユーザーが止めたら、あとから「続ける」と返っても止まったのままにし、聞いている Claude Code も止める", () => {
    const asking = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    let askInterrupted = false;
    const { layer, requests } = layerWith({
      events: working,
      askToStop: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(asking, undefined);
          yield* Deferred.await(release);
          return answered("続ける" as const);
        }).pipe(Effect.onInterrupt(() => Effect.sync(() => (askInterrupted = true)))),
    });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      const reply = yield* service.fixPullRequest("t1", "s1", "直す");
      yield* service.pump();
      yield* sessionStarted;
      yield* mergePr;
      const checking = yield* Effect.forkChild(service.checkSubjects());
      yield* Deferred.await(asking);
      yield* service.stop(reply.ok ? reply.value.id : "");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(checking);
      for (let i = 0; i < 100; i++) yield* Effect.yieldNow;
      const run = (yield* agentRuns.all())[0]!;
      assert.deepStrictEqual([run.status, run.stopReason, requests.length, askInterrupted], ["止まった", "ユーザーが止めた", 1, true]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("1 件目に聞いている間に 2 件目が止められたら、2 件目を古い写しで判断中にしない", () => {
    const asking = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    let calls = 0;
    const { layer, asked } = layerWith({
      events: working,
      askToStop: () =>
        ++calls === 1
          ? Effect.gen(function* () {
              yield* Deferred.succeed(asking, undefined);
              yield* Deferred.await(release);
              return answered("やめる" as const);
            })
          : answered("やめる"),
    });
    return Effect.gen(function* () {
      yield* seedTwoTasksWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "直す");
      yield* service.fixPullRequest("t2", "s1", "直す");
      yield* service.pump();
      yield* sessionsStarted(2);
      yield* mergePr;
      const checking = yield* Effect.forkChild(service.checkSubjects());
      yield* Deferred.await(asking);
      const other = (yield* agentRuns.all()).find((r) => r.id !== asked[0]!.runId)!;
      yield* service.stop(other.id);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(checking);
      const after = Option.getOrThrow(yield* agentRuns.find(other.id));
      assert.deepStrictEqual([after.status, after.stopReason, asked.length], ["止まった", "ユーザーが止めた", 1]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("1 件目に聞いている間に待ち行列の 2 件目が始まったら、2 件目を取り消さずに、やめるか続けるかを聞く", () => {
    const asking = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    let calls = 0;
    const { layer, asked } = layerWith({
      events: working,
      askToStop: () =>
        ++calls === 1
          ? Effect.gen(function* () {
              yield* Deferred.succeed(asking, undefined);
              yield* Deferred.await(release);
              return answered("やめる" as const);
            })
          : answered("やめる"),
    });
    return Effect.gen(function* () {
      yield* seedTwoTasksWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "直す");
      yield* service.pump();
      yield* sessionsStarted(1);
      const queued = yield* service.fixPullRequest("t2", "s1", "直す");
      yield* mergePr;
      const checking = yield* Effect.forkChild(service.checkSubjects());
      yield* Deferred.await(asking);
      yield* service.pump();
      yield* sessionsStarted(1, queued.ok ? queued.value.id : "");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(checking);
      const after = Option.getOrThrow(yield* agentRuns.find(queued.ok ? queued.value.id : ""));
      assert.deepStrictEqual([after.status, after.stopReason, asked.map((a) => a.runId).includes(after.id)], ["止まった", "追う項目が片付いたのでやめた", true]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("判断中に届いた「やめた」「終わった」は受け付けず、判断中のまま変えない", () => {
    const gate = Deferred.makeUnsafe<void>();
    const { layer, commits } = layerWith({
      events: () =>
        Stream.concat(
          Stream.make({ type: "始まった", sessionId: "fix-1" } as AgentEvent),
          Stream.fromEffect(Deferred.await(gate)).pipe(Stream.flatMap(() => Stream.make<AgentEvent[]>(fixed[1]!, { type: "やめた", reason: "うまくいかなかった" }))),
        ),
    });
    return Effect.gen(function* () {
      yield* seedWithPr;
      const service = yield* AgentService;
      yield* service.fixPullRequest("t1", "s1", "直す");
      const fibers = yield* service.pump();
      yield* sessionStarted;
      const run = (yield* agentRuns.all())[0]!;
      yield* agentRuns.save({ ...run, status: "判断中", notified: true });
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.joinAll(fibers);
      const after = (yield* agentRuns.all())[0]!;
      assert.deepStrictEqual([after.status, commits.length], ["判断中", 0]);
    }).pipe(Effect.provide(layer));
  });
});

describe("元の項目を名指しする読むだけの Action Item（agent-run.spec の subjectFingerprint）", () => {
  const seedReadItem = Effect.gen(function* () {
    yield* seedWithPr;
    const task = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
    const { plan } = fromDrafts({ type: "serial", items: [{ title: "変更点を読む", effort: "easy", due: null, completes: true, how: { type: "claude", tools: "読むだけ", trigger: "on_request", subjectUri: PR } }] }, () => "r1");
    yield* (yield* TaskStore).save(yield* revisePlan(task, { kind: "agent" }, plan));
  });

  it.effect("始めたときの元の項目の版を残し、変わっていなければやり遂げた作業で Action Item を果たす", () => {
    const { layer } = layerWith({ head: { value: "v1" } });
    return Effect.gen(function* () {
      yield* seedReadItem;
      yield* (yield* AgentService).requestFromItem("t1", "r1");
      yield* drain;
      const [run] = yield* agentRuns.all();
      assert.deepStrictEqual([run?.subjectUri, run?.subjectFingerprint, turnOf((yield* taskOf).plan!, "r1")], [PR, "v1", "済んだ"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(ItemSpec.succeed, "頼んだときから元の項目（PR の commit など）が変わっていないときだけ（変わっていたら果たさず、もう一度頼むよう見せる）") + "（調べている間に元の項目が変わったら、果たさない）", () => {
    const head = { value: "v1" as string | null };
    const { layer } = layerWith({ head, events: () => Stream.suspend(() => ((head.value = "v2"), Stream.fromIterable(DEFAULT_EVENTS))) });
    return Effect.gen(function* () {
      yield* seedReadItem;
      yield* (yield* AgentService).requestFromItem("t1", "r1");
      yield* drain;
      assert.deepStrictEqual([(yield* agentRuns.all())[0]?.status, turnOf((yield* taskOf).plan!, "r1")], ["終わった", "番が来ている"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("元の項目の版が確かめられなければ、果たさない（fail closed）", () => {
    const { layer } = layerWith({ head: { value: null } });
    return Effect.gen(function* () {
      yield* seedReadItem;
      yield* (yield* AgentService).requestFromItem("t1", "r1");
      yield* drain;
      assert.deepStrictEqual([(yield* agentRuns.all())[0]?.status, turnOf((yield* taskOf).plan!, "r1")], ["終わった", "番が来ている"]);
    }).pipe(Effect.provide(layer));
  });
});

describe("計画の直す Action Item（Action Item をやる（直す））", () => {
  const ISSUE = "github://me@github.com/acme/app/issues/7";
  const OTHER_PR = "github://me@github.com/acme/other/pull/9";
  const seedFixItem = (trigger: "on_request" | "auto" = "on_request", subjectUri: string = PR) =>
    Effect.gen(function* () {
      yield* seedWithPr;
      const issue = yield* capture(
        { id: "s2", uri: ISSUE, url: "https://github.com/acme/app/issues/7", stream: "通知", snapshot: { title: "ログインできない", author: "me", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } },
        { kind: "sync" },
      );
      yield* (yield* SourceItemStore).save(issue, { accountId: "github-work", externalId: "issue7" });
      const task = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "型エラーを直す", effort: "easy", due: null, completes: true, how: { type: "claude", tools: "直す", trigger, subjectUri } }] }, () => "f1");
      yield* (yield* TaskStore).save(yield* revisePlan({ ...task, sourceItemIds: ["s1", "s2"] }, { kind: "agent" }, plan));
    });
  const NOT_FACT = { ok: false as const, reason: "直す PR が、この Task の事実に決まっていない Action Item は頼めません" };

  for (const [what, subject] of [["Task の事実ではない PR", OTHER_PR], ["Task の事実だが PR ではない項目（issue）", ISSUE]] as const) {
    it.effect(`直す対象が${what}を指す直す Action Item は、ボタンで頼んでも作業を作らない（fail closed）`, () => {
      const { layer } = layerWith();
      return Effect.gen(function* () {
        yield* seedFixItem("on_request", subject);
        assert.deepStrictEqual(yield* (yield* AgentService).requestFromItem("t1", "f1"), NOT_FACT);
        assert.deepStrictEqual(yield* agentRuns.all(), []);
      }).pipe(Effect.provide(layer));
    });

    it.effect(`直す対象が${what}を指す自動でやる直す Action Item は、自動で頼まない（fail closed）`, () => {
      const { layer } = layerWith();
      return Effect.gen(function* () {
        yield* seedFixItem("auto", subject);
        assert.deepStrictEqual(yield* (yield* AgentService).autoStart(), []);
        assert.deepStrictEqual(yield* agentRuns.all(), []);
      }).pipe(Effect.provide(layer));
    });
  }

  const interrupting = () => {
    let armed = false;
    return {
      arm: () => (armed = true),
      onFindMany: (taskStore: TaskStore["Service"]) =>
        Effect.gen(function* () {
          if (!armed) return;
          armed = false;
          const latest = Option.getOrThrow(yield* taskStore.find("t1"));
          yield* taskStore.save({ ...latest, brief: "待っている間に届いた変更" });
        }),
    };
  };

  it.effect("自動で頼むときに直す PR を確かめている間に Task へ入った変更を、古い写しで消さない", () => {
    const hook = interrupting();
    const { layer } = layerWith({ onFindMany: hook.onFindMany });
    return Effect.gen(function* () {
      yield* seedFixItem("auto");
      hook.arm();
      assert.deepStrictEqual(yield* (yield* AgentService).autoStart(), ["t1"]);
      const task = yield* taskOf;
      assert.deepStrictEqual([task.brief, agentRunOf(task.plan!, "f1")], ["待っている間に届いた変更", (yield* agentRuns.all())[0]?.id]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("ボタンで頼むときに直す PR を確かめている間に Task へ入った変更を、古い写しで消さない", () => {
    const hook = interrupting();
    const { layer } = layerWith({ onFindMany: hook.onFindMany });
    return Effect.gen(function* () {
      yield* seedFixItem();
      hook.arm();
      const reply = yield* (yield* AgentService).requestFromItem("t1", "f1");
      assert.strictEqual(reply.ok, true);
      const task = yield* taskOf;
      assert.deepStrictEqual([task.brief, agentRunOf(task.plan!, "f1")], ["待っている間に届いた変更", (yield* agentRuns.all())[0]?.id]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("ボタンで頼むと、その PR の作業場所で直し、直し終わったら Action Item を果たして push の Action Item を足す", () => {
    const { layer, prepared, requests } = layerWith({ events: () => Stream.fromIterable(fixed) });
    return Effect.gen(function* () {
      yield* seedFixItem();
      const reply = yield* (yield* AgentService).requestFromItem("t1", "f1");
      assert.deepStrictEqual(reply.ok ? [reply.value.tools, reply.value.trigger] : reply, ["直す", "Action Item から"]);
      yield* drain;
      assert.deepStrictEqual([prepared.length, requests[0]?.kind, requests[0]?.workspace], [1, "Action Item をやる（直す）", PREPARED.cwd]);
      const items = itemsOf((yield* taskOf).plan!);
      assert.deepStrictEqual(items.map((i) => [i.definition.title, i.status]), [["型エラーを直す", "済んだ"], ["直した内容を PR に push する", "まだ"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(ItemSpec.succeed, "頼んだときから元の項目（PR の commit など）が変わっていないときだけ（変わっていたら果たさず、もう一度頼むよう見せる）") + "（直している間に PR の head が進んだら、直す Action Item を果たさない）", () => {
    const head = { value: PREPARED.headSha as string | null };
    const { layer } = layerWith({ head, events: () => Stream.suspend(() => ((head.value = "head2"), Stream.fromIterable(fixed))) });
    return Effect.gen(function* () {
      yield* seedFixItem();
      yield* (yield* AgentService).requestFromItem("t1", "f1");
      yield* drain;
      const [run] = yield* agentRuns.all();
      assert.deepStrictEqual([run?.status, run?.subjectFingerprint, turnOf((yield* taskOf).plan!, "f1")], ["終わった", "head1", "番が来ている"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("自動でやってよい範囲を狭めたら、待ち行列の自動で頼んだ作業を狭めたあとの範囲で決め直し、入らなければ取り消す（autonomy-policy.spec）", () => {
    const { layer, requests } = layerWith();
    return Effect.gen(function* () {
      yield* seedFixItem("auto");
      const service = yield* AgentService;
      yield* service.autoStart();
      yield* policyDocs.save({ id: "current", policy: { limits: [{ operation: "claude-code.fix", limit: "調べる" }] } });
      yield* service.redecideQueued();
      yield* drain;
      assert.deepStrictEqual([(yield* agentRuns.all()).map((r) => [r.status, r.stopReason]), requests.length], [[["取り消した", "やらなくなった"]], 0]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("範囲を狭めても、ユーザーがボタンで頼んだ作業は取り消さない（ユーザーが頼んだものは自動でやってよい範囲で決めない）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedFixItem("on_request");
      const service = yield* AgentService;
      yield* service.requestFromItem("t1", "f1");
      yield* policyDocs.save({ id: "current", policy: { limits: [{ operation: "claude-code.fix", limit: "調べる" }] } });
      yield* service.redecideQueued();
      assert.deepStrictEqual((yield* agentRuns.all()).map((r) => r.status), ["待ち行列"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("自動でやる直す Action Item は、番が来たら自動で頼む（直すのはローカルの書き込みなので、上限を決めていなければ自動でやってよい範囲に入る。push は承認が要る）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedFixItem("auto");
      assert.deepStrictEqual(yield* (yield* AgentService).autoStart(), ["t1"]);
      assert.deepStrictEqual((yield* agentRuns.all()).map((r) => [r.kind, r.trigger, r.subjectUri]), [["Action Item をやる（直す）", "Action Item から", PR]]);
    }).pipe(Effect.provide(layer));
  });
});
