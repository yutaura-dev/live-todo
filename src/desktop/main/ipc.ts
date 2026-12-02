import { Effect, Redacted, Schema } from "effect";
import { AccountCommand, type AccountReply, AiCommand, type AiCostView, Command, InboxCommand, type InboxView, Query, RecurringCommand, type RecurringScreen, type Reply } from "../shared/api.js";
import { RecurringService } from "./recurring/recurring-service.js";
import { ProposalService } from "./proposals/proposal-service.js";
import { AccountService, accounts } from "./sources/account-service.js";
import { SyncRunner } from "./sources/sync-runner.js";
import { WriteService } from "./writes/write-service.js";
import { AiSettingsService } from "./ai/ai-settings-service.js";
import { TaskService } from "./task-service.js";
import { AgentService } from "./agent/agent-service.js";
import { WatchService } from "./watch/watch-service.js";
import { AiServices } from "./ai/ai-services.js";
import { Later } from "./later.js";
import { AiUsageLog } from "./ai/ai-usage-log.js";
import { purposeLabel } from "./ai/purpose-labels.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { isAllowedExternalUrl } from "./external-links.js";

const decodeCommand = Schema.decodeUnknownEffect(Command);
const decodeQuery = Schema.decodeUnknownEffect(Query);
const decodeAiCommand = Schema.decodeUnknownEffect(AiCommand);
const decodeInboxCommand = Schema.decodeUnknownEffect(InboxCommand);
const decodeAccountCommand = Schema.decodeUnknownEffect(AccountCommand);
const decodeRecurringCommand = Schema.decodeUnknownEffect(RecurringCommand);

export const handleCommand = (raw: unknown) =>
  Effect.gen(function* () {
    const service = yield* TaskService;
    const agents = yield* AgentService;
    const writes = yield* WriteService;
    return yield* decodeCommand(raw).pipe(
      Effect.matchEffect({
        onFailure: () => Effect.succeed({ ok: false, reason: "操作の形が正しくありません" } as const),
        onSuccess: (command) =>
          service.command(command).pipe(
            // 済ませた・やらなくなった Action Item の作業をやめ、番が来た Action Item をやり遂げていた作業で果たす
            Effect.tap((reply) => (reply.ok && "id" in command ? settleAgents(agents, service, writes, command.id) : Effect.void)),
          ),
      }),
    );
  });

const settleAgents = (agents: AgentService["Service"], tasks: TaskService["Service"], writes: WriteService["Service"], taskId: string) =>
  Effect.gen(function* () {
    yield* agents.settleFinished(taskId);
    yield* writes.withdrawSkipped(taskId);
    yield* agents.autoStart();
    yield* agents.pump();
    yield* tasks.notify(taskId);
  }).pipe(Effect.catchTag("StoreCorrupted", () => Effect.void));

/**
 * 後から行った処理（計画を立てる・提案を足す・下書きを書く など）が終わったら、操作の応答のあとと同じように、その Task の Claude Code の作業を片付け、自動でやる作業を始める
 * （応答のあとの settleAgents は、計画ができる前に走るので、できた計画の自動の作業はここで始める）。起動したときに 1 回だけ登録する
 */
export const settleAfterward = Effect.gen(function* () {
  const later = yield* Later;
  const agents = yield* AgentService;
  const tasks = yield* TaskService;
  const writes = yield* WriteService;
  yield* later.onSettled((taskIds) => Effect.forEach(taskIds, (id) => settleAgents(agents, tasks, writes, id), { discard: true }));
});

export const handleQuery = (raw: unknown) =>
  Effect.gen(function* () {
    const service = yield* TaskService;
    const settings = yield* AiSettingsService;
    const runner = yield* SyncRunner;
    const usage = yield* AiUsageLog;
    return yield* decodeQuery(raw).pipe(
      Effect.matchEffect({
        onFailure: () => Effect.succeed({ ok: false, reason: "読み出しの形が正しくありません" } as const),
        onSuccess: (query): Effect.Effect<Reply<unknown>> =>
          query._tag === "Board"
            ? service.board()
            : query._tag === "Task"
              ? service.task(query.id)
              : query._tag === "SyncRuns"
                ? Effect.gen(function* () {
                    return { ok: true, value: (yield* runner.runs()).map(({ id: _id, ...run }) => run) } as const;
                  }).pipe(Effect.catchTag("StoreCorrupted", () => Effect.succeed({ ok: false, reason: "保存したものを読めませんでした" } as const)))
                : query._tag === "AiCosts"
                  ? Effect.gen(function* () {
                      const costs = yield* usage.costs(query.period);
                      const uses = costs.uses.map((use) => ({ ...use, rows: use.rows.map((row) => ({ ...row, label: purposeLabel(row.purpose) })) }));
                      return { ok: true, value: { period: query.period, ...costs, uses } satisfies AiCostView } as const;
                    })
                  : Effect.map(settings.view(), (value) => ({ ok: true, value }) as const),
      }),
    );
  });

export const handleAiCommand = (raw: unknown) =>
  Effect.gen(function* () {
    const settings = yield* AiSettingsService;
    const tasks = yield* TaskService;
    return yield* decodeAiCommand(raw).pipe(
      Effect.matchEffect({
        onFailure: () => Effect.succeed({ ok: false, reason: "操作の形が正しくありません" } as const),
        onSuccess: (command) =>
          command._tag === "DescribeYourself"
            ? settings.describeYourself(command.text)
            : settings.configure(command.use, {
            platform: command.platform,
            ...(command.model === undefined ? {} : { model: command.model }),
            ...(command.apiKey === undefined ? {} : { apiKey: Redacted.make(command.apiKey) }),
            ...(command.endpoint === undefined ? {} : { endpoint: command.endpoint }),
          }).pipe(
            // 使えるようになったら、AI 設定がないあいだ未判定のまま置いた優先度を決め直す（返事は待たせない）
            Effect.tap((reply) => (reply.ok && reply.value.status === "使える" ? Effect.forkDetach(tasks.refreshAll()) : Effect.void)),
          ),
      }),
    );
  });

const inboxView = Effect.gen(function* () {
  const proposals = yield* ProposalService;
  const accounts = yield* AccountService;
  const writes = yield* WriteService;
  const sync = yield* (yield* SyncRunner).status();
  return { proposals: yield* proposals.list(), undecided: yield* proposals.undecided(), accounts: yield* accounts.list(), writes: yield* writes.list(), autonomy: yield* writes.autonomy(), sync } as InboxView;
});

/** 取り込みを 1 回回し、変わった Task を画面に知らせる（起動したとき・決まった間隔で・ユーザーが頼んだとき） */
/** つないでいるアカウントのサイトのホスト（GitHub は github.com、Slack はワークスペースのドメイン）。メールのように、開く先のサイトが決まらないものは入れない */
const webHostOf = (origin: string): string | null => {
  const [scheme, rest] = origin.split("://");
  if (rest === undefined) return null;
  if (scheme === "github") return rest.split("@").at(-1) ?? null;
  if (scheme === "slack") return rest;
  return null;
};

/**
 * 画面のリンクを既定のブラウザで開いてよいか。アプリが用意したリンク・取り込んだ事実の開く先・つないでいるアカウントのサイトの https だけを開く。
 * どの https でも開くようにしない理由: 外の人が書いた文や AI が書いた文に載ったリンクで、知らないサイトを開かせないため。つないでいるサイトは、
 * 提案の作業の中身にある PR（取り込んでいないリポジトリのもの）を開けるようにするために足した（task-proposal.spec の画面）
 */
export const opensExternally = (url: string) =>
  Effect.gen(function* () {
    if (isAllowedExternalUrl(url)) return true;
    if (!URL.canParse(url) || new URL(url).protocol !== "https:") return false;
    if (yield* (yield* SourceItemStore).hasUrl(url)) return true;
    const host = new URL(url).host;
    return (yield* accounts.all()).some((account) => account.status === "つないでいる" && webHostOf(account.origin) === host);
  });

export const syncOnce = Effect.gen(function* () {
  // AI 設定が使えないあいだは、取り込み・見張り・書き込み・Claude Code をまとめて止める（直すまでアプリ全体を使えない。ai-settings.spec）
  if (!(yield* (yield* AiServices).active)) return [];
  const runner = yield* SyncRunner;
  const tasks = yield* TaskService;
  const writes = yield* WriteService;
  const outcomes = yield* runner.runOnce();
  // 待つ条件が成り立った Action Item を済ませる（済んで番が来た書き込み・Claude Code も、続けて動かす）
  const watched = yield* (yield* WatchService).runOnce().pipe(Effect.orElseSucceed(() => []));
  // 取り込みで番が来た「自動でやる」書き込みを、範囲に入るものだけ書き込む
  const written = yield* writes.autoRun().pipe(Effect.orElseSucceed(() => []));
  const agents = yield* AgentService;
  // 追う PR が片付いた作業を、取り消す・やめるか続けるか聞く（Claude Code に聞くと時間がかかるので、取り込みの回を待たせない）
  yield* Effect.forkDetach(agents.checkSubjects().pipe(Effect.ignore));
  // 見張り・書き込み・取り込みで計画が進んだ Task は、番が来た Action Item を、やり遂げていた Claude Code の作業で果たす
  for (const id of new Set([...outcomes.flatMap((outcome) => outcome.changedTaskIds), ...watched, ...written])) {
    yield* agents.settleFinished(id).pipe(Effect.ignore);
    yield* writes.withdrawSkipped(id).pipe(Effect.ignore);
  }
  const asked = yield* agents.autoStart().pipe(Effect.orElseSucceed(() => []));
  yield* agents.pump().pipe(Effect.ignore);
  for (const id of new Set([...outcomes.flatMap((outcome) => outcome.changedTaskIds), ...watched, ...written, ...asked])) yield* tasks.notify(id);
  return outcomes;
});

/**
 * 取り込んだ事実を振り分け、1 件振り分けるたびに announce で画面に知らせる（取り込みの回とは別に、決まった間隔で回す）。
 * Task が変わらず提案だけができたときも知らせるので、TaskService.notify（Task の ID を渡す）ではなく announce を受け取る
 */
export const routeOnce = (announce: Effect.Effect<void>) =>
  Effect.gen(function* () {
    if (!(yield* (yield* AiServices).active)) return;
    const agents = yield* AgentService;
    const writes = yield* WriteService;
    // 画面を開いていなくても推移が途切れないよう、振り分けの回ごとに数える（routing-backlog.value）
    yield* (yield* SyncRunner).recordBacklog().pipe(Effect.ignore);
    yield* (yield* SyncRunner).routePending((changed) =>
      Effect.gen(function* () {
        for (const id of new Set(changed)) {
          yield* agents.settleFinished(id).pipe(Effect.ignore);
          yield* writes.withdrawSkipped(id).pipe(Effect.ignore);
        }
        yield* announce;
      }),
    );
  });

/** 提案・事実・アカウントの画面。null が届いたら今の姿を返し、操作が届いたら当ててから今の姿を返す */
export const handleInbox = (raw: unknown) =>
  Effect.gen(function* () {
    const proposals = yield* ProposalService;
    const accounts = yield* AccountService;
    const tasks = yield* TaskService;
    const writes = yield* WriteService;
    const agents = yield* AgentService;
    const forTask = (taskId: string) => <A>(reply: Reply<A>) => (reply.ok ? { ok: true as const, value: { taskId } } : reply);
    if (raw !== null) {
      const decoded = yield* decodeInboxCommand(raw).pipe(Effect.option);
      if (decoded._tag === "None") return { ok: false, reason: "操作の形が正しくありません" } as Reply<InboxView>;
      const command = decoded.value;
      const result: Reply<unknown> =
        command._tag === "AcceptProposal"
          ? yield* proposals.accept(command.id)
          : command._tag === "DeclineProposal"
            ? yield* proposals.decline(command.id)
            : command._tag === "RemoveProposalItem"
              ? yield* proposals.removeItem(command.id, command.itemId)
            : command._tag === "RouteFact"
              ? yield* proposals.routeFact(command.id, command.to)
              : command._tag === "FinishAddAccount"
                ? yield* accounts.finishAdd(command.pendingId, { label: command.label, repositories: command.repositories, ...(command.canvas === undefined ? {} : { canvas: command.canvas }) })
                : command._tag === "CancelAddAccount"
                  ? yield* accounts.cancelAdd(command.pendingId).pipe(Effect.as({ ok: true as const, value: null }))
                : command._tag === "ChangeAccountScope"
                  ? yield* accounts.changeScope(command.id, command.repositories, command.canvas).pipe(
                      // 範囲の外になった事実を消し、広げたなら初めの取り込みからやり直す。外した種類は止め、戻した種類は初めから取り込む（account.spec の links）
                      Effect.tap((reply) =>
                        Effect.gen(function* () {
                          if (!reply.ok) return;
                          const runner = yield* SyncRunner;
                          yield* runner.rescope(command.id, reply.value.outOfScope, reply.value.widened);
                          for (const { stream, included } of reply.value.streams) yield* runner.setStream(command.id, stream, included);
                        }),
                      ),
                    )
                : command._tag === "ReconnectSlackWithLogin"
                  ? yield* accounts.reconnectWithSlackLogin(command.id)
                : command._tag === "RemoveAccount"
                  ? yield* accounts.remove(command.id).pipe(Effect.tap((reply) => (reply.ok ? writes.forgetAccount(reply.value.origin) : Effect.void)))
                : command._tag === "ReconnectAccount"
                  ? yield* accounts.reconnect(command.id, { ...(command.token === undefined ? {} : { token: Redacted.make(command.token) }), ...(command.cookie === undefined ? {} : { cookie: Redacted.make(command.cookie) }) })
                : command._tag === "ConfirmRemoval"
                  ? yield* (yield* SyncRunner).confirmRemoval(command.id)
                : command._tag === "RejectRemoval"
                  ? yield* (yield* SyncRunner).rejectRemoval(command.id)
                : command._tag === "SetSyncInterval"
                  ? yield* (yield* SyncRunner).setInterval(command.source, command.minutes)
                  : command._tag === "RequestWrite"
                    ? yield* writes.requestFromItem(command.taskId, command.itemId)
                    : command._tag === "ApproveWrite"
                      ? yield* writes.approve(command.id)
                      : command._tag === "CancelWrite"
                        ? yield* writes.cancel(command.id)
                        : command._tag === "SetOperationLimit"
                          ? yield* writes.setLimit(command.account, command.operation, command.limit).pipe(Effect.tap((reply) => (reply.ok ? agents.redecideQueued() : Effect.void)))
                        : command._tag === "ConfirmCompletion"
                          ? yield* writes.confirmCompletion(command.taskId, command.shown).pipe(Effect.map((reply) => (reply.ok ? { ok: true as const, value: { taskId: command.taskId } } : reply)))
                          : command._tag === "EffectAction"
                            ? yield* writes.effectAction(command.taskId, command.effectId, command.action).pipe(Effect.map((reply) => (reply.ok ? { ok: true as const, value: { taskId: command.taskId } } : reply)))
                            : command._tag === "AskAgent"
                              ? yield* agents.ask(command.taskId, command.request).pipe(Effect.map(forTask(command.taskId)), Effect.tap(() => agents.pump()))
                              : command._tag === "RequestAgent"
                                ? yield* agents.requestFromItem(command.taskId, command.itemId).pipe(Effect.map(forTask(command.taskId)), Effect.tap(() => agents.pump()))
                                : command._tag === "StopAgent"
                                  ? yield* agents.stop(command.id)
                                  : command._tag === "CancelAgent"
                                    ? yield* agents.cancel(command.id)
                                    : { ok: true, value: yield* syncOnce };
      if (!result.ok) return result as Reply<InboxView>;
      const value = result.value as { taskId?: string | null } | null;
      // 書き込みが済んだ・完了待ちを進めたなどで計画が進んだら、番が来た Action Item をやり遂げていた作業で果たしてから知らせる
      if (value !== null && typeof value === "object" && "taskId" in value && typeof value.taskId === "string") yield* settleAgents(agents, tasks, writes, value.taskId);
    }
    return { ok: true, value: yield* inboxView } as Reply<InboxView>;
  }).pipe(Effect.catchTag("StoreCorrupted", () => Effect.succeed({ ok: false, reason: "保存したものを読めませんでした" } as Reply<InboxView>)));

export const handleAccount = (raw: unknown) =>
  Effect.gen(function* () {
    const accounts = yield* AccountService;
    const decoded = yield* decodeAccountCommand(raw).pipe(Effect.option);
    if (decoded._tag === "None") return { ok: false, reason: "操作の形が正しくありません" } as Reply<AccountReply>;
    const command = decoded.value;
    const tagged =
      <T extends AccountReply["_tag"]>(tag: T) =>
      <A extends object>(reply: Reply<A>): Reply<AccountReply> =>
        reply.ok ? { ok: true, value: { _tag: tag, ...reply.value } as unknown as AccountReply } : reply;
    switch (command._tag) {
      case "ConnectGitHub":
        return tagged("Connection")(yield* accounts.connectGitHub(Redacted.make(command.token)));
      case "ConnectGmail":
        return tagged("Connection")(yield* accounts.connectGmail({ signIn: command.signIn }));
      case "ConnectSlack":
        return tagged("Connection")(yield* accounts.connectSlack({ workspace: command.workspace }));
      case "ConnectSlackManually":
        return tagged("Connection")(
          yield* accounts.connectSlackManually({ workspace: command.workspace, userAgent: command.userAgent, token: Redacted.make(command.token), cookie: Redacted.make(command.cookie) }),
        );
      case "ScopePreview":
        return tagged("ScopePreview")(yield* accounts.scopePreview(command.id, command.repositories, command.canvas));
      case "RemovalPreview":
        return tagged("RemovalPreview")(yield* accounts.removalPreview(command.id));
      case "PendingRepositories": {
        const reply = yield* accounts.pendingRepositories(command.pendingId);
        return reply.ok ? { ok: true, value: { _tag: "Repositories", names: [...reply.value] } } : reply;
      }
    }
  }).pipe(Effect.catchTag("StoreCorrupted", () => Effect.succeed({ ok: false, reason: "保存したものを読めませんでした" } as Reply<AccountReply>)));

/** 定期の Task の画面。null が届いたら今の姿を返し、操作が届いたら当てて、作った Task を知らせてから今の姿を返す */
export const handleRecurring = (raw: unknown) =>
  Effect.gen(function* () {
    const recurring = yield* RecurringService;
    const tasks = yield* TaskService;
    let pending: RecurringScreen["pending"] = null;
    if (raw !== null) {
      const decoded = yield* decodeRecurringCommand(raw).pipe(Effect.option);
      if (decoded._tag === "None") return { ok: false, reason: "操作の形が正しくありません" } as Reply<RecurringScreen>;
      const command = decoded.value;
      if (command._tag === "PendingRecurring") pending = yield* recurring.pending(command.id, command.schedule);
      else {
        const result: Reply<{ created?: ReadonlyArray<string>; taskId?: string }> =
          command._tag === "DraftRecurringFromTask"
            ? yield* recurring.draftFrom(command.taskId)
            : command._tag === "ApproveRecurringDraft"
              ? yield* recurring.approveDraft(command.taskId, command.input, command.latest)
              : command._tag === "DismissRecurringDraft"
                ? yield* recurring.dismissDraft(command.taskId)
                : command._tag === "DefineRecurring"
            ? yield* recurring.define(command.input, command.latest)
            : command._tag === "EditRecurring"
              ? yield* recurring.edit(command.id, command.input, command.latest)
              : command._tag === "PauseRecurring"
                ? yield* recurring.pause(command.id)
                : command._tag === "ResumeRecurring"
                  ? yield* recurring.resume(command.id, command.latest)
                  : command._tag === "RemoveRecurring"
                    ? yield* recurring.remove(command.id)
                    : yield* recurring.createNow(command.id);
        if (!result.ok) return result as Reply<RecurringScreen>;
        for (const id of [...(result.value.created ?? []), ...(result.value.taskId === undefined ? [] : [result.value.taskId])]) yield* tasks.notify(id);
      }
    }
    return { ok: true, value: { rules: yield* recurring.list(), previews: yield* recurring.previews(), pending } } as Reply<RecurringScreen>;
  }).pipe(Effect.catchTag("StoreCorrupted", () => Effect.succeed({ ok: false, reason: "保存したものを読めませんでした" } as Reply<RecurringScreen>)));

/** 直近の回をまだ作っていない定期の Task の決まりから、Task を作って知らせる（起動したとき・1 時間おき） */
export const recurringOnce = Effect.gen(function* () {
  const created = yield* (yield* RecurringService).check();
  const tasks = yield* TaskService;
  for (const id of created) yield* tasks.notify(id);
  return created;
});
