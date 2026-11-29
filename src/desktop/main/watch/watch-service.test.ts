import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { fromDrafts, itemsOf, type Definition } from "../../../domain/plan/plan.js";
import { create, revisePlan } from "../../../domain/task/task.js";
import { priorityLevelQuestion } from "../../../llm/decision/questions/index.js";
import { decisionsTest } from "../../../llm/decision/test-double.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { unanswered } from "../../../llm/shared/answer.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Planner } from "../plan/planner.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { ConditionChecker, type ConditionVerdict } from "./condition-checker.js";
import { WatchService, watchTargets } from "./watch-service.js";

const PR = "github://me@github.com/acme/app/pull/42";
const world = { verdict: { verdict: "まだ", fingerprint: "open" } as ConditionVerdict, calls: 0 };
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
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const d = decisionsTest({ [priorityLevelQuestion.purpose]: () => ({ level: unanswered("Refused") }) });
  const ai = AiServices.fromContext.pipe(Layer.provide(Layer.merge(d.layer, generationTest({}).layer)));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  const base = Layer.mergeAll(prioritizer, sequentialIds("a")).pipe(Layer.provideMerge(stores));
  const planner = Planner.layer.pipe(Layer.provideMerge(base));
  return WatchService.layer.pipe(Layer.provideMerge(Layer.mergeAll(planner, checker)));
});

const waitMerge: Definition = { title: "merge を待つ", effort: "easy", due: null, completes: true, how: { type: "condition", subjectUri: PR, name: "github.merged", label: "PR #42 が merge される" } };
const human = (title: string): Definition => ({ title, effort: "easy", due: null, completes: false, how: { type: "human" } });

const seed = (items: ReadonlyArray<Definition>) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    let n = 0;
    const { plan } = fromDrafts({ type: "serial", items }, () => `a${++n}`);
    const task = yield* revisePlan(yield* create({ id: "t1", title: "PR #42 の merge を待つ", actor: { kind: "agent" }, origin: "事実から自動で作った" }), { kind: "agent" }, plan);
    yield* (yield* TaskStore).save(task);
  });
const reload = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});
const waitItem = Effect.map(reload, (task) => itemsOf(task.plan!).find((item) => item.definition.how.type === "condition")!);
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
