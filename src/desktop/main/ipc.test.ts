import { FixWorkspace } from "./agent/fix-workspace.js";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { StoreDatabase } from "../../store/database.js";
import { StoreCorrupted } from "../../store/task-store.js";
import { AgentService } from "./agent/agent-service.js";
import { handleAccount, handleAiCommand, handleCommand, handleInbox, handleQuery, handleRecurring, opensExternally, routeOnce, settleAfterward, syncOnce } from "./ipc.js";
import { Later } from "./later.js";
import { capture } from "../../domain/source-item/source-item.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { WatchService } from "./watch/watch-service.js";
import { AccountService, accounts } from "./sources/account-service.js";
import { addAccount, connect as connectAccount } from "../../domain/account/account.js";
import { WriteService } from "./writes/write-service.js";
import { AiConnector } from "./ai/connector.js";
import { AiServices } from "./ai/ai-services.js";
import { SyncRunner } from "./sources/sync-runner.js";
import { SourceGateway } from "./sources/gateway.js";
import { WriteProvider } from "./writes/write-provider.js";
import { agentTest } from "../../llm/agent/test-double.js";
import { unanswered } from "../../llm/shared/answer.js";
import { desktopLayer } from "./layer.js";
import { Calendar } from "./prioritizer.js";
import { sequentialIds, TaskService } from "./task-service.js";

const layer = desktopLayer({ database: StoreDatabase.layer({ filename: ":memory:" }), calendar: Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" }), ids: sequentialIds("t"), connector: AiConnector.unavailable, gateway: SourceGateway.live, writer: (stores) => WriteProvider.live().pipe(Layer.provide(stores), Layer.provide(FixWorkspace.none)), agent: agentTest({ run: () => [], askToStop: () => unanswered("Missing") }).layer });

// 取り込みの回は AI 設定が使えるときだけ動くので、回の中身を確かめるテストでは使えるにする
const aiActive = Effect.gen(function* () {
  const ai = yield* AiServices;
  return AiServices.of({ ...ai, active: Effect.succeed(true) });
});

describe("IPC（renderer から届いたものを、形を確かめてから TaskService に渡す）", () => {
  it.effect("後から行った処理（計画を立てる など）が終わったら、その Task の Claude Code の作業を片付け、自動でやる作業を始めに行く", () =>
    Effect.gen(function* () {
      const agents = yield* AgentService;
      const settled: string[] = [];
      let started = 0;
      yield* settleAfterward.pipe(
        Effect.provideService(
          AgentService,
          AgentService.of({ ...agents, settleFinished: (id) => Effect.sync(() => void settled.push(id)), autoStart: () => Effect.sync(() => ((started += 1), [])) }),
        ),
      );
      const later = yield* Later;
      yield* later.run(["t1"], "計画", Effect.void);
      yield* later.whenIdle;
      assert.deepStrictEqual({ settled, started }, { settled: ["t1"], started: 1 });
    }).pipe(Effect.provide(layer)));


  it.effect("形の正しい操作は、そのまま当てる", () =>
    Effect.gen(function* () {
      const reply = yield* handleCommand({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      assert.isTrue(reply.ok);
    }).pipe(Effect.provide(layer)));

  it.effect("形の正しくない操作は、当てずに断る（renderer からは何が届くか分からないため）", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handleCommand({ _tag: "DeleteEverything" }), { ok: false, reason: "操作の形が正しくありません" });
      assert.deepStrictEqual(yield* handleCommand({ _tag: "CompleteTask", id: "" }), { ok: false, reason: "操作の形が正しくありません" });
    }).pipe(Effect.provide(layer)));

  it.effect("ボードと Task の読み出しも、形を確かめる", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handleQuery({ _tag: "Board" }), { ok: true, value: [] });
      assert.deepStrictEqual(yield* handleQuery({ _tag: "Task" }), { ok: false, reason: "読み出しの形が正しくありません" });
    }).pipe(Effect.provide(layer)));

  it.effect("AI の費用は、期間を確かめてから、その期間の内訳を返す（Decisions と Generation だけ）", () =>
    Effect.gen(function* () {
      const reply = yield* handleQuery({ _tag: "AiCosts", period: "今月" });
      assert.deepStrictEqual(reply.ok ? (reply.value as { from: string; to: string; uses: Array<{ use: string }> }) : reply, {
        period: "今月",
        from: "2026-11-01",
        to: "2026-11-28",
        totalUsd: 0,
        excludesUnpriced: false,
        uses: [
          { use: "Decisions", calls: 0, usd: 0, excludesUnpriced: false, rows: [] },
          { use: "Generation", calls: 0, usd: 0, excludesUnpriced: false, rows: [] },
        ],
      } as never);
      assert.deepStrictEqual(yield* handleQuery({ _tag: "AiCosts", period: "去年" }), { ok: false, reason: "読み出しの形が正しくありません" });
    }).pipe(Effect.provide(layer)));

  it.effect("AI 設定の操作も、形を確かめる", () =>
    Effect.gen(function* () {
      const openai = { _tag: "ConfigureAi", use: "decisions", platform: "openai-decisions", model: "gpt-6-luna" };
      assert.deepStrictEqual(yield* handleAiCommand({ _tag: "ConfigureAi", use: "everything", platform: "x" }), { ok: false, reason: "操作の形が正しくありません" });
      assert.deepStrictEqual(yield* handleAiCommand(openai), { ok: false, reason: "OpenAI の API キーを入れてください" });
      assert.deepStrictEqual(yield* handleAiCommand({ ...openai, model: "" }), { ok: false, reason: "モデルを選ぶか入れてください" });
      assert.deepStrictEqual(yield* handleAiCommand({ ...openai, apiKey: "sk-test" }), { ok: false, reason: "テストでは AI につながない" });
      assert.deepStrictEqual(yield* handleAiCommand({ ...openai, apiKey: 42 }), { ok: false, reason: "操作の形が正しくありません" });
      assert.deepStrictEqual(
        yield* handleAiCommand({ _tag: "ConfigureAi", use: "decisions", platform: "azure-openai", model: "gpt-6-luna", apiKey: "az", endpoint: "https://attacker.example.com" }),
        { ok: false, reason: "Azure のエンドポイント（https://<リソース名>.openai.azure.com など）を入れてください" },
      );
    }).pipe(Effect.provide(layer)));

  it.effect("書き込みを頼む操作は、書き込みの口に渡す（ない Task なら断る）", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handleInbox({ _tag: "RequestWrite", taskId: "nope", itemId: "a1" }), { ok: false, reason: "Task が見つかりません" });
      assert.deepStrictEqual(yield* handleInbox({ _tag: "ApproveWrite", id: "nope" }), { ok: false, reason: "書き込みが見つかりません" });
    }).pipe(Effect.provide(layer)));

  it.effect("Claude Code に頼む操作は、Agent の口に渡す（ない Task・作業なら断る。空の頼みは形で断る）", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handleInbox({ _tag: "AskAgent", taskId: "nope", request: "なぜ？" }), { ok: false, reason: "Task が見つかりません" });
      assert.deepStrictEqual(yield* handleInbox({ _tag: "AskAgent", taskId: "t1", request: "" }), { ok: false, reason: "操作の形が正しくありません" });
      assert.deepStrictEqual(yield* handleInbox({ _tag: "FixPullRequest", taskId: "t1", factId: "s1", request: "直す" }), { ok: false, reason: "操作の形が正しくありません" });
      assert.deepStrictEqual(yield* handleInbox({ _tag: "RequestAgent", taskId: "nope", itemId: "a1" }), { ok: false, reason: "Task が見つかりません" });
      assert.deepStrictEqual(yield* handleInbox({ _tag: "StopAgent", id: "nope" }), { ok: false, reason: "作業が見つかりません" });
      assert.deepStrictEqual(yield* handleInbox({ _tag: "CancelAgent", id: "nope" }), { ok: false, reason: "作業が見つかりません" });
    }).pipe(Effect.provide(layer)));

  it.effect("見張りが保存したものを読めなくても、同期の残り（Claude Code の自動開始など）は止めない", () =>
    Effect.gen(function* () {
      const agents = yield* AgentService;
      let started = 0;
      const outcomes = yield* syncOnce.pipe(
        Effect.provideService(AiServices, yield* aiActive),
        Effect.provideService(WatchService, WatchService.of({ runOnce: () => Effect.fail(new StoreCorrupted({ taskId: "watch-target", message: "読めない" })) })),
        Effect.provideService(AgentService, AgentService.of({ ...agents, autoStart: () => Effect.sync(() => { started += 1; return []; }) })),
      );
      assert.deepStrictEqual([outcomes, started], [[], 1]);
    }).pipe(Effect.provide(layer)));

  it.effect("見張りで計画が進んだ Task は、やり遂げていた Claude Code の作業で番が来た Action Item を果たしに行く", () =>
    Effect.gen(function* () {
      const agents = yield* AgentService;
      const settled: string[] = [];
      yield* syncOnce.pipe(
        Effect.provideService(AiServices, yield* aiActive),
        Effect.provideService(WatchService, WatchService.of({ runOnce: () => Effect.succeed(["t1"]) })),
        Effect.provideService(AgentService, AgentService.of({ ...agents, settleFinished: (taskId) => Effect.sync(() => void settled.push(taskId)) })),
      );
      assert.deepStrictEqual(settled, ["t1"]);
    }).pipe(Effect.provide(layer)));

  it.effect("AI 設定が使えないあいだは、取り込み・見張り・自動の書き込み・Claude Code を動かさない（直すまでアプリ全体を使えない。ai-settings.spec）", () =>
    Effect.gen(function* () {
      const runner = yield* SyncRunner;
      const writes = yield* WriteService;
      const agents = yield* AgentService;
      const ran: string[] = [];
      const outcomes = yield* syncOnce.pipe(
        Effect.provideService(SyncRunner, SyncRunner.of({ ...runner, runOnce: () => Effect.sync(() => (ran.push("取り込み"), [])), routePending: () => Effect.sync(() => void ran.push("振り分け")) })),
        Effect.provideService(WatchService, WatchService.of({ runOnce: () => Effect.sync(() => (ran.push("見張り"), [])) })),
        Effect.provideService(WriteService, WriteService.of({ ...writes, autoRun: () => Effect.sync(() => (ran.push("書き込み"), [])) })),
        Effect.provideService(AgentService, AgentService.of({ ...agents, autoStart: () => Effect.sync(() => (ran.push("Claude Code"), [])) })),
      );
      assert.deepStrictEqual([outcomes, ran], [[], []]);
    }).pipe(Effect.provide(layer)));

  it.effect("取り込みの回は、振り分けを待たない（振り分けは routeOnce が別に回す）", () =>
    Effect.gen(function* () {
      const runner = yield* SyncRunner;
      let routed = 0;
      yield* syncOnce.pipe(
        Effect.provideService(AiServices, yield* aiActive),
        Effect.provideService(SyncRunner, SyncRunner.of({ ...runner, runOnce: () => Effect.succeed([]), routePending: () => Effect.sync(() => void (routed += 1)) })),
      );
      assert.strictEqual(routed, 0);
    }).pipe(Effect.provide(layer)));

  it.effect("振り分けるたびに画面に知らせ、変わった Task の Claude Code の作業と承認待ちの書き込みを片付けに行く", () =>
    Effect.gen(function* () {
      const runner = yield* SyncRunner;
      const agents = yield* AgentService;
      const writes = yield* WriteService;
      const seen: string[] = [];
      let announced = 0;
      yield* routeOnce(Effect.sync(() => void (announced += 1))).pipe(
        Effect.provideService(AiServices, yield* aiActive),
        Effect.provideService(SyncRunner, SyncRunner.of({ ...runner, routePending: (onRouted) => Effect.andThen(onRouted(["t1"]), onRouted([])) })),
        Effect.provideService(AgentService, AgentService.of({ ...agents, settleFinished: (taskId) => Effect.sync(() => void seen.push(`settle:${taskId}`)) })),
        Effect.provideService(WriteService, WriteService.of({ ...writes, withdrawSkipped: (taskId) => Effect.sync(() => void seen.push(`withdraw:${taskId}`)) })),
      );
      assert.deepStrictEqual([seen, announced], [["settle:t1", "withdraw:t1"], 2]);
    }).pipe(Effect.provide(layer)));

  it.effect("AI 設定が使えないあいだは、振り分けない", () =>
    Effect.gen(function* () {
      const runner = yield* SyncRunner;
      let routed = 0;
      yield* routeOnce(Effect.void).pipe(Effect.provideService(SyncRunner, SyncRunner.of({ ...runner, routePending: () => Effect.sync(() => void (routed += 1)) })));
      assert.strictEqual(routed, 0);
    }).pipe(Effect.provide(layer)));

  it.effect("自動でやってよい範囲を決め直したら、待ち行列の Claude Code の作業も決め直しに行く（autonomy-policy.spec）", () =>
    Effect.gen(function* () {
      const agents = yield* AgentService;
      let redecided = 0;
      const reply = yield* handleInbox({ _tag: "SetOperationLimit", account: null, operation: "claude-code.fix", limit: "調べる" }).pipe(
        Effect.provideService(AgentService, AgentService.of({ ...agents, redecideQueued: () => Effect.sync(() => void (redecided += 1)) })),
      );
      assert.deepStrictEqual([reply.ok, redecided], [true, 1]);
    }).pipe(Effect.provide(layer)));

  it.effect("取り込み・見張りで変わった Task も、やらなくなった・終わった書き込みの Action Item の承認待ちの書き込みを取りやめに行く", () =>
    Effect.gen(function* () {
      const writes = yield* WriteService;
      const withdrawn: string[] = [];
      yield* syncOnce.pipe(
        Effect.provideService(AiServices, yield* aiActive),
        Effect.provideService(WatchService, WatchService.of({ runOnce: () => Effect.succeed(["t1"]) })),
        Effect.provideService(WriteService, WriteService.of({ ...writes, withdrawSkipped: (taskId) => Effect.sync(() => void withdrawn.push(taskId)) })),
      );
      assert.deepStrictEqual(withdrawn, ["t1"]);
    }).pipe(Effect.provide(layer)));

  it.effect("アカウントを外したら、そのアカウントへの書き込みを取りやめ・失敗にしに行く（account.spec の remove）", () =>
    Effect.gen(function* () {
      const writes = yield* WriteService;
      const accounts = yield* AccountService;
      const forgotten: string[] = [];
      const reply = yield* handleInbox({ _tag: "RemoveAccount", id: "github-me" }).pipe(
        Effect.provideService(AccountService, AccountService.of({ ...accounts, remove: () => Effect.succeed({ ok: true, value: { id: "github-me", label: "me", origin: "github://me@github.com", who: "me@github.com", scopeText: "自分が関わる PR・issue すべて", repositories: null, canvas: null, status: "外した", problem: null, secret: "まだ" } } as const) })),
        Effect.provideService(WriteService, WriteService.of({ ...writes, forgetAccount: (origin) => Effect.sync(() => void forgotten.push(origin)) })),
      );
      assert.deepStrictEqual([reply.ok, forgotten], [true, ["github://me@github.com"]]);
    }).pipe(Effect.provide(layer)));

  it.effect("書き込みを承認して計画が進んだ Task は、やり遂げていた Claude Code の作業で番が来た Action Item を果たしに行く", () =>
    Effect.gen(function* () {
      const agents = yield* AgentService;
      const writes = yield* WriteService;
      const settled: string[] = [];
      const reply = yield* handleInbox({ _tag: "ApproveWrite", id: "w1" }).pipe(
        Effect.provideService(
          WriteService,
          WriteService.of({ ...writes, approve: () => Effect.succeed({ ok: true, value: { id: "w1", taskId: "t1", taskTitle: "x", summary: "merge する", detail: null, stage: "書き込んだ", failure: null, nextStep: null, sharedWith: [] } } as const) }),
        ),
        Effect.provideService(AgentService, AgentService.of({ ...agents, settleFinished: (taskId) => Effect.sync(() => void settled.push(taskId)) })),
      );
      assert.deepStrictEqual([reply.ok, settled], [true, ["t1"]]);
    }).pipe(Effect.provide(layer)));

  it.effect("Task への操作が通ったら、やらなくなった書き込みの Action Item の承認待ちの書き込みを取りやめに行く（選び直しで、やめた方針の書き込みを承認できないように）", () =>
    Effect.gen(function* () {
      const writes = yield* WriteService;
      const created = yield* handleCommand({ _tag: "CreateTask", title: "PR を merge する", brief: null });
      const id = created.ok ? (created.value as { id: string }).id : "";
      const withdrawn: string[] = [];
      const reply = yield* handleCommand({ _tag: "CompleteTask", id }).pipe(
        Effect.provideService(WriteService, WriteService.of({ ...writes, withdrawSkipped: (taskId) => Effect.sync(() => void withdrawn.push(taskId)) })),
      );
      assert.deepStrictEqual([reply.ok, withdrawn], [true, [id]]);
    }).pipe(Effect.provide(layer)));

  it.effect("定期の Task の操作は、形を確かめて決まりの口に渡し、決まりの一覧・予告と一緒に返す", () =>
    Effect.gen(function* () {
      const schedule = { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: null };
      assert.deepStrictEqual(yield* handleRecurring(null), { ok: true, value: { rules: [], previews: [], pending: null } });
      assert.deepStrictEqual(yield* handleRecurring({ _tag: "DefineRecurring", input: { title: "x", note: "", steps: [], schedule: { ...schedule, rule: { type: "毎時" } } }, latest: "作る" }), { ok: false, reason: "操作の形が正しくありません" });
      const pending = yield* handleRecurring({ _tag: "PendingRecurring", id: null, schedule });
      assert.deepStrictEqual(pending.ok ? pending.value.pending : pending, { occurrence: "2026-11-01", label: "11 月分" });
      const defined = yield* handleRecurring({ _tag: "DefineRecurring", input: { title: "請求書を送る", note: "", steps: ["送る"], schedule }, latest: "作る" });
      assert.deepStrictEqual(defined.ok ? defined.value.rules.map((rule) => rule.title) : defined, ["請求書を送る"]);
      assert.deepStrictEqual(yield* (yield* TaskService).board().pipe(Effect.map((board) => (board.ok ? board.value.map((card) => card.title) : board))), ["請求書を送る（11 月分）"]);
      assert.deepStrictEqual(yield* handleRecurring({ _tag: "PauseRecurring", id: "nope" }), { ok: false, reason: "定期の Task が見つかりません" });
    }).pipe(Effect.provide(layer)));
});

describe("IPC（アカウントをつなぐ・範囲を変える・外す前の確かめ）", () => {
  it.effect("つなぐ操作も、形を確かめてから AccountService に渡す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handleAccount({ _tag: "ConnectGitHub", token: 42 }), { ok: false, reason: "操作の形が正しくありません" });
      assert.deepStrictEqual(yield* handleAccount({ _tag: "ConnectGitHub", token: " " }), { ok: false, reason: "トークンを入れてください" });
      assert.deepStrictEqual(yield* handleAccount({ _tag: "ConnectSlack", workspace: "" }), { ok: false, reason: "Slack のログインが終わりませんでした。ログイン画面をもう一度開いてください" });
      assert.deepStrictEqual(yield* handleAccount({ _tag: "RemovalPreview", id: "nope" }), { ok: false, reason: "アカウントが見つかりません" });
      assert.deepStrictEqual(yield* handleAccount({ _tag: "PendingRepositories", pendingId: "pending-9" }), { ok: false, reason: "つないだときの情報が見つかりません。もう一度つないでください" });
      assert.deepStrictEqual(yield* handleAccount({ _tag: "ScopePreview", id: "nope", repositories: ["acme/*"] }), { ok: false, reason: "アカウントが見つかりません" });
    }).pipe(Effect.provide(layer)));

  it.effect("つないだ相手を足す・やめる・範囲を変える操作は、受信箱の操作として受け取る", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handleInbox({ _tag: "FinishAddAccount", pendingId: "pending-9", label: "", repositories: null }), { ok: false, reason: "つないだときの情報が見つかりません。もう一度つないでください" });
      assert.isTrue((yield* handleInbox({ _tag: "CancelAddAccount", pendingId: "pending-9" })).ok);
      assert.deepStrictEqual(yield* handleInbox({ _tag: "ChangeAccountScope", id: "nope", repositories: null }), { ok: false, reason: "アカウントが見つかりません" });
      assert.deepStrictEqual(yield* handleInbox({ _tag: "ReconnectSlackWithLogin", id: "nope" }), { ok: false, reason: "アカウントが見つかりません" });
    }).pipe(Effect.provide(layer)));

  it.effect("名前（英小文字）を添えて足す古い操作は、もう受け取らない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handleInbox({ _tag: "AddGitHubAccount", key: "work", label: "x", token: "ghp" }), { ok: false, reason: "操作の形が正しくありません" });
    }).pipe(Effect.provide(layer)));
});

const captured = (url: string | null) =>
  Effect.gen(function* () {
    const item = yield* capture({ id: "s1", uri: "github://me@github.com/acme/app/pull/42", url, stream: "通知", snapshot: { title: "Fix login", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: "pr42" });
  });

describe("画面のリンクを既定のブラウザで開くか（renderer が開けるものを、アプリが持っているリンクに絞る）", () => {
  it.effect("取り込んだ事実の開く先は開く", () =>
    Effect.gen(function* () {
      yield* captured("https://github.com/acme/app/pull/42");
      assert.isTrue(yield* opensExternally("https://github.com/acme/app/pull/42"));
    }).pipe(Effect.provide(layer)));

  it.effect("取り込んでいない URL は開かない", () =>
    Effect.gen(function* () {
      yield* captured("https://github.com/acme/app/pull/42");
      assert.isFalse(yield* opensExternally("https://github.com/acme/app/pull/43"));
    }).pipe(Effect.provide(layer)));

  it.effect("取り込んだ事実の開く先でも、https でなければ開かない", () =>
    Effect.gen(function* () {
      yield* captured("javascript:alert(1)");
      assert.isFalse(yield* opensExternally("javascript:alert(1)"));
    }).pipe(Effect.provide(layer)));

  it.effect("つないでいるアカウントのサイト（GitHub・Slack のワークスペース）の https のリンクは、取り込んでいなくても開く（提案の作業の中身のリンクを開けるように）", () =>
    Effect.gen(function* () {
      for (const [id, origin] of [["github-work", "github://me@github.com"], ["slack-acme", "slack://acme.slack.com"]] as const) {
        yield* accounts.save(yield* connectAccount(yield* addAccount({ id, origin, label: id, scope: null }, { kind: "user" }, "同じ origin のアカウントはない"), { kind: "user" }, "預かっている", "通った"));
      }
      assert.deepStrictEqual(
        yield* Effect.forEach(["https://github.com/acme/admin/pull/7", "https://acme.slack.com/archives/C1/p1", "https://other.slack.com/archives/C1/p1", "https://evil.example.com/acme/admin/pull/7", "http://github.com/acme/admin/pull/7"], opensExternally),
        [true, true, false, false, false],
      );
    }).pipe(Effect.provide(layer)));

  it.effect("どのアカウントもつないでいなければ、取り込んでいないサイトのリンクは開かない", () =>
    Effect.gen(function* () {
      assert.isFalse(yield* opensExternally("https://github.com/acme/admin/pull/7"));
    }).pipe(Effect.provide(layer)));

  it.effect("アプリが用意したリンク（GitHub でトークンを作るページ）は開く", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* opensExternally("https://github.com/settings/personal-access-tokens/new"));
    }).pipe(Effect.provide(layer)));
});
