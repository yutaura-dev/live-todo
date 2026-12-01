import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { TaskBusy } from "./task-busy.js";

const snapshot = Effect.gen(function* () {
  return Object.fromEntries(yield* (yield* TaskBusy).current);
});

/** gate を開けるまで終わらない処理を、kind で taskIds について走らせる */
const holding = (taskIds: ReadonlyArray<string>, kind: "振り分け" | "計画") =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const fiber = yield* Effect.forkChild((yield* TaskBusy).during(taskIds, kind, Deferred.await(gate)));
    yield* Effect.yieldNow;
    return { release: Deferred.succeed(gate, undefined).pipe(Effect.andThen(Fiber.join(fiber))) };
  });

describe("TaskBusy（アプリが AI で処理している Task）", () => {
  it.effect("処理している間だけ、その Task を処理中にする", () =>
    Effect.gen(function* () {
      const running = yield* holding(["t1", "t2"], "計画");
      const during = yield* snapshot;
      yield* running.release;
      assert.deepStrictEqual([during, yield* snapshot], [{ t1: "計画", t2: "計画" }, {}]);
    }).pipe(Effect.provide(TaskBusy.layer)));

  it.effect("処理が失敗しても、処理中から外す", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit((yield* TaskBusy).during(["t1"], "振り分け", Effect.fail("届かない")));
      assert.deepStrictEqual([Exit.isFailure(exit), yield* snapshot], [true, {}]);
    }).pipe(Effect.provide(TaskBusy.layer)));

  it.effect("同じ Task を 2 つの処理が使っていたら、両方が終わるまで処理中のまま。計画を振り分けより先に見せる", () =>
    Effect.gen(function* () {
      const routing = yield* holding(["t1"], "振り分け");
      const planning = yield* holding(["t1"], "計画");
      const both = yield* snapshot;
      yield* planning.release;
      const routingOnly = yield* snapshot;
      yield* routing.release;
      assert.deepStrictEqual([both, routingOnly, yield* snapshot], [{ t1: "計画" }, { t1: "振り分け" }, {}]);
    }).pipe(Effect.provide(TaskBusy.layer)));

  it.effect("処理の途中で分かった Task も処理中にでき、処理が終わったら外す（振り分けは、紐づけ先が決まってから処理中にする）", () =>
    Effect.gen(function* () {
      const busy = yield* TaskBusy;
      const seen: Array<Record<string, string>> = [];
      yield* busy.track("振り分け", (mark) =>
        Effect.gen(function* () {
          seen.push(yield* snapshot);
          yield* mark(["t1"]);
          yield* mark(["t1"]);
          seen.push(yield* snapshot);
        }),
      );
      assert.deepStrictEqual([...seen, yield* snapshot], [{}, { t1: "振り分け" }, {}]);
    }).pipe(Effect.provide(TaskBusy.layer)));

  it.effect("処理中が変わるたびに知らせる（画面が読み直せるように）", () =>
    Effect.gen(function* () {
      const busy = yield* TaskBusy;
      let calls = 0;
      yield* busy.onChanged(() => calls++);
      yield* busy.during(["t1"], "計画", Effect.void);
      yield* busy.during([], "計画", Effect.void);
      assert.strictEqual(calls, 2);
    }).pipe(Effect.provide(TaskBusy.layer)));
});
