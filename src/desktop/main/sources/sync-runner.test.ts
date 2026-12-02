import { assert, describe, it } from "@effect/vitest";
import { DateTime, Deferred, Duration, Effect, Fiber, Layer, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";
import * as AccountSpec from "../../../../specs/account.spec.ts";
import * as RoutingSpec from "../../../../specs/routing.spec.ts";
import { route, startRouting } from "../../../domain/routing/routing.js";
import { complete, create } from "../../../domain/task/task.js";
import { arrivalImpactQuestion, blocksOthersQuestion, factBelongsToTaskQuestion, factRequestsWorkQuestion, priorityLevelQuestion, workNeedsNewActionQuestion } from "../../../llm/decision/questions/index.js";
import { decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { extractWorkWriting, proposalReasonWriting, rewriteTaskWriting, taskDraftWriting } from "../../../llm/generation/writings/index.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { answered, unanswered } from "../../../llm/shared/answer.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { specOf } from "@yutaura/live-spec/testing";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Delivery } from "../ingest/delivery.js";
import { Ingestor, type ObservedChange } from "../ingest/ingestor.js";
import { proposals, Router, routings } from "../ingest/router.js";
import { Receiver } from "../ingest/receiver.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { Planner } from "../plan/planner.js";
import { SlackLogin } from "./slack-login.js";
import { AccountService, accounts } from "./account-service.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { SourceFetchError, SourceGateway } from "./gateway.js";
import { backoffAfter, SyncRunner, syncs } from "./sync-runner.js";
import { keepNewestSyncRuns, syncRuns } from "./sync-status.js";
import { backlogPoints } from "./routing-backlog.js";
import * as SyncSpec from "../../../../specs/sync.spec.ts";

const pr: ObservedChange = {
  kind: "upserted",
  item: {
    externalId: "pr42",
    uri: "github://me@github.com/acme/app/pull/42",
    url: null,
    stream: "通知",
    snapshot: { title: "Fix login", author: "alice", fact: { trusted: [{ key: "状態", value: "開いている" }, { key: "あなたへのレビュー依頼", value: "あり" }], body: "" }, sourceUpdatedAt: null },
  },
};

type AiScripts = { decisions: Parameters<typeof decisionsTest>[0]; generation: Parameters<typeof generationTest>[0] };
type Viewer = Effect.Effect<Option.Option<{ login: string; teams: string[] }>, SourceFetchError>;

type FetchContext = { stream: string; others: ReadonlyMap<string, unknown> };

function layerWith(
  fetch: (cursor: unknown, context: FetchContext) => Effect.Effect<{ changes: ReadonlyArray<ObservedChange>; nextCursor: unknown }, SourceFetchError>,
  viewer: Option.Option<{ login: string; teams: string[] }> | Viewer = Option.some({ login: "me", teams: [] }),
  scripts?: AiScripts,
  gmailEmail: Option.Option<string> | (() => Option.Option<string>) = Option.some("me@example.com"),
  slackUser: Option.Option<{ userId: string; team: string }> | (() => Option.Option<{ userId: string; team: string }>) = Option.some({ userId: "U0", team: "acme" }),
  wrapDelivery: (real: Delivery["Service"]) => Delivery["Service"] = (real) => real,
) {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const gateway = Layer.succeed(SourceGateway, SourceGateway.of({ githubViewer: () => (Effect.isEffect(viewer) ? viewer : Effect.succeed(viewer)), githubRepositories: () => Effect.succeed(Option.none()), gmailSignIn: () => Effect.succeed(false), gmailEmail: () => Effect.sync(() => (typeof gmailEmail === "function" ? gmailEmail() : gmailEmail)), slackUser: () => Effect.sync(() => (typeof slackUser === "function" ? slackUser() : slackUser)), fetch: (_account, cursor, context) => fetch(cursor, context) }));
  const ai = scripts === undefined ? AiServices.fromContext : AiServices.fromContext.pipe(Layer.provide(Layer.merge(decisionsTest({ [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }), ...scripts.decisions }).layer, generationTest(scripts.generation).layer)));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provideMerge(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  const core = Layer.mergeAll(prioritizer, sequentialIds("x"), gateway, SecretVault.memory()).pipe(Layer.provideMerge(stores));
  const deps = Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)));
  const router = Router.layer.pipe(Layer.provideMerge(deps));
  const ingestor = Ingestor.layer.pipe(Layer.provide(deps));
  const receiver = Receiver.layer.pipe(Layer.provide(deps));
  const delivery = Layer.effect(Delivery, Effect.gen(function* () { return wrapDelivery(yield* Delivery); })).pipe(Layer.provide(Delivery.layer.pipe(Layer.provide(Layer.mergeAll(deps, router, receiver)))));
  return Layer.mergeAll(SyncRunner.layer.pipe(Layer.provide(Layer.mergeAll(deps, ingestor, delivery))), AccountService.layer.pipe(Layer.provide(Layer.mergeAll(deps, SlackLogin.unavailable)))).pipe(Layer.provideMerge(router));
}

const slackSession = { token: Redacted.make("xoxc-test"), cookie: Redacted.make("xoxd-test") };

const start = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
  return yield* (yield* AccountService).addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_test") });
});

const loggedInAs = { email: "a@example.com", login: "a" };

describe("SyncRunner.status（振り分け待ちの推移。sync.spec・routing-backlog.value）", () => {
  it.effect("振り分け待ちの数を記録し、窓ごとの推移の右端を今の数にして返す", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      const status = yield* runner.status();
      assert.isAbove(status.routingPending, 0);
      assert.deepStrictEqual(
        (["6 時間", "1 時間", "15 分", "5 分"] as const).map((window) => status.routingTrend[window].at(-1)),
        [status.routingPending, status.routingPending, status.routingPending, status.routingPending],
      );
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr], nextCursor: null })))));

  it.effect("画面を開いていなくても、振り分けの回ごとに数を記録する", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      yield* runner.recordBacklog();
      assert.strictEqual((yield* backlogPoints).length, 1);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr], nextCursor: null })))));
});

describe("SyncRunner.runOnce（アカウントごとに別々に取り込む。sync.spec）", () => {
  const seen = { github: 0, slack: 0 };
  const world = layerWith((_cursor, context) =>
    context.stream === "通知"
      ? Effect.sync(() => {
          seen.github++;
          return { changes: [pr], nextCursor: { n: seen.github } };
        })
      : Effect.gen(function* () {
          seen.slack++;
          yield* Effect.sleep("10 minutes");
          return { changes: [], nextCursor: null };
        }),
  );
  const tick = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild((yield* SyncRunner).runOnce());
    for (let i = 0; i < 60; i++) yield* TestClock.adjust("1 second");
    return yield* Fiber.join(fiber);
  });

  it.effect("Slack の取り込みに時間がかかっても、GitHub は待たずに取り込み、次の回も自分の間隔で取り込む", () =>
    Effect.gen(function* () {
      seen.github = 0;
      seen.slack = 0;
      yield* start;
      yield* (yield* AccountService).addSlack(slackAccount);
      const first = yield* tick;
      assert.isTrue(Option.isSome(yield* (yield* SourceItemStore).findByExternal("github-work", "pr42")));
      assert.isTrue(first.length >= 1);
      yield* tick;
      assert.deepStrictEqual([seen.github, seen.slack], [2, 1]);
    }).pipe(Effect.provide(world)));
});

describe("アカウントを足してつなぐ", () => {
  it.effect("Slack のアカウントは、入れたセッションで持ち主を確かめ、ワークスペースで origin を決める", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const reply = yield* (yield* AccountService).addSlack({ key: "acme", label: "会社の Slack", workspace: "acme.slack.com", userAgent: "Mozilla/5.0", ...slackSession });
      assert.deepStrictEqual(reply.ok ? { id: reply.value.id, origin: reply.value.origin, status: reply.value.status, secret: reply.value.secret } : reply, {
        id: "slack-acme",
        origin: "slack://acme.slack.com",
        status: "つないでいる",
        secret: "預かっている",
      });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("Slack のセッションが通らなければ、何を確かめて入れ直せばよいかを返す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* AccountService).addSlack({ key: "acme", label: "x", workspace: "acme.slack.com", userAgent: "Mozilla/5.0", ...slackSession }), {
        ok: false,
        reason: "Slack のセッションが通りません。トークンと Cookie、ワークスペースのドメイン、User-Agent を確かめて、入れ直してください（入れたセッションは預かっていません）",
      });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, undefined, Option.none()))));

  it.effect("Slack のワークスペースのドメインでなければ断る", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* AccountService).addSlack({ key: "acme", label: "x", workspace: "evil.example.com", userAgent: "Mozilla/5.0", ...slackSession }), { ok: false, reason: "ワークスペースのドメインは <名前>.slack.com の形で書いてください" });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("ほかのアカウントが使っている名前では、ログイン先が違っても足さず、前のアカウントを上書きしない", () =>
    Effect.gen(function* () {
      loggedInAs.email = "a@example.com";
      const service = yield* AccountService;
      yield* service.addGmail({ key: "private", label: "a の Gmail" });
      loggedInAs.email = "b@example.com";
      const reply = yield* service.addGmail({ key: "private", label: "b の Gmail" });
      const kept = Option.map(yield* accounts.find("gmail-private"), (a) => a.origin);
      assert.deepStrictEqual([reply, kept], [{ ok: false, reason: "その名前は、ほかのアカウントが使っています" }, Option.some("gmail://a@example.com")]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, () => Option.some(loggedInAs.email)))));

  it.effect("Gmail のアカウントは、gws で確かめたメールアドレスで origin を決める（トークンは gws が持つ）", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const reply = yield* (yield* AccountService).addGmail({ key: "private", label: "私用の Gmail" });
      assert.deepStrictEqual(reply.ok ? { id: reply.value.id, origin: reply.value.origin, status: reply.value.status } : reply, { id: "gmail-private", origin: "gmail://me@example.com", status: "つないでいる" });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("gws で Gmail を読めなければ、何を確かめればよいかを返す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* AccountService).addGmail({ key: "private", label: "x" }), { ok: false, reason: "Gmail を読めません。gws が入っていて、gws auth login でログインしているか確かめてください" });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, Option.none()))));
});

describe(specOf(AccountSpec.connect) + "（アカウントを足してつなぐ）", () => {
  it.effect("GitHub でも、ほかのアカウントが使っている名前では足さず、前のアカウントを上書きしない", () =>
    Effect.gen(function* () {
      loggedInAs.login = "a";
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "a の GitHub", token: Redacted.make("ghp_test") });
      loggedInAs.login = "b";
      const reply = yield* service.addGitHub({ key: "work", label: "b の GitHub", token: Redacted.make("ghp_test") });
      const kept = Option.map(yield* accounts.find("github-work"), (a) => a.origin);
      assert.deepStrictEqual([reply, kept], [{ ok: false, reason: "その名前は、ほかのアカウントが使っています" }, Option.some("github://a@github.com")]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), Effect.sync(() => Option.some({ login: loggedInAs.login, teams: [] }))))));

  it.effect("トークンの持ち主で origin を決め、つないでいるにする", () =>
    Effect.gen(function* () {
      const reply = yield* start;
      assert.deepStrictEqual(reply.ok ? { id: reply.value.id, origin: reply.value.origin, status: reply.value.status, secret: reply.value.secret } : reply, {
        id: "github-work",
        origin: "github://me@github.com",
        status: "つないでいる",
        secret: "預かっている",
      });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("トークンが通らなければ、確かめて入れ直すよう返す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* start, { ok: false, reason: "トークンが通りません。GitHub でトークンを確かめて、入れ直してください（入れたトークンは預かっていません）" });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), Option.none()))));

  it.effect("GitHub に届かなかったときは、トークンを疑わせずに、届かなかったことを返す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* start, { ok: false, reason: "GitHub に届きませんでした（ネットワーク）。少しあとでもう一度足してください" });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), Effect.fail(new SourceFetchError({ reason: "ネットワーク" }))))));

  it.effect("同じ GitHub のアカウントは、二度足せない", () =>
    Effect.gen(function* () {
      yield* start;
      assert.deepStrictEqual(yield* (yield* AccountService).addGitHub({ key: "work2", label: "x", token: Redacted.make("ghp_test") }), { ok: false, reason: "同じ GitHub のアカウントを、もう足しています" });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));
});

describe(specOf(AccountSpec.restore), () => {
  it.effect("外したアカウントと同じ GitHub を足し直すと、前の ID のまま戻す", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* AccountService).remove("github-work");
      const again = yield* (yield* AccountService).addGitHub({ key: "other", label: "戻した", token: Redacted.make("ghp_test") });
      assert.deepStrictEqual(again.ok ? [again.value.id, again.value.status] : again, ["github-work", "つないでいる"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));
});

const slackAccount = { key: "acme", label: "会社の Slack", workspace: "acme.slack.com", userAgent: "Mozilla/5.0", ...slackSession };

describe(specOf(AccountSpec.connect, "認証が通ったときだけ") + "（Slack のセッション。ADR-0010）", () => {
  it.effect("User-Agent が空なら断り、セッションを Slack に送らない（違う User-Agent は全端末のログアウトを招くので fail closed）", () => {
    let sent = 0;
    return Effect.gen(function* () {
      const reply = yield* (yield* AccountService).addSlack({ ...slackAccount, userAgent: "  " });
      assert.deepStrictEqual([reply.ok, sent, Option.isNone(yield* accounts.find("slack-acme"))], [false, 0, true]);
    }).pipe(
      Effect.provide(
        layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, undefined, () => {
          sent++;
          return Option.some({ userId: "U0", team: "acme" });
        }),
      ),
    );
  });

  it.effect("Slack でも、ほかのアカウントが使っている名前では足さず、前のアカウントを上書きしない", () =>
    Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addSlack(slackAccount);
      const reply = yield* service.addSlack({ ...slackAccount, workspace: "other.slack.com" });
      const kept = Option.map(yield* accounts.find("slack-acme"), (a) => a.origin);
      assert.deepStrictEqual([reply, kept], [{ ok: false, reason: "その名前は、ほかのアカウントが使っています" }, Option.some("slack://acme.slack.com")]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));
});

describe(specOf(AccountSpec.reject) + "（Slack のセッション）", () => {
  it.effect("Slack のセッションが通らなくなったら、セッションが切れたとしてつなぎ直しが要るにする（預かっているかは見せるが、値は見せない）", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const service = yield* AccountService;
      yield* service.addSlack(slackAccount);
      yield* (yield* SyncRunner).runOnce();
      const view = (yield* service.list()).find((account) => account.id === "slack-acme");
      assert.deepStrictEqual(view === undefined ? null : { status: view.status, problem: view.problem, secret: view.secret }, {
        status: "つなぎ直しが要る",
        problem: "セッションが切れた",
        secret: "預かっている",
      });
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "トークンが通らない" }))))));
});

describe("SyncRunner（時刻が来たアカウントを取り込み、届いた事実を振り分ける）", () => {
  it.effect("取り込んだ事実は振り分けに回し、カーソルを進めて、次は 1 分後にする", () =>
    Effect.gen(function* () {
      yield* start;
      const [outcome] = yield* (yield* SyncRunner).runOnce();
      assert.strictEqual(outcome?.result, "取り込めた");
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual({ cursor: record.cursor, nextRunAt: record.nextRunAt }, { cursor: { since: "x" }, nextRunAt: "2026-11-28T00:01:00.000Z" });
      assert.isTrue(Option.isSome(yield* routings.find("x1")));
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr], nextCursor: { since: "x" } })))));

  it.effect("次の時刻が来るまでは、取りに行かない", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      const [again] = yield* (yield* SyncRunner).runOnce();
      assert.strictEqual(again?.result, "まだ");
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("取り込めなければ、カーソルを進めず、間隔を倍ずつ延ばす", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual({ failures: record.failures, lastError: record.lastError, cursor: record.cursor, nextRunAt: record.nextRunAt }, {
        failures: 1,
        lastError: "ネットワーク",
        cursor: null,
        nextRunAt: "2026-11-28T00:02:00.000Z",
      });
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "ネットワーク" }))))));

  it.effect(specOf(SyncSpec.fail) + "：回数の上限なら、Source が言った時刻まで待つ（倍ずつ延ばした間隔では決めない）", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual({ lastError: record.lastError, nextRunAt: record.nextRunAt }, { lastError: "回数の上限", nextRunAt: "2026-11-28T00:15:00.000Z" });
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "回数の上限", retryAt: "2026-11-28T00:15:00.000Z" }))))));

  it.effect("3 回続けて取り込めなかったら、アカウントの画面に理由と回数を出す（2 回までは出さない。判断表「取り込めないことを知らせるか」）", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      const service = yield* AccountService;
      const failureAfter = Effect.gen(function* () {
        yield* runner.runOnce();
        yield* TestClock.adjust("30 minutes");
        return (yield* service.list())[0]?.syncs?.[0]?.failure ?? null;
      });
      const seen = [yield* failureAfter, yield* failureAfter, yield* failureAfter];
      assert.deepStrictEqual(seen, [null, null, { reason: "ネットワーク", failures: 3, code: null, recovers: "待てば直る" }]);
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "ネットワーク" }))))));

  it.effect(specOf(SyncSpec.fail) + "：Source のエラーが続いたら、Source が言ったコードと、待っても直らないかもしれないことを出す", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      for (let i = 0; i < 3; i++) {
        yield* runner.runOnce();
        yield* TestClock.adjust("30 minutes");
      }
      const failure = (yield* (yield* AccountService).list())[0]?.syncs?.[0]?.failure;
      assert.deepStrictEqual(failure, { reason: "Source のエラー", failures: 3, code: "missing_argument", recovers: "直らないかもしれない" });
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "Source のエラー", code: "missing_argument" }))))));

  it("延ばす間隔は 30 分で頭打ちにする", () => {
    assert.deepStrictEqual([1, 2, 3, 10].map((n) => Duration.toMinutes(backoffAfter(n))), [2, 4, 8, 30]);
  });

  it.effect("トークンが通らなければ、アカウントをつなぎ直しが要るにする（次からは取り込まない）", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      const account = Option.getOrThrow(yield* accounts.find("github-work"));
      assert.deepStrictEqual({ status: account.status, problem: account.problem }, { status: "つなぎ直しが要る", problem: "トークンが切れた" });
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "トークンが通らない" }))))));
});

describe(`SyncRunner（sync.spec の段階で取り込みを進める）`, () => {
  const many = (n: number): ObservedChange[] =>
    Array.from({ length: n }, (_, i) => ({ kind: "upserted", item: { ...pr.item, externalId: `pr${i}`, uri: `github://me@github.com/acme/app/pull/${i}` } }) as ObservedChange);
  const gone = (n: number): ObservedChange[] => Array.from({ length: n }, (_, i) => ({ kind: "removed", externalId: `pr${i}` }));
  const world = { changes: [] as ObservedChange[], fetched: 0, cursors: [] as unknown[], rejecting: false, failWith: null as SourceFetchError | null };
  const scripted = (wrapDelivery?: (real: Delivery["Service"]) => Delivery["Service"]) =>
    layerWith(
      (cursor) =>
        world.rejecting || world.failWith !== null
          ? Effect.fail(world.failWith ?? new SourceFetchError({ reason: "トークンが通らない" }))
          : Effect.sync(() => {
              world.fetched += 1;
              world.cursors.push(cursor);
              return { changes: world.changes, nextCursor: { n: world.fetched } };
            }),
      undefined,
      undefined,
      undefined,
      undefined,
      wrapDelivery,
    );
  const reset = (changes: ObservedChange[]) => {
    world.changes = changes;
    world.fetched = 0;
    world.cursors = [];
    world.rejecting = false;
    world.failWith = null;
  };
  const presentCount = Effect.gen(function* () {
    const store = yield* SourceItemStore;
    let n = 0;
    for (let i = 0; i < 10; i++) if (Option.getOrUndefined(yield* store.findByExternal("github-work", `pr${i}`))?.presence === "あり") n++;
    return n;
  });
  const holdMassRemoval = Effect.gen(function* () {
    reset(many(10));
    yield* start;
    const runner = yield* SyncRunner;
    yield* runner.runOnce();
    world.changes = gone(10);
    yield* TestClock.adjust("1 minute");
    yield* runner.runOnce();
    return runner;
  });

  it.effect(specOf(SyncSpec.succeed) + "：一度に大量に消えたら、反映もカーソルも止めてユーザーに確かめる", () =>
    Effect.gen(function* () {
      yield* holdMassRemoval;
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual([record.status, record.cursor, yield* presentCount], ["ユーザー待ち", { n: 1 }, 10]);
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.confirmRemoval) + "：ユーザーが確かめたら、消えたことを反映してカーソルを進める", () =>
    Effect.gen(function* () {
      const runner = yield* holdMassRemoval;
      assert.deepStrictEqual(yield* runner.confirmRemoval("github-work"), { ok: true, value: null });
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual([record.status, record.cursor, yield* presentCount], ["待っている", { n: 2 }, 0]);
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.rejectRemoval) + "：間違いだとしたら、反映せずに取り込みを止める", () =>
    Effect.gen(function* () {
      const runner = yield* holdMassRemoval;
      yield* runner.rejectRemoval("github-work");
      yield* TestClock.adjust("10 minutes");
      const fetchedBefore = world.fetched;
      yield* runner.runOnce();
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual([record.status, yield* presentCount, world.fetched - fetchedBefore], ["止めている", 10, 0]);
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.resetCursor) + "：カーソルが使えなければ捨て、捨てたあとの初めの取り込みで届かなかった事実は消えたにする", () =>
    Effect.gen(function* () {
      reset(many(3));
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      world.failWith = new SourceFetchError({ reason: "カーソルが使えない" });
      yield* TestClock.adjust("1 minute");
      yield* runner.runOnce();
      const dropped = Option.getOrThrow(yield* syncs.find("github-work"));
      world.failWith = null;
      world.changes = many(1);
      yield* runner.runOnce();
      const store = yield* SourceItemStore;
      const presence = [];
      for (const id of ["pr0", "pr1", "pr2"]) presence.push(Option.getOrUndefined(yield* store.findByExternal("github-work", id))?.presence);
      assert.deepStrictEqual([dropped.status, dropped.cursor, world.cursors.at(-1), presence], ["待っている", null, null, ["あり", "消えた", "消えた"]]);
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.interrupt) + "：起動したときに取り込んでいるのまま残っていたら、すぐやり直す", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      yield* syncs.save({ ...record, status: "取り込んでいる" });
      yield* runner.recover();
      const back = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.strictEqual(back.status, "待っている");
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.end) + "：外したアカウントは取り込まない（カーソルは残す）", () =>
    Effect.gen(function* () {
      reset([]);
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      yield* (yield* AccountService).remove("github-work");
      yield* TestClock.adjust("10 minutes");
      yield* runner.runOnce();
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual([record.status, record.cursor], ["外した", { n: 1 }]);
    }).pipe(Effect.provide(scripted())));
  const reconnect = Effect.gen(function* () {
    const service = yield* AccountService;
    yield* service.remove("github-work");
    return yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_test") });
  });

  it.effect(specOf(SyncSpec.resume) + "：トークンが通らずに止まったアカウントを外し、tick を挟まずに足し直すと、次の回で取り込む", () =>
    Effect.gen(function* () {
      reset([]);
      world.rejecting = true;
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      world.rejecting = false;
      yield* reconnect;
      yield* runner.runOnce();
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual([record.status, world.fetched], ["待っている", 1]);
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.rejectRemoval) + "：間違いだとして止めた取り込みは、外して足し直したら、続きのカーソルから再開する", () =>
    Effect.gen(function* () {
      const runner = yield* holdMassRemoval;
      yield* runner.rejectRemoval("github-work");
      yield* reconnect;
      yield* runner.runOnce();
      assert.deepStrictEqual(world.cursors, [null, { n: 1 }, { n: 1 }]);
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(AccountSpec.connect, "つないでいない・つなぎ直しが要る・取り込みを間違いとして止めたときだけ") + "：間違いだとして止めた取り込みは、つないでいるままつなぎ直したら、続きのカーソルから再開する", () =>
    Effect.gen(function* () {
      const runner = yield* holdMassRemoval;
      yield* runner.rejectRemoval("github-work");
      const reply = yield* (yield* AccountService).reconnect("github-work");
      assert.isTrue(reply.ok);
      assert.strictEqual(Option.getOrThrow(yield* syncs.find("github-work")).status, "待っている");
      yield* runner.runOnce();
      assert.deepStrictEqual(world.cursors, [null, { n: 1 }, { n: 1 }]);
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.end) + "：アカウントを外したら、次の回を待たずに取り込みを止める", () =>
    Effect.gen(function* () {
      reset([]);
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      yield* (yield* AccountService).remove("github-work");
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.strictEqual(record.status, "外した");
    }).pipe(Effect.provide(scripted())));

  it.effect(specOf(SyncSpec.interrupt) + "：取り込んだ変化を Task に届けられずに抜けたら、次の回に同じカーソルからやり直す", () => {
    let deliveries = 0;
    return Effect.gen(function* () {
      reset([pr]);
      yield* start;
      const runner = yield* SyncRunner;
      const first = yield* runner.runOnce().pipe(Effect.result);
      yield* runner.runOnce();
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual([first._tag, world.cursors, record.status, record.cursor], ["Failure", [null, null], "待っている", { n: 2 }]);
    }).pipe(
      Effect.provide(
        scripted((real) => Delivery.of({ ...real, deliver: (ingested) => (++deliveries === 1 ? Effect.fail(new StoreCorrupted({ taskId: "t1", message: "読めない" })) : real.deliver(ingested)) })),
      ),
    );
  });

  it.effect(specOf(SyncSpec.confirmRemoval) + "：預かった変化が今の形に合わなければ、反映せずに読めないとする", () =>
    Effect.gen(function* () {
      const runner = yield* holdMassRemoval;
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      yield* syncs.save({ ...record, pending: { cursor: { n: 2 }, changes: [{ kind: "upserted", item: { externalId: "pr0" } }] } });
      const confirmed = yield* runner.confirmRemoval("github-work").pipe(Effect.result);
      const after = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.deepStrictEqual([confirmed._tag === "Failure" ? confirmed.failure._tag : confirmed._tag, after.status, yield* presentCount], ["StoreCorrupted", "ユーザー待ち", 10]);
    }).pipe(Effect.provide(scripted())));
});

describe("Slack の取り込みは、種類（To-do・Saved / メンション・DM・返信 / canvas）ごとに記録を分ける（sync.spec: アカウント×種類ごとに 1 つ）", () => {
  const SAVED_SYNC = "slack-acme";
  const INBOX_SYNC = "slack-acme/メンション・DM・返信";
  const CANVAS_SYNC = "slack-acme/canvas";
  const savedFact = (i: number): ObservedChange => ({
    kind: "upserted",
    item: { externalId: `C1:${i}.0`, uri: `slack://acme.slack.com/archives/C1/p${i}0`, url: null, stream: "To-do・Saved", snapshot: { title: `#経理: 請求書 ${i}`, author: null, fact: { trusted: [{ key: "状態", value: "To-do" }], body: "" }, sourceUpdatedAt: null } },
  });
  const w = { saved: [] as ObservedChange[], canvas: [] as ObservedChange[], failSaved: null as SourceFetchError | null, failInbox: null as SourceFetchError | null, seen: [] as Array<{ stream: string; cursor: unknown; savedCursor: unknown }> };
  const slackWorld = () =>
    layerWith((cursor, { stream, others }) =>
      Effect.suspend(() => {
        w.seen.push({ stream, cursor, savedCursor: others.get("To-do・Saved") ?? null });
        const failure = stream === "To-do・Saved" ? w.failSaved : w.failInbox;
        if (failure !== null) return Effect.fail(failure);
        return Effect.succeed({ changes: stream === "To-do・Saved" ? w.saved : stream === "canvas" ? w.canvas : [], nextCursor: { stream, n: w.seen.length } });
      }),
    );
  const addSlack = Effect.gen(function* () {
    w.saved = [savedFact(1)];
    w.canvas = [];
    w.failSaved = null;
    w.failInbox = null;
    w.seen = [];
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    return yield* (yield* AccountService).addSlack(slackAccount);
  });
  const recordOf = (id: string) => Effect.map(syncs.find(id), Option.getOrThrow);

  it.effect("メンション・DM・返信の検索が回数の上限で断られても、To-do・Saved は取り込んでカーソルを進める（メンション・DM・返信だけが、Source が言った時刻まで待つ）", () =>
    Effect.gen(function* () {
      yield* addSlack;
      w.failInbox = new SourceFetchError({ reason: "回数の上限", retryAt: "2026-11-28T00:15:00.000Z" });
      yield* (yield* SyncRunner).runOnce();
      const saved = yield* recordOf(SAVED_SYNC);
      const inbox = yield* recordOf(INBOX_SYNC);
      const fact = Option.getOrUndefined(yield* (yield* SourceItemStore).findByExternal("slack-acme", "C1:1.0"));
      assert.deepStrictEqual(
        [{ status: saved.status, cursor: saved.cursor, lastError: saved.lastError }, { status: inbox.status, cursor: inbox.cursor, lastError: inbox.lastError, nextRunAt: inbox.nextRunAt }, fact?.presence],
        [{ status: "待っている", cursor: { stream: "To-do・Saved", n: 1 }, lastError: null }, { status: "待っている", cursor: null, lastError: "回数の上限", nextRunAt: "2026-11-28T00:15:00.000Z" }, "あり"],
      );
    }).pipe(Effect.provide(slackWorld())));

  it.effect("メンション・DM・返信には、同じ回に取り込んだ To-do・Saved のカーソルを渡す（To-do・Saved と重ねないため）", () =>
    Effect.gen(function* () {
      yield* addSlack;
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual(w.seen, [
        { stream: "To-do・Saved", cursor: null, savedCursor: null },
        { stream: "メンション・DM・返信", cursor: null, savedCursor: { stream: "To-do・Saved", n: 1 } },
        { stream: "canvas", cursor: null, savedCursor: { stream: "To-do・Saved", n: 1 } },
      ]);
    }).pipe(Effect.provide(slackWorld())));

  it.effect(specOf(SyncSpec.rejectRemoval) + "：To-do・Saved を間違いとして止めても、メンション・DM・返信は取り込み続ける", () =>
    Effect.gen(function* () {
      yield* addSlack;
      w.saved = Array.from({ length: 10 }, (_, i) => savedFact(i));
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      w.saved = Array.from({ length: 10 }, (_, i) => ({ kind: "removed", externalId: `C1:${i}.0` }) as ObservedChange);
      yield* TestClock.adjust("1 minute");
      yield* runner.runOnce();
      assert.strictEqual((yield* recordOf(SAVED_SYNC)).status, "ユーザー待ち");
      yield* runner.rejectRemoval(SAVED_SYNC);
      w.seen = [];
      yield* TestClock.adjust("1 minute");
      yield* runner.runOnce();
      assert.deepStrictEqual([(yield* recordOf(SAVED_SYNC)).status, (yield* recordOf(INBOX_SYNC)).status, w.seen.map((seen) => seen.stream)], ["止めている", "待っている", ["メンション・DM・返信", "canvas"]]);
    }).pipe(Effect.provide(slackWorld())));

  it.effect(specOf(AccountSpec.connect, "つないでいない・つなぎ直しが要る・取り込みを間違いとして止めたときだけ") + "：どれかの種類を間違いとして止めていれば、つないでいるままつなぎ直せて、その種類を続きから再開する", () =>
    Effect.gen(function* () {
      yield* addSlack;
      w.saved = Array.from({ length: 10 }, (_, i) => savedFact(i));
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      w.saved = Array.from({ length: 10 }, (_, i) => ({ kind: "removed", externalId: `C1:${i}.0` }) as ObservedChange);
      yield* TestClock.adjust("1 minute");
      yield* runner.runOnce();
      yield* runner.rejectRemoval(SAVED_SYNC);
      const reply = yield* (yield* AccountService).reconnect("slack-acme");
      assert.deepStrictEqual([reply.ok, (yield* recordOf(SAVED_SYNC)).status, (yield* recordOf(SAVED_SYNC)).cursor], [true, "待っている", { stream: "To-do・Saved", n: 1 }]);
    }).pipe(Effect.provide(slackWorld())));

  it.effect(specOf(SyncSpec.end) + "：アカウントを外したら、すべての種類の取り込みを止め、足し直したら、すべての種類を続きから取り込む", () =>
    Effect.gen(function* () {
      yield* addSlack;
      const runner = yield* SyncRunner;
      const service = yield* AccountService;
      yield* runner.runOnce();
      yield* service.remove("slack-acme");
      const ended = [(yield* recordOf(SAVED_SYNC)).status, (yield* recordOf(INBOX_SYNC)).status, (yield* recordOf(CANVAS_SYNC)).status];
      yield* service.addSlack(slackAccount);
      const restarted = [(yield* recordOf(SAVED_SYNC)).status, (yield* recordOf(INBOX_SYNC)).status, (yield* recordOf(CANVAS_SYNC)).status];
      w.seen = [];
      yield* runner.runOnce();
      assert.deepStrictEqual(
        [ended, restarted, w.seen.map((seen) => seen.cursor)],
        [["外した", "外した", "外した"], ["待っている", "待っている", "待っている"], [{ stream: "To-do・Saved", n: 1 }, { stream: "メンション・DM・返信", n: 2 }, { stream: "canvas", n: 3 }]],
      );
    }).pipe(Effect.provide(slackWorld())));

  it.effect(specOf(AccountSpec.reject) + "：セッションが通らなくなったら、同じ回のほかの種類は取りに行かず、つなぎ直したら止めていた種類を再開する", () =>
    Effect.gen(function* () {
      yield* addSlack;
      w.failSaved = new SourceFetchError({ reason: "トークンが通らない" });
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      const fetched = w.seen.map((seen) => seen.stream);
      w.failSaved = null;
      const reply = yield* (yield* AccountService).reconnect("slack-acme");
      assert.deepStrictEqual([fetched, reply.ok, (yield* recordOf(SAVED_SYNC)).status], [["To-do・Saved"], true, "待っている"]);
    }).pipe(Effect.provide(slackWorld())));

  it.effect("種類ごとに分ける前に保存した 1 つの記録は、To-do・Saved の記録としてそのまま読み、続きから取り込む", () =>
    Effect.gen(function* () {
      yield* addSlack;
      const legacy = { saved: { fingerprints: {}, titles: {} }, inbox: null };
      yield* (yield* DocumentStore).put("sync", "slack-acme", JSON.stringify({ id: "slack-acme", status: "待っている", stream: "To-do・Saved", cursor: legacy, nextRunAt: "2026-11-28T00:00:00.000Z", failures: 0, lastError: null }));
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual(w.seen.map((seen) => [seen.stream, seen.cursor]), [["To-do・Saved", legacy], ["メンション・DM・返信", null], ["canvas", null]]);
    }).pipe(Effect.provide(slackWorld())));

  it.effect("アカウントの画面には、種類ごとの取り込みの段階と、知らせる失敗を出す（どの種類が取り込めていないか分かるように）", () =>
    Effect.gen(function* () {
      yield* addSlack;
      w.failInbox = new SourceFetchError({ reason: "ネットワーク" });
      const runner = yield* SyncRunner;
      for (let i = 0; i < 3; i++) {
        yield* runner.runOnce();
        yield* TestClock.adjust("30 minutes");
      }
      const view = (yield* (yield* AccountService).list()).find((account) => account.id === "slack-acme");
      assert.deepStrictEqual(view?.syncs, [
        { id: SAVED_SYNC, stream: "To-do・Saved", status: "待っている" },
        { id: INBOX_SYNC, stream: "メンション・DM・返信", status: "待っている", failure: { reason: "ネットワーク", failures: 3, code: null, recovers: "待てば直る" } },
        { id: CANVAS_SYNC, stream: "canvas", status: "待っている", failure: { reason: "ネットワーク", failures: 3, code: null, recovers: "待てば直る" } },
      ]);
    }).pipe(Effect.provide(slackWorld())));
});

describe(specOf(AccountSpec.changeScope) + "（Slack の canvas を範囲から外す・戻す）", () => {
  const SAVED_SYNC = "slack-acme";
  const CANVAS_SYNC = "slack-acme/canvas";
  const canvasFact: ObservedChange = {
    kind: "upserted",
    item: { externalId: "canvas:F1", uri: "slack://acme.slack.com/canvases/F1", url: null, stream: "canvas", snapshot: { title: "週次の huddle", author: null, fact: { trusted: [], body: "" }, sourceUpdatedAt: null } },
  };
  const seen: string[] = [];
  const world = () =>
    layerWith((_cursor, { stream }) => Effect.sync(() => (seen.push(stream), { changes: stream === "canvas" ? [canvasFact] : [], nextCursor: { stream } })));
  const added = Effect.gen(function* () {
    seen.length = 0;
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    yield* (yield* AccountService).addSlack(slackAccount);
    yield* (yield* SyncRunner).runOnce();
  });
  const applyScope = (canvas: boolean) =>
    Effect.gen(function* () {
      const changed = yield* (yield* AccountService).changeScope("slack-acme", null, canvas);
      if (!changed.ok) return assert.fail(changed.reason);
      const runner = yield* SyncRunner;
      yield* runner.rescope("slack-acme", changed.value.outOfScope, changed.value.widened);
      for (const { stream, included } of changed.value.streams) yield* runner.setStream("slack-acme", stream, included);
      return changed.value;
    });

  it.effect("canvas を外す前に、範囲の外として消える canvas の事実の数を見せる", () =>
    Effect.gen(function* () {
      yield* added;
      const preview = yield* (yield* AccountService).scopePreview("slack-acme", null, false);
      assert.deepStrictEqual(preview.ok ? preview.value.removedFacts : preview, 1);
    }).pipe(Effect.provide(world())));

  it.effect("canvas を外したら、canvas の事実を範囲の外として消し、canvas の取り込みを止める（sync.spec の end）", () =>
    Effect.gen(function* () {
      yield* added;
      const changed = yield* applyScope(false);
      const item = Option.getOrThrow(yield* (yield* SourceItemStore).findByExternal("slack-acme", "canvas:F1"));
      assert.deepStrictEqual([changed.outOfScope, changed.account.canvas, item.presence, Option.getOrThrow(yield* syncs.find(CANVAS_SYNC)).status], [["canvas:F1"], false, "消えた", "外した"]);
      seen.length = 0;
      yield* TestClock.adjust("30 minutes");
      yield* (yield* SyncRunner).runOnce();
      assert.notInclude(seen, "canvas");
      const view = (yield* (yield* AccountService).list()).find((account) => account.id === "slack-acme");
      assert.deepStrictEqual(view?.syncs?.map((sync) => sync.stream), ["To-do・Saved", "メンション・DM・返信"]);
    }).pipe(Effect.provide(world())));

  it.effect("canvas を戻したら、canvas の取り込みを初めの取り込みからやり直す（restart してから rescope）", () =>
    Effect.gen(function* () {
      yield* added;
      yield* applyScope(false);
      const changed = yield* applyScope(true);
      const record = Option.getOrThrow(yield* syncs.find(CANVAS_SYNC));
      assert.deepStrictEqual([changed.account.canvas, changed.outOfScope, record.status, record.cursor], [true, [], "待っている", null]);
      assert.isNotNull(Option.getOrThrow(yield* syncs.find(SAVED_SYNC)).cursor);
    }).pipe(Effect.provide(world())));

  it.effect("canvas を外して足した Slack は、canvas の取り込みを始めない", () =>
    Effect.gen(function* () {
      seen.length = 0;
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const reply = yield* (yield* AccountService).addSlack({ ...slackAccount, canvas: false });
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual([reply.ok ? [reply.value.canvas, reply.value.scopeText] : reply, seen], [[false, "To-do・Saved と、メンション・DM・返信"], ["To-do・Saved", "メンション・DM・返信"]]);
    }).pipe(Effect.provide(world())));
});

describe("種類が 1 つの GitHub・Gmail の取り込みの記録は、前と同じくアカウントの ID で持つ", () => {
  const legacyCursors: unknown[] = [];
  it.effect("種類ごとに分ける前に保存した記録を、そのまま続きから読む", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* DocumentStore).put("sync", "github-work", JSON.stringify({ id: "github-work", status: "待っている", stream: "通知", cursor: { since: "old" }, nextRunAt: "2026-11-28T00:00:00.000Z", failures: 0, lastError: null }));
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual([legacyCursors, (yield* syncs.all()).map((record) => [record.id, record.cursor])], [[{ since: "old" }], [["github-work", { since: "new" }]]]);
    }).pipe(Effect.provide(layerWith((cursor) => Effect.sync(() => { legacyCursors.push(cursor); return { changes: [], nextCursor: { since: "new" } }; })))));
});

const merged: ObservedChange = { kind: "upserted", item: { ...pr.item, snapshot: { ...pr.item.snapshot, fact: { trusted: [{ key: "状態", value: "マージ済み" }], body: "" } } } } as ObservedChange;
const gone: ObservedChange = { kind: "removed", externalId: "pr42" };
const unreachable = () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: "x", reason: "Network" }));
const noPriority = { [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }) };

const rounds = (...list: ReadonlyArray<ReadonlyArray<ObservedChange>>) => {
  let index = 0;
  return () => Effect.succeed({ changes: list[Math.min(index++, list.length - 1)] ?? [], nextCursor: { round: index } });
};
const failingOnce = <A>(answer: () => A) => {
  let calls = 0;
  return () => (++calls === 1 ? unreachable() : Effect.succeed(answer()));
};
/** 取り込む前に、事実 x1 を持つ Task と、振り分けたことを置いておく（x1 は最初に取り込む事実の ID） */
const owned = (open: boolean) =>
  Effect.gen(function* () {
    yield* start;
    const task = yield* create({ id: "t1", title: "PR #42 をレビューする", actor: { kind: "agent" }, origin: "事実から自動で作った", sourceItemIds: ["x1"] });
    yield* (yield* TaskStore).save(open ? task : yield* complete(task, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
    yield* routings.save({ ...(yield* route(yield* startRouting("x1", { kind: "sync" }), { kind: "agent" }, "既存の Task の事実にする", "j")), id: "x1" });
  });
/** アプリの取り込み 1 回と、そのあとの振り分け（ipc の syncOnce と routeOnce） */
const round = Effect.gen(function* () {
  const runner = yield* SyncRunner;
  const outcomes = yield* runner.runOnce();
  yield* runner.routePending(() => Effect.void);
  return outcomes;
});
const nextRound = Effect.gen(function* () {
  yield* TestClock.adjust(Duration.minutes(1));
  return yield* round;
});
const taskT1 = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});
const statusOf = (id: string) =>
  Effect.gen(function* () {
    return Option.map(yield* routings.find(id), (r) => r.status);
  });
const rewriteTo = (brief: string) => ({ [rewriteTaskWriting.purpose]: () => answered({ title: null, brief, plan: null }) });

const createsTask: AiScripts = {
  decisions: { ...noPriority, [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.05) }), [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }) },
  generation: {
    [extractWorkWriting.purpose]: () => answered({ works: [{ title: "PR #42 をレビューする", detail: "x", due: null }] }),
    [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "x", due: null }),
    "plan.draft": () => unanswered("Refused"),
  },
};
let asked = 0;
const issue: ObservedChange = { ...pr, item: { ...pr.item, externalId: "issue7", uri: "github://me@github.com/acme/app/issues/7" } } as ObservedChange;

describe("振り分けを取り込みから切り離す（1 件に AI を何度も呼ぶので、待つと取り込みも画面も止まる）", () => {
  it.effect("取り込みは振り分けを待たずに、事実を未振り分けで置いてカーソルを進める", () =>
    Effect.gen(function* () {
      yield* start;
      const [outcome] = yield* (yield* SyncRunner).runOnce();
      assert.strictEqual(outcome?.result, "取り込めた");
      assert.deepStrictEqual(Option.getOrThrow(yield* syncs.find("github-work")).cursor, { since: "x" });
      assert.deepStrictEqual(yield* statusOf("x1"), Option.some("未振り分け"));
      assert.deepStrictEqual(yield* (yield* TaskStore).listForBoard(), []);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr], nextCursor: { since: "x" } }), undefined, createsTask))));

  it.effect("未振り分けの事実は 1 件ずつ振り分け、振り分けるたびに変わった Task を知らせる", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      const told: Array<ReadonlyArray<string>> = [];
      yield* runner.routePending((changed) => Effect.sync(() => void told.push(changed)));
      assert.deepStrictEqual([yield* statusOf("x1"), yield* statusOf("x2")], [Option.some("振り分けた"), Option.some("振り分けた")]);
      assert.deepStrictEqual(told.map((ids) => ids.length), [1, 1]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr, issue], nextCursor: { since: "x" } }), undefined, createsTask))));

  it.effect("AI に届かずに振り分けられなかった事実は、知らせない", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      let told = 0;
      yield* runner.routePending(() => Effect.sync(() => void (told += 1)));
      assert.deepStrictEqual([yield* statusOf("x1"), told], [Option.some("未振り分け"), 0]);
    }).pipe(
      Effect.provide(
        layerWith(() => Effect.succeed({ changes: [pr], nextCursor: { since: "x" } }), undefined, {
          ...createsTask,
          decisions: { ...createsTask.decisions, [factRequestsWorkQuestion.purpose]: unreachable },
        }),
      ),
    ));
it.effect("AI に届かなかったら、その回の残りの事実は振り分けに行かない（届かないあいだ AI を呼び続けないため）", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      yield* runner.routePending(() => Effect.void);
      assert.strictEqual(asked, 1);
    }).pipe(
      Effect.provide(
        layerWith(() => Effect.succeed({ changes: [pr, issue], nextCursor: { since: "x" } }), undefined, {
          ...createsTask,
          decisions: { ...createsTask.decisions, [factRequestsWorkQuestion.purpose]: () => ((asked += 1), unreachable()) },
        }),
      ),
    ));
it.effect("振り分けの記録がないまま止まった事実（前の版で振り分ける前にアプリを閉じた）は、変わっていなくても未振り分けで置く", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      assert.isTrue(Option.isNone(yield* routings.find("x1")));
      yield* TestClock.adjust(Duration.minutes(1));
      yield* runner.runOnce();
      assert.deepStrictEqual(yield* statusOf("x1"), Option.some("未振り分け"));
    }).pipe(
      Effect.provide(
        layerWith(rounds([pr], [pr]), undefined, createsTask, undefined, undefined, (real) => {
          let calls = 0;
          return { ...real, deliver: (ingested) => (++calls === 1 ? Effect.succeed([]) : real.deliver(ingested)) };
        }),
      ),
    ));
});

describe("取り込みの繰り返しから、届いた事実を Task と振り分けに回す", () => {
  it.effect("AI に届かずに未振り分けで置いた事実は、中身が変わらなくても、次の同期で振り分ける", () =>
    Effect.gen(function* () {
      yield* start;
      yield* round;
      assert.deepStrictEqual(yield* statusOf("x1"), Option.some("未振り分け"));
      yield* nextRound;
      assert.deepStrictEqual(yield* statusOf("x1"), Option.some("振り分けた"));
      assert.strictEqual((yield* proposals.all()).length, 1);
    }).pipe(
      Effect.provide(
        layerWith(rounds([pr]), undefined, {
          decisions: { [factRequestsWorkQuestion.purpose]: failingOnce(() => ({ requestsWork: probability(0.9) })), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.6) }) },
          generation: {
            [extractWorkWriting.purpose]: () => answered({ works: [{ title: "PR #42 をレビューする", detail: "x", due: null }] }),
            [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "x", due: null }),
            [proposalReasonWriting.purpose]: () => answered({ brief: "頼まれた" }),
          },
        }),
      ),
    ));

  it.effect("変わった事実は、持ち主の Task が受け取って今の状況を書き直す", () =>
    Effect.gen(function* () {
      yield* owned(true);
      yield* round;
      yield* nextRound;
      assert.strictEqual((yield* taskT1).brief, "merge された");
    }).pipe(
      Effect.provide(
        layerWith(rounds([pr], [merged]), undefined, {
          decisions: { ...noPriority, [arrivalImpactQuestion.purpose]: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }) },
          generation: rewriteTo("merge された"),
        }),
      ),
    ));

  it.effect("AI に届かずに受け取れなかった変化は、中身が変わらなくても、振り分けの回で受け取り直す", () =>
    Effect.gen(function* () {
      yield* owned(true);
      yield* round;
      yield* TestClock.adjust(Duration.minutes(1));
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      assert.strictEqual((yield* taskT1).brief, null);
      yield* runner.routePending(() => Effect.void);
      assert.strictEqual((yield* taskT1).brief, "merge された");
    }).pipe(
      Effect.provide(
        layerWith(rounds([pr], [merged]), undefined, {
          decisions: { ...noPriority, [arrivalImpactQuestion.purpose]: failingOnce(() => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) })) },
          generation: rewriteTo("merge された"),
        }),
      ),
    ));

  it.effect("また現れた事実は、持ち主の Task が受け取る", () =>
    Effect.gen(function* () {
      yield* owned(true);
      yield* round;
      yield* nextRound;
      yield* nextRound;
      assert.isTrue((yield* taskT1).history.some((activity) => activity.cause === "activity:x1:2"));
    }).pipe(
      Effect.provide(
        layerWith(rounds([pr], [gone], [pr]), undefined, {
          decisions: { ...noPriority, [arrivalImpactQuestion.purpose]: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }) },
          generation: (() => {
            let calls = 0;
            return { [rewriteTaskWriting.purpose]: () => answered({ title: null, brief: `受け取った ${++calls} 回目`, plan: null }) };
          })(),
        }),
      ),
    ));
});

describe(specOf(RoutingSpec.factChanged) + "（取り込みの繰り返しから）", () => {
  it.effect("持ち主の Task がすべて終わった事実が変わったら、振り分け直す", () =>
    Effect.gen(function* () {
      yield* owned(false);
      yield* round;
      yield* nextRound;
      assert.deepStrictEqual(yield* statusOf("x1"), Option.some("対象外"));
    }).pipe(Effect.provide(layerWith(rounds([pr], [merged]), undefined, { decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }) }, generation: {} }))));

  it.effect("消えた事実は、持ち主の Task がすべて終わっていても、AI に聞かずに対象外で閉じる（決めていない問いを聞くと落ちる）", () =>
    Effect.gen(function* () {
      yield* owned(false);
      yield* round;
      yield* nextRound;
      assert.deepStrictEqual(yield* statusOf("x1"), Option.some("対象外"));
    }).pipe(Effect.provide(layerWith(rounds([pr], [gone]), undefined, { decisions: {}, generation: {} }))));
});

describe("つなぎ直す（account.spec の connect と、sync.spec の resume）", () => {
  it.effect(specOf(SyncSpec.resume) + "：トークンが通らず止めていた取り込みは、つなぎ直したら続きから取り込む", () => {
    const world = { fail: true };
    return Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      assert.strictEqual(Option.getOrThrow(yield* syncs.find("github-work")).status, "止めている");
      world.fail = false;
      const reply = yield* (yield* AccountService).reconnect("github-work");
      assert.deepStrictEqual(reply.ok ? reply.value.status : reply, "つないでいる");
      const [outcome] = yield* runner.runOnce();
      assert.strictEqual(outcome?.result, "取り込めた");
    }).pipe(Effect.provide(layerWith(() => (world.fail ? Effect.fail(new SourceFetchError({ reason: "トークンが通らない" })) : Effect.succeed({ changes: [], nextCursor: { n: 1 } })))));
  });

  it.effect("つなぎ直すときのトークンが別の人のものなら、つながず、つなぎ直しが要るのままにする", () =>
    Effect.gen(function* () {
      yield* start;
      const account = Option.getOrThrow(yield* accounts.find("github-work"));
      yield* accounts.save({ ...account, status: "つなぎ直しが要る", problem: "トークンが切れた", scope: { ...(account.scope as object), login: "someone-else" } });
      assert.deepStrictEqual(yield* (yield* AccountService).reconnect("github-work"), { ok: false, reason: "預かっているトークンが通りません。新しいトークンを入れて、つなぎ直してください" });
      assert.strictEqual(Option.getOrThrow(yield* accounts.find("github-work")).status, "つなぎ直しが要る");
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("つなぎ直しを確かめているあいだに外したアカウントは、確かめ終わってもつながない", () => {
    const world: { gate: Deferred.Deferred<void> | null } = { gate: null };
    const viewer = Effect.suspend(() => (world.gate === null ? Effect.void : Deferred.await(world.gate))).pipe(Effect.as(Option.some({ login: "me", teams: [] as string[] })));
    return Effect.gen(function* () {
      yield* start;
      const service = yield* AccountService;
      const account = Option.getOrThrow(yield* accounts.find("github-work"));
      yield* accounts.save({ ...account, status: "つなぎ直しが要る", problem: "トークンが切れた" });
      const gate = yield* Deferred.make<void>();
      world.gate = gate;
      const reconnecting = yield* Effect.forkChild(service.reconnect("github-work"));
      yield* Effect.yieldNow;
      yield* service.remove("github-work");
      yield* Deferred.succeed(gate, undefined);
      const reply = yield* Fiber.join(reconnecting);
      assert.deepStrictEqual([reply.ok, Option.getOrThrow(yield* accounts.find("github-work")).status], [false, "外した"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), viewer)));
  });
});

describe(specOf(AccountSpec.connect, "認証が通ったときだけ") + "（Slack をつなぎ直す。足したときと同じ人のセッションのときだけ）", () => {
  const needsReconnect = Effect.gen(function* () {
    const account = Option.getOrThrow(yield* accounts.find("slack-acme"));
    yield* accounts.save({ ...account, status: "つなぎ直しが要る", problem: "トークンが切れた" });
  });
  const addSlack = Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    yield* (yield* AccountService).addSlack({ key: "acme", label: "会社の Slack", workspace: "acme.slack.com", userAgent: "Mozilla/5.0", ...slackSession });
    yield* needsReconnect;
  });
  const statusOfSlack = Effect.map(accounts.find("slack-acme"), (found) => Option.getOrThrow(found).status);

  it.effect("足したときと同じ人・同じワークスペースのセッションなら、つないでいるに戻す", () => {
    return Effect.gen(function* () {
      yield* addSlack;
      const reply = yield* (yield* AccountService).reconnect("slack-acme");
      assert.deepStrictEqual([reply.ok, yield* statusOfSlack], [true, "つないでいる"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }))));
  });

  it.effect("同じワークスペースの別の人のセッションなら、つながず、つなぎ直しが要るのままにする", () => {
    const world = { me: { userId: "U0", team: "acme" } };
    return Effect.gen(function* () {
      yield* addSlack;
      world.me = { userId: "U9", team: "acme" };
      const reply = yield* (yield* AccountService).reconnect("slack-acme");
      assert.deepStrictEqual([reply.ok, yield* statusOfSlack], [false, "つなぎ直しが要る"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, undefined, () => Option.some(world.me))));
  });

  it.effect("別のワークスペースのセッションなら、同じユーザー ID でもつながない", () => {
    const world = { me: { userId: "U0", team: "acme" } };
    return Effect.gen(function* () {
      yield* addSlack;
      world.me = { userId: "U0", team: "other" };
      const reply = yield* (yield* AccountService).reconnect("slack-acme");
      assert.deepStrictEqual([reply.ok, yield* statusOfSlack], [false, "つなぎ直しが要る"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, undefined, () => Option.some(world.me))));
  });

  it.effect("足したときの持ち主を覚えていないアカウントは、誰のセッションか確かめられないのでつながない", () => {
    return Effect.gen(function* () {
      yield* addSlack;
      const account = Option.getOrThrow(yield* accounts.find("slack-acme"));
      const { userId: _userId, team: _team, ...legacy } = account.scope as Record<string, unknown>;
      yield* accounts.save({ ...account, scope: legacy });
      const reply = yield* (yield* AccountService).reconnect("slack-acme");
      assert.deepStrictEqual([reply.ok, yield* statusOfSlack], [false, "つなぎ直しが要る"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }))));
  });

  it.effect("セッションが通らなければ、つながず、入れ直すよう返す（セッションの中身は出さない）", () => {
    const world = { ok: true };
    return Effect.gen(function* () {
      yield* addSlack;
      world.ok = false;
      const reply = yield* (yield* AccountService).reconnect("slack-acme");
      assert.deepStrictEqual([reply, yield* statusOfSlack], [{ ok: false, reason: "預かっている Slack のセッションが通りません。ブラウザの新しいセッション（トークンと Cookie）を入れて、つなぎ直してください" }, "つなぎ直しが要る"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, undefined, () => (world.ok ? Option.some({ userId: "U0", team: "acme" }) : Option.none()))));
  });
});

describe(specOf(AccountSpec.connect, "認証が通ったときだけ") + "（Gmail をつなぎ直す。足したときと同じアドレスのときだけ）", () => {
  const needsReconnect = Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    yield* (yield* AccountService).addGmail({ key: "private", label: "私用の Gmail" });
    const account = Option.getOrThrow(yield* accounts.find("gmail-private"));
    yield* accounts.save({ ...account, status: "つなぎ直しが要る", problem: "トークンが切れた" });
  });
  const statusOfGmail = Effect.map(accounts.find("gmail-private"), (found) => Option.getOrThrow(found).status);

  it.effect("足したときと同じアドレスでログインしていれば、つないでいるに戻す", () =>
    Effect.gen(function* () {
      yield* needsReconnect;
      const reply = yield* (yield* AccountService).reconnect("gmail-private");
      assert.deepStrictEqual([reply.ok, yield* statusOfGmail], [true, "つないでいる"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("別のアドレスでログインしていれば、つながず、つなぎ直しが要るのままにする", () => {
    const world = { email: "me@example.com" };
    return Effect.gen(function* () {
      yield* needsReconnect;
      world.email = "someone@example.com";
      const reply = yield* (yield* AccountService).reconnect("gmail-private");
      assert.deepStrictEqual([reply.ok, yield* statusOfGmail], [false, "つなぎ直しが要る"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null }), undefined, undefined, () => Option.some(world.email))));
  });
});

describe(specOf(AccountSpec.changeScope) + "（範囲を変えたあとの取り込み）", () => {
  it.effect("範囲を狭めたら、範囲から外れた事実を範囲の外になったとして消す（source-item.spec の remove）", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      const changed = yield* (yield* AccountService).changeScope("github-work", ["acme/api"]);
      if (!changed.ok) return assert.fail(changed.reason);
      assert.deepStrictEqual(changed.value.outOfScope, ["pr42"]);
      yield* (yield* SyncRunner).rescope("github-work", changed.value.outOfScope, changed.value.widened);
      const item = Option.getOrThrow(yield* (yield* SourceItemStore).findByExternal("github-work", "pr42"));
      assert.strictEqual(item.presence, "消えた");
      assert.strictEqual(yield* (yield* SourceItemStore).countPresent("github-work"), 0);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr], nextCursor: { since: "2026-11-28T00:00:00Z" } })))));

  it.effect("範囲を広げたら、カーソルを捨てて、初めの取り込みからやり直す（新しい範囲の、前から開いているものを取り込む）", () =>
    Effect.gen(function* () {
      yield* start;
      const service = yield* AccountService;
      yield* service.changeScope("github-work", ["acme/api"]);
      yield* (yield* SyncRunner).runOnce();
      const widened = yield* service.changeScope("github-work", null);
      if (!widened.ok) return assert.fail(widened.reason);
      yield* (yield* SyncRunner).rescope("github-work", widened.value.outOfScope, widened.value.widened);
      const record = Option.getOrThrow(yield* syncs.find("github-work"));
      assert.isNull(record.cursor);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: { since: "2026-11-28T00:00:00Z" } })))));
});

describe("取り込みの回の記録（specs/sync-run.value.ts。取り込みの様子の画面で時間の軸に並べる）", () => {
  const runsOf = Effect.map(Effect.suspend(() => syncRuns.all()), (all) => all.toSorted((a, b) => a.at.localeCompare(b.at)).map(({ at, syncId, result, reason, added, changed, removed }) => ({ at, syncId, result, reason, added, changed, removed })));

  it.effect(specOf(SyncSpec.succeed) + "：取り込めた回は、増えた・変わった・消えた数を残す", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual(yield* runsOf, [{ at: "2026-11-28T00:00:00.000Z", syncId: "github-work", result: "取り込めた", reason: null, added: 1, changed: 0, removed: 0 }]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr], nextCursor: { since: "x" } })))));

  it.effect(specOf(SyncSpec.succeed) + "：変化がなかった回も残す（取りに行けていることを確かめたいため）", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual((yield* runsOf).map((run) => [run.result, run.added + run.changed + run.removed]), [["取り込めた", 0]]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect(specOf(SyncSpec.fail) + "：取り込めなかった回は、理由を残す", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual((yield* runsOf).map((run) => [run.result, run.reason]), [["取り込めなかった", "ネットワーク"]]);
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "ネットワーク" }))))));

  it.effect(specOf(SyncSpec.reject) + "：トークンが通らなかった回も、理由を残す", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      assert.deepStrictEqual((yield* runsOf).map((run) => [run.result, run.reason]), [["取り込めなかった", "トークンが通らない"]]);
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "トークンが通らない" }))))));

  it.effect("新しいものから決まった数だけ残し、古いものは消す", () =>
    Effect.gen(function* () {
      yield* start;
      for (const minute of [0, 1, 2]) {
        yield* TestClock.setTime(DateTime.makeUnsafe(`2026-11-28T00:0${minute}:00Z`).epochMilliseconds);
        yield* (yield* SyncRunner).runOnce();
      }
      yield* keepNewestSyncRuns(2);
      assert.deepStrictEqual((yield* runsOf).map((run) => run.at), ["2026-11-28T00:01:00.000Z", "2026-11-28T00:02:00.000Z"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));
});

describe("取り込む間隔（specs/sync-interval.value.ts。Source ごとに選ぶ）", () => {
  it.effect("選んでいなければ 1 分おきに取りに行く", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      assert.strictEqual(Option.getOrThrow(yield* syncs.find("github-work")).nextRunAt, "2026-11-28T00:01:00.000Z");
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("Source の間隔を選ぶと、取り込めたあとの次の予定をその間隔で決める", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      assert.deepStrictEqual(yield* runner.setInterval("github", 3), { ok: true, value: null });
      yield* runner.runOnce();
      assert.strictEqual(Option.getOrThrow(yield* syncs.find("github-work")).nextRunAt, "2026-11-28T00:03:00.000Z");
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("失敗が続いたときは、選んだ間隔を倍ずつ延ばす（上限 30 分）", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.setInterval("github", 5);
      yield* runner.runOnce();
      assert.strictEqual(Option.getOrThrow(yield* syncs.find("github-work")).nextRunAt, "2026-11-28T00:10:00.000Z");
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "ネットワーク" }))))));

  it.effect("間隔を変えたら、待っている取り込みの次の予定を「最後に取り込めた時刻＋新しい間隔」に置き直す", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.setInterval("github", 15);
      yield* runner.runOnce();
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:05:00Z").epochMilliseconds);
      yield* runner.setInterval("github", 10);
      assert.strictEqual(Option.getOrThrow(yield* syncs.find("github-work")).nextRunAt, "2026-11-28T00:10:00.000Z");
      // 置き直した時刻がもう過ぎていれば、今にする（過去の時刻にしない）
      yield* runner.setInterval("github", 1);
      assert.strictEqual(Option.getOrThrow(yield* syncs.find("github-work")).nextRunAt, "2026-11-28T00:05:00.000Z");
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("選べない間隔は断る", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* SyncRunner).setInterval("github", 4), { ok: false, reason: "間隔は 1・2・3・5・10・15 分から選んでください" });
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));
});

describe("取り込みの様子（画面に渡すもの）", () => {
  it.effect("種類ごとに段階・最後に取り込めた時刻・次の予定・間隔を出し、振り分け待ちの数を数える", () =>
    Effect.gen(function* () {
      yield* start;
      const runner = yield* SyncRunner;
      yield* runner.runOnce();
      const status = yield* runner.status();
      assert.deepStrictEqual(
        { now: status.now, routingPending: status.routingPending, intervals: status.intervals.map((i) => [i.source, i.minutes]) },
        { now: "2026-11-28T00:00:00.000Z", routingPending: 1, intervals: [["github", 1]] },
      );
      assert.deepStrictEqual(status.streams, [
        {
          id: "github-work",
          accountLabel: "会社の GitHub",
          source: "github",
          stream: "通知",
          status: "待っている",
          lastSucceededAt: "2026-11-28T00:00:00.000Z",
          nextRunAt: "2026-11-28T00:01:00.000Z",
          failures: 0,
          lastError: null,
          intervalMinutes: 1,
          accountProblem: null,
          pendingRemoved: null,
        },
      ]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [pr], nextCursor: { since: "x" } })))));

  it.effect("まだ始めていない種類も、初めの取り込みを待っているとして出す", () =>
    Effect.gen(function* () {
      yield* start;
      const [stream] = (yield* (yield* SyncRunner).status()).streams;
      assert.deepStrictEqual([stream?.status, stream?.lastSucceededAt, stream?.nextRunAt], ["待っている", null, "2026-11-28T00:00:00.000Z"]);
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ changes: [], nextCursor: null })))));

  it.effect("つなぎ直しが要るアカウントは、その理由を出す", () =>
    Effect.gen(function* () {
      yield* start;
      yield* (yield* SyncRunner).runOnce();
      const [stream] = (yield* (yield* SyncRunner).status()).streams;
      assert.deepStrictEqual([stream?.status, stream?.accountProblem], ["止めている", "トークンが切れた"]);
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new SourceFetchError({ reason: "トークンが通らない" }))))));
});
