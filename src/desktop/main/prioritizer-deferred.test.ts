import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { blocksOthersQuestion, priorityLevelQuestion } from "../../llm/decision/questions/index.js";
import { capture } from "../../domain/source-item/source-item.js";
import { decisionsTest, probability } from "../../llm/decision/test-double.js";
import { AiUnreachableError } from "../../llm/shared/errors.js";
import { attachFact, create, setDue, type Task } from "../../domain/task/task.js";
import { StoreDatabase } from "../../store/database.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { TaskStore } from "../../store/task-store.js";
import * as Spec from "../../../specs/prioritization.spec.ts";
import { AiServices } from "./ai/ai-services.js";
import { Calendar, Prioritizer } from "./prioritizer.js";

const user = { kind: "user" } as const;
const base = Layer.mergeAll(PrioritizationStore.layer, TaskStore.layer, SourceItemStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const deferredWith = (script: Parameters<typeof decisionsTest>[0]) => {
  const fake = decisionsTest(script);
  return {
    fake,
    layer: Prioritizer.deferred.pipe(
      Layer.provideMerge(base),
      Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })),
      Layer.provide(AiServices.fromContext.pipe(Layer.provide(fake.layer))),
    ),
  };
};

const tenDays = () => ({ now: probability(0.05), today: probability(0.05), within3: probability(0.05), within10: probability(0.9), within30: probability(0.95) });
/** 答えを返す前に止める Decisions の答え（止めている間に、ほかの操作が待たされないかを見るため） */
const gated = <A>(answer: () => A) => {
  const reached = Deferred.makeUnsafe<void>();
  const gate = Deferred.makeUnsafe<void>();
  const ask = () =>
    Effect.gen(function* () {
      yield* Deferred.succeed(reached, undefined);
      yield* Deferred.await(gate);
      return answer();
    });
  return { ask, reached: Deferred.await(reached), open: Deferred.succeed(gate, undefined) };
};

const saved = (task: Task) =>
  Effect.gen(function* () {
    yield* (yield* TaskStore).save(task);
    return task;
  });
const newTask = (due: string | null) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const task = yield* create({ id: "t1", title: "請求書を送る", actor: user, origin: "手で足した" });
    return yield* saved(due === null ? task : yield* setDue(task, user, { text: due, earliest: due, latest: due, precision: "日" }));
  });
const prioritizationOf = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* PrioritizationStore).find("t1"));
});
const storedTask = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});
/** Task の lock の中で決め直す（画面の操作と同じ呼び方） */
const refreshInLock = Effect.gen(function* () {
  const prioritizer = yield* Prioritizer;
  return yield* (yield* TaskStore).update("t1", prioritizer.refresh);
});

describe("Prioritizer.deferred（Decisions の判定を、操作の応答の外で後から当てる）", () => {
  it.effect(specOf(Spec.basisChanged) + "（Decisions の答えを待たずに返し、決め直す間は未判定のまま置く）", () => {
    const level = gated(tenDays);
    const { layer } = deferredWith({ [priorityLevelQuestion.purpose]: level.ask });
    return Effect.gen(function* () {
      yield* newTask(null);
      yield* refreshInLock;
      yield* level.reached;
      assert.strictEqual((yield* prioritizationOf).status, "未判定");
      yield* level.open;
      yield* (yield* Prioritizer).whenIdle;
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.judge) + "（後から返った答えでラベルを決め、Task の出来事に残し、決めたことを知らせる）", () => {
    const { layer } = deferredWith({ [priorityLevelQuestion.purpose]: tenDays });
    return Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const judged: string[] = [];
      yield* prioritizer.onJudged((taskId) => judged.push(taskId));
      yield* newTask(null);
      yield* refreshInLock;
      yield* prioritizer.whenIdle;
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "10 日以内", reason: "判定した" });
      assert.deepStrictEqual((yield* storedTask).history.at(-1)?.changes, [{ field: "優先度", before: null, after: "10 日以内", target: null }]);
      assert.deepStrictEqual(judged, ["t1"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("Decisions の答えを待つ間、Task の lock を握らない（ほかの操作を待たせない）", () => {
    const level = gated(tenDays);
    const { layer } = deferredWith({ [priorityLevelQuestion.purpose]: level.ask });
    return Effect.gen(function* () {
      yield* newTask(null);
      yield* refreshInLock;
      yield* level.reached;
      // 答えが返る前に、同じ Task の lock を取って保存できる
      yield* (yield* TaskStore).update("t1", (task) => Effect.succeed({ ...task, title: "請求書を送り直す" }));
      assert.strictEqual((yield* storedTask).title, "請求書を送り直す");
      yield* level.open;
      yield* (yield* Prioritizer).whenIdle;
      assert.strictEqual((yield* storedTask).title, "請求書を送り直す");
    }).pipe(Effect.provide(layer));
  });

  it.effect("規則で決まるものは、その場で決める（Decisions を呼ばない）", () => {
    const { fake, layer } = deferredWith({});
    return Effect.gen(function* () {
      yield* newTask("2026-11-30T03:00:00.000Z");
      const updated = yield* refreshInLock;
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 2 日" });
      assert.deepStrictEqual(Option.getOrThrow(updated).history.at(-1)?.changes, [{ field: "優先度", before: null, after: "3 日以内", target: null }]);
      yield* (yield* Prioritizer).whenIdle;
      assert.deepStrictEqual(fake.calls, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.judge, "判定に渡した材料が今のものと同じときだけ（判定の間に材料が変わったら、答えを捨てて判定し直す）") + "（答えを待つ間に期日が付いたら、古い材料での答えを当てない）", () => {
    const level = gated(tenDays);
    const { layer } = deferredWith({ [priorityLevelQuestion.purpose]: level.ask });
    return Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* newTask(null);
      yield* refreshInLock;
      yield* level.reached;
      yield* saved(yield* setDue(task, user, { text: "11/30", earliest: "2026-11-30T03:00:00.000Z", latest: "2026-11-30T03:00:00.000Z", precision: "日" }));
      yield* refreshInLock;
      yield* level.open;
      yield* prioritizer.whenIdle;
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 2 日" });
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.judge) + "（後から聞いても AI に届かなければ、低い優先度ではなくラベル未定にする。fail closed）", () => {
    const { layer } = deferredWith({
      [priorityLevelQuestion.purpose]: () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: priorityLevelQuestion.purpose, reason: "Network" })),
    });
    return Effect.gen(function* () {
      yield* newTask(null);
      yield* refreshInLock;
      yield* (yield* Prioritizer).whenIdle;
      assert.strictEqual((yield* prioritizationOf).status, "ラベル未定");
    }).pipe(Effect.provide(layer));
  });

  it.effect("他の人を止めているかも後から聞き、答えを Task に持たせてから優先度を決める", () => {
    const { fake, layer } = deferredWith({
      [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.9) }),
      "priority.blocking-now": () => ({ now: probability(0.1) }),
    });
    return Effect.gen(function* () {
      const task = yield* newTask(null);
      const item = yield* capture({ id: "s1", uri: "github://me@github.com/acme/app/pull/1", url: null, stream: "通知", snapshot: { title: "Fix login", author: "alice", fact: { trusted: [], body: "見てください" }, sourceUpdatedAt: null } }, { kind: "sync" });
      yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: "s1" });
      yield* saved(yield* attachFact(task, { kind: "agent" }, "s1"));
      yield* refreshInLock;
      yield* (yield* Prioritizer).whenIdle;
      assert.strictEqual((yield* storedTask).blocksOthers, true);
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "今日中", reason: "他の人を止めている" });
      // 同じ材料で二度聞かない（後から聞いた答えを、lock の中で当てるときに使い回す）
      assert.deepStrictEqual(fake.calls.map((call) => call.purpose), [blocksOthersQuestion.purpose, "priority.blocking-now"]);
    }).pipe(Effect.provide(layer));
  });
});
