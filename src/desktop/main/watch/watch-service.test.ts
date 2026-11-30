import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import * as Spec from "../../../../specs/watch-target.spec.ts";
import { DateTime, Effect, Layer, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { fromDrafts, itemsOf, type Definition } from "../../../domain/plan/plan.js";
import { create, revisePlan } from "../../../domain/task/task.js";
import { factBelongsToTaskQuestion, factRequestsWorkQuestion, priorityLevelQuestion } from "../../../llm/decision/questions/index.js";
import { decisionsTest } from "../../../llm/decision/test-double.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { answered, unanswered } from "../../../llm/shared/answer.js";
import { extractWorkWriting, rewriteTaskWriting } from "../../../llm/generation/writings/index.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Planner } from "../plan/planner.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { Delivery } from "../ingest/delivery.js";
import { Ingestor, type Observed } from "../ingest/ingestor.js";
import { Receiver } from "../ingest/receiver.js";
import { Router } from "../ingest/router.js";
import { connect as connectAccount, reject } from "../../../domain/account/account.js";
import { AccountService, accounts } from "../sources/account-service.js";
import { SlackLogin } from "../sources/slack-login.js";
import { SourceGateway } from "../sources/gateway.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { ConditionChecker, type ConditionVerdict } from "./condition-checker.js";
import { type InvolvedEntry, type Inspection, InvolvedProvider } from "./involved.js";
import { WatchService, watchTargets } from "./watch-service.js";

const PR = "github://me@github.com/acme/app/pull/42";
const world = {
  verdict: { verdict: "まだ", fingerprint: "open" } as ConditionVerdict,
  calls: 0,
  involved: Option.some<ReadonlyArray<InvolvedEntry>>([]),
  inspection: { kind: "分からない" } as Inspection,
  inspections: 0,
  rewrites: [] as unknown[],
};
const involved = Layer.succeed(
  InvolvedProvider,
  InvolvedProvider.of({
    list: () => Effect.sync(() => world.involved),
    inspect: () =>
      Effect.sync(() => {
        world.inspections += 1;
        return world.inspection;
      }),
  }),
);
const gateway = Layer.succeed(SourceGateway, SourceGateway.of({ githubViewer: () => Effect.succeed(Option.some({ login: "me", teams: [] })), githubRepositories: () => Effect.succeed(Option.none()), gmailSignIn: () => Effect.succeed(false), gmailEmail: () => Effect.succeed(Option.none()), slackUser: () => Effect.succeed(Option.none()), fetch: () => Effect.succeed({ changes: [], nextCursor: null }) }));
const checker = Layer.succeed(
  ConditionChecker,
  ConditionChecker.of({
    check: () =>
      Effect.sync(() => {
        world.calls += 1;
        return world.verdict;
      }),
  }),
);

const layer = Layer.suspend(() => {
  world.verdict = { verdict: "まだ", fingerprint: "open" };
  world.calls = 0;
  world.involved = Option.some([]);
  world.inspection = { kind: "分からない" };
  world.inspections = 0;
  world.rewrites = [];
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const d = decisionsTest({
    [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
    [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: unanswered("Refused") }),
    [factBelongsToTaskQuestion.purpose]: () => ({ belongs: unanswered("Refused") }),
  });
  const ai = AiServices.fromContext.pipe(Layer.provide(Layer.merge(d.layer, generationTest({
          [extractWorkWriting.purpose]: () => answered({ works: [] }),
          [rewriteTaskWriting.purpose]: (input) => (world.rewrites.push(input), answered({ title: null, brief: "PR が閉じられた。merge を待たずに進め方を決め直す", plan: null })),
        }).layer)));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provideMerge(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  const base = Layer.mergeAll(prioritizer, sequentialIds("a"), gateway, SecretVault.memory()).pipe(Layer.provideMerge(stores));
  const planner = Planner.layer.pipe(Layer.provideMerge(base));
  const router = Router.layer.pipe(Layer.provide(planner));
  const receiver = Receiver.layer.pipe(Layer.provide(planner));
  const delivery = Delivery.layer.pipe(Layer.provide(Layer.mergeAll(planner, router, receiver)));
  const ingestor = Ingestor.layer.pipe(Layer.provide(planner));
  const accountsLayer = AccountService.layer.pipe(Layer.provide(Layer.mergeAll(planner, SlackLogin.unavailable)));
  return WatchService.layer.pipe(Layer.provideMerge(Layer.mergeAll(planner, checker, involved, delivery, ingestor, accountsLayer)));
});

const waitMerge: Definition = { title: "merge を待つ", effort: "easy", due: null, completes: true, how: { type: "condition", subjectUri: PR, name: "github.merged", label: "PR #42 が merge される" } };
const human = (title: string): Definition => ({ title, effort: "easy", due: null, completes: false, how: { type: "human" } });

const seed = (items: ReadonlyArray<Definition>, id = "t1") =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    let n = 0;
    const { plan } = fromDrafts({ type: "serial", items }, () => `a${++n}`);
    const task = yield* revisePlan(yield* create({ id, title: "PR #42 の merge を待つ", actor: { kind: "agent" }, origin: "事実から自動で作った" }), { kind: "agent" }, plan);
    yield* (yield* TaskStore).save(task);
  });
const reloadOf = (id: string) =>
  Effect.gen(function* () {
    return Option.getOrThrow(yield* (yield* TaskStore).find(id));
  });
const reload = reloadOf("t1");
const waitItemOf = (id: string) => Effect.map(reloadOf(id), (task) => itemsOf(task.plan!).find((item) => item.definition.how.type === "condition")!);
const waitItem = waitItemOf("t1");
const later = (minutes: number) => TestClock.adjust(`${minutes} minutes`);

describe("WatchService（待つ条件を見張り、成り立ったら待つ Action Item を済ませる）", () => {
  it.effect("PR が merge されたら、番が来ている待つ Action Item を済ませ、完了条件を満たした Task を終える", () =>
    Effect.gen(function* () {
      yield* seed([waitMerge]);
      world.verdict = { verdict: "成り立った", fingerprint: "merged" };
      const changed = yield* (yield* WatchService).runOnce();
      assert.deepStrictEqual(changed, ["t1"]);
      const task = yield* reload;
      assert.deepStrictEqual({ status: task.status, closure: task.closure }, { status: "終わった", closure: { outcome: "done", reason: "完了条件を満たした" } });
    }).pipe(Effect.provide(layer)));

  it.effect("番待ちの間に成り立ったら結果を持っておき、番が来たら確かめ直してから済ませる", () =>
    Effect.gen(function* () {
      yield* seed([human("先にやる"), waitMerge]);
      world.verdict = { verdict: "成り立った", fingerprint: "merged" };
      const watch = yield* WatchService;
      yield* watch.runOnce();
      assert.deepStrictEqual([(yield* waitItem).status, (yield* waitItem).observed], ["まだ", "成り立った"]);
      const planner = yield* Planner;
      const first = itemsOf((yield* reload).plan!)[0]!;
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: first.id });
      yield* later(60);
      yield* watch.runOnce();
      assert.strictEqual((yield* waitItem).status, "済んだ");
    }).pipe(Effect.provide(layer)));

  it.effect("番待ちの間に成り立っていたら、番が来た直後の確認で、次に確かめる時刻を待たずに済ませる", () =>
    Effect.gen(function* () {
      yield* seed([human("先にやる"), waitMerge]);
      world.verdict = { verdict: "成り立った", fingerprint: "merged" };
      const watch = yield* WatchService;
      yield* watch.runOnce();
      const first = itemsOf((yield* reload).plan!)[0]!;
      yield* (yield* Planner).act("t1", { _tag: "CompleteItem", itemId: first.id });
      const changed = yield* watch.runOnce();
      assert.deepStrictEqual([changed, (yield* waitItem).status, world.calls], [["t1"], "済んだ", 2]);
    }).pipe(Effect.provide(layer)));

  it.effect("成り立ちようがなくなったら達成できないにし、また現れたら待ち直す", () =>
    Effect.gen(function* () {
      yield* seed([waitMerge]);
      const watch = yield* WatchService;
      world.verdict = { verdict: "達成できない", fingerprint: "gone" };
      yield* watch.runOnce();
      assert.strictEqual((yield* waitItem).observed, "達成できない");
      world.verdict = { verdict: "まだ", fingerprint: "open" };
      yield* later(60);
      yield* watch.runOnce();
      assert.strictEqual((yield* waitItem).observed, "まだ");
    }).pipe(Effect.provide(layer)));

  it.effect("待つ対象が消えたら、達成できないにし、「待つ条件が達成できない」として Task が受け取る（action-item.spec）", () =>
    Effect.gen(function* () {
      yield* seed([waitMerge]);
      world.verdict = { verdict: "達成できない", fingerprint: "gone" };
      const changed = yield* (yield* WatchService).runOnce();
      const task = yield* reload;
      const arrival = (world.rewrites[0] as { arrival: { kind: string } } | undefined)?.arrival.kind;
      assert.deepStrictEqual([changed, (yield* waitItem).observed, arrival, task.brief], [["t1"], "達成できない", "待つ条件が達成できない", "PR が閉じられた。merge を待たずに進め方を決め直す"]);
      yield* later(60);
      yield* (yield* WatchService).runOnce();
      assert.strictEqual(world.rewrites.length, 1);
    }).pipe(Effect.provide(layer)));

  it.effect("確かめても分からないときは、結果を出さない（達成できないにもしない）", () =>
    Effect.gen(function* () {
      yield* seed([waitMerge]);
      world.verdict = { verdict: "分からない", fingerprint: null };
      assert.deepStrictEqual(yield* (yield* WatchService).runOnce(), []);
      assert.deepStrictEqual([(yield* waitItem).status, (yield* waitItem).observed ?? "まだ"], ["まだ", "まだ"]);
    }).pipe(Effect.provide(layer)));

  it.effect("次に確かめる時刻までは確かめず、変わらなければ間隔を延ばす", () =>
    Effect.gen(function* () {
      yield* seed([waitMerge]);
      const watch = yield* WatchService;
      yield* watch.runOnce();
      yield* watch.runOnce();
      assert.strictEqual(world.calls, 1);
      yield* later(5);
      yield* watch.runOnce();
      assert.strictEqual(world.calls, 2);
      const target = Option.getOrThrow(yield* watchTargets.find(PR));
      assert.strictEqual(target.intervalMs, 10 * 60 * 1000);
    }).pipe(Effect.provide(layer)));

  it.effect("待つ Action Item がなくなったら、見張らない", () =>
    Effect.gen(function* () {
      yield* seed([waitMerge]);
      const watch = yield* WatchService;
      yield* watch.runOnce();
      yield* (yield* Planner).act("t1", { _tag: "SkipItem", itemId: (yield* waitItem).id });
      yield* later(60);
      yield* watch.runOnce();
      assert.strictEqual(world.calls, 1);
      assert.strictEqual(Option.getOrThrow(yield* watchTargets.find(PR)).reason, "見張らない");
    }).pipe(Effect.provide(layer)));
});

const rows = (conflict: string, state = "開いている"): Inspection => ({
  kind: "確かめた",
  fingerprint: `${state}:${conflict}`,
  observed: {
    externalId: PR,
    uri: PR,
    url: "https://github.com/acme/app/pull/42",
    stream: "関わっている",
    snapshot: { title: "Fix login", author: "me", fact: { trusted: [{ key: "状態", value: state }, { key: "conflict", value: conflict }], body: "" }, sourceUpdatedAt: null },
  } satisfies Observed,
});
const connect = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
  yield* (yield* AccountService).addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_test") });
});
const fact = Effect.gen(function* () {
  return Option.getOrUndefined(yield* (yield* SourceItemStore).findByUri(PR));
});
const rowOf = (key: string) => Effect.map(fact, (item) => item?.latest.fact.trusted.find((l) => l.key === key)?.value);

describe(`${specOf(Spec.listed)}（関わっている PR を見張り、一覧からは分からない状態を事実として届ける）`, () => {
  it.effect("一覧に初めて載った PR をすぐ確かめ、conflict などの行を事実として取り込む", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("あり");
      yield* (yield* WatchService).runOnce();
      assert.deepStrictEqual([yield* rowOf("conflict"), (yield* fact)?.streams], ["あり", ["関わっている"]]);
      assert.strictEqual(Option.getOrThrow(yield* watchTargets.find(PR)).reason, "関わっている");
    }).pipe(Effect.provide(layer)));

  it.effect("次に確かめる時刻までは確かめず、変わった状態は事実の行として届ける", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("なし");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      world.inspection = rows("あり");
      yield* watch.runOnce();
      assert.deepStrictEqual([world.inspections, yield* rowOf("conflict")], [1, "なし"]);
      yield* later(5);
      yield* watch.runOnce();
      assert.deepStrictEqual([world.inspections, yield* rowOf("conflict")], [2, "あり"]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.revisionChanged, "一覧に載っている対象だけ") + "：一覧の更新の値が変わったら、予定より前でも確かめる", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("なし");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      world.involved = Option.some([{ uri: PR, revision: "r2" }]);
      yield* watch.runOnce();
      assert.strictEqual(world.inspections, 2);
    }).pipe(Effect.provide(layer)));

  it.effect("GitHub が計算中で分からない値があるときは、事実の行を変えない", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("あり");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      const unknown = rows("なし");
      world.inspection = unknown.kind === "確かめた" ? { ...unknown, fingerprint: null } : unknown;
      yield* later(5);
      yield* watch.runOnce();
      assert.strictEqual(yield* rowOf("conflict"), "あり");
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.unlisted, "一覧に載っているときだけ") + "：一覧から外れたらすぐ最後に確かめ、事実を変えてから範囲の外として消し、見張らない", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("なし");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      world.involved = Option.some([]);
      world.inspection = rows("なし", "マージ済み");
      yield* watch.runOnce();
      const item = yield* fact;
      assert.deepStrictEqual([yield* rowOf("状態"), item?.presence, item?.history.at(-1)?.removal], ["マージ済み", "消えた", "範囲の外になった"]);
      assert.strictEqual(Option.getOrThrow(yield* watchTargets.find(PR)).reason, "見張らない");
    }).pipe(Effect.provide(layer)));

  it.effect("最後に確かめても分からなかったときも、範囲の外として消してから見張らない（見張りだけで取り込んだ事実を残し続けない）", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("あり");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      world.involved = Option.some([]);
      world.inspection = { kind: "分からない" };
      yield* watch.runOnce();
      const item = yield* fact;
      assert.deepStrictEqual([item?.presence, item?.history.at(-1)?.removal, (yield* target).reason], ["消えた", "範囲の外になった", "見張らない"]);
    }).pipe(Effect.provide(layer)));

  it.effect("merge を待っている自分の PR が一覧から外れたら、最後の姿を届けてから見張りの取り込みから外す（待つ条件は見張り続ける）", () =>
    Effect.gen(function* () {
      yield* connect;
      yield* seed([human("先にやる"), waitMerge]);
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("あり");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      world.involved = Option.some([]);
      world.inspection = rows("なし", "マージ済み");
      yield* watch.runOnce();
      const item = yield* fact;
      assert.deepStrictEqual([yield* rowOf("状態"), yield* rowOf("conflict"), item?.presence, item?.history.at(-1)?.removal], ["マージ済み", "なし", "消えた", "範囲の外になった"]);
      assert.strictEqual((yield* target).reason, "待っている");
    }).pipe(Effect.provide(layer)));

  it.effect("一覧が取れなかったときは、一覧から外れたとは決めない", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("なし");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      world.involved = Option.none();
      yield* watch.runOnce();
      assert.strictEqual(Option.getOrThrow(yield* watchTargets.find(PR)).reason, "関わっている");
    }).pipe(Effect.provide(layer)));

  it.effect("待っている PR が一覧にも載ったら、理由は両方になり、待つ条件と事実の行の両方を確かめる", () =>
    Effect.gen(function* () {
      yield* connect;
      yield* seed([waitMerge]);
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("あり");
      yield* (yield* WatchService).runOnce();
      assert.deepStrictEqual([Option.getOrThrow(yield* watchTargets.find(PR)).reason, world.calls, yield* rowOf("conflict")], ["両方", 1, "あり"]);
    }).pipe(Effect.provide(layer)));
});

const account = Effect.map(accounts.find("github-work"), Option.getOrThrow);
const rejectAccount = Effect.gen(function* () {
  yield* accounts.save(yield* reject(yield* account, { kind: "sync" }, "トークンが切れた"));
});
const reconnect = Effect.gen(function* () {
  yield* accounts.save(yield* connectAccount(yield* account, { kind: "user" }, "預かっている", "通った"));
});
const target = Effect.map(watchTargets.find(PR), Option.getOrThrow);

describe("アカウントの状態に合わせて、見張りを止める・続ける・やめる", () => {
  it.effect(specOf(Spec.pause) + "：つなぎ直しが要るアカウントの対象は止め、確かめない", () =>
    Effect.gen(function* () {
      yield* connect;
      yield* seed([waitMerge]);
      const watch = yield* WatchService;
      yield* watch.runOnce();
      yield* rejectAccount;
      yield* later(60);
      yield* watch.runOnce();
      assert.deepStrictEqual([(yield* target).paused, world.calls], [true, 1]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.resume) + "：つなぎ直したら、すぐ続きから確かめる", () =>
    Effect.gen(function* () {
      yield* connect;
      yield* seed([waitMerge]);
      const watch = yield* WatchService;
      yield* watch.runOnce();
      yield* rejectAccount;
      yield* watch.runOnce();
      yield* reconnect;
      yield* watch.runOnce();
      assert.deepStrictEqual([(yield* target).paused, world.calls], [false, 2]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.drop) + "：アカウントを外したら見張らず、待っていた Action Item に達成できないと知らせる", () =>
    Effect.gen(function* () {
      yield* connect;
      yield* seed([waitMerge]);
      const watch = yield* WatchService;
      yield* watch.runOnce();
      yield* (yield* AccountService).remove("github-work");
      const changed = yield* watch.runOnce();
      assert.deepStrictEqual([changed, (yield* waitItem).observed, (yield* target).reason], [["t1"], "達成できない", "見張らない"]);
      yield* later(60);
      yield* watch.runOnce();
      assert.deepStrictEqual([(yield* target).reason, world.calls], ["見張らない", 1]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.drop) + "：見張らなくなったあとにできた、外したアカウントの対象を待つ Action Item にも、確かめずに達成できないと知らせる", () =>
    Effect.gen(function* () {
      yield* connect;
      world.involved = Option.some([{ uri: PR, revision: "r1" }]);
      world.inspection = rows("なし");
      const watch = yield* WatchService;
      yield* watch.runOnce();
      yield* (yield* AccountService).remove("github-work");
      yield* watch.runOnce();
      assert.strictEqual((yield* target).reason, "見張らない");
      yield* seed([waitMerge]);
      const changed = yield* watch.runOnce();
      assert.deepStrictEqual([changed, (yield* waitItem).observed, (yield* target).reason, world.calls], [["t1"], "達成できない", "見張らない", 0]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.drop) + "：まだ見張りのない、外したアカウントの対象を待つ Action Item にも、確かめずに達成できないと知らせる", () =>
    Effect.gen(function* () {
      yield* connect;
      yield* (yield* AccountService).remove("github-work");
      yield* seed([waitMerge]);
      const changed = yield* (yield* WatchService).runOnce();
      assert.deepStrictEqual([changed, (yield* waitItem).observed, world.calls], [["t1"], "達成できない", 0]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.drop) + "：アカウントを外したのと同じ回に増えた待つ Action Item にも、達成できないと知らせる", () =>
    Effect.gen(function* () {
      yield* connect;
      yield* seed([waitMerge]);
      const watch = yield* WatchService;
      yield* watch.runOnce();
      yield* seed([waitMerge], "t2");
      yield* (yield* AccountService).remove("github-work");
      const changed = yield* watch.runOnce();
      assert.deepStrictEqual([[...changed].sort(), (yield* waitItemOf("t1")).observed, (yield* waitItemOf("t2")).observed, world.calls], [["t1", "t2"], "達成できない", "達成できない", 1]);
    }).pipe(Effect.provide(layer)));
});
