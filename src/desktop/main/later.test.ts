import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Layer } from "effect";
import { Later } from "./later.js";
import { TaskBusy } from "./task-busy.js";

const forked = Later.forked.pipe(Layer.provideMerge(TaskBusy.layer));

describe("Later（画面の操作のあとに、AI に頼む処理を後から行う）", () => {
  it.effect("処理が終わるのを待たずに返し、その間は Task を処理中にする", () => {
    const gate = Deferred.makeUnsafe<void>();
    return Effect.gen(function* () {
      const later = yield* Later;
      const busy = yield* TaskBusy;
      let done = false;
      yield* later.run(["t1"], "計画", Effect.gen(function* () {
        yield* Deferred.await(gate);
        done = true;
      }));
      assert.isFalse(done);
      assert.deepStrictEqual([...(yield* busy.current)], [["t1", "計画"]]);
      yield* Deferred.succeed(gate, undefined);
      yield* later.whenIdle;
      assert.isTrue(done);
      assert.deepStrictEqual([...(yield* busy.current)], []);
    }).pipe(Effect.provide(forked));
  });

  it.effect("処理が落ちても、処理中の印を外す（ほかの処理を止めない）", () =>
    Effect.gen(function* () {
      const later = yield* Later;
      yield* later.run(["t1"], "計画", Effect.die(new Error("想定外")));
      yield* later.whenIdle;
      assert.deepStrictEqual([...(yield* (yield* TaskBusy).current)], []);
    }).pipe(Effect.provide(forked)));

  it.effect("処理が終わったら、登録した後始末に、処理した Task を渡す（できた計画の自動の作業を始めるため）", () =>
    Effect.gen(function* () {
      const later = yield* Later;
      const settled: string[][] = [];
      yield* later.onSettled((taskIds) => Effect.sync(() => void settled.push([...taskIds])));
      yield* later.run(["t1", "t2"], "計画", Effect.void);
      yield* later.whenIdle;
      assert.deepStrictEqual(settled, [["t1", "t2"]]);
    }).pipe(Effect.provide(forked)));

  it.effect("処理が落ちても、後始末は呼ぶ", () =>
    Effect.gen(function* () {
      const later = yield* Later;
      const settled: string[][] = [];
      yield* later.onSettled((taskIds) => Effect.sync(() => void settled.push([...taskIds])));
      yield* later.run(["t1"], "計画", Effect.die(new Error("想定外")));
      yield* later.whenIdle;
      assert.deepStrictEqual(settled, [["t1"]]);
    }).pipe(Effect.provide(forked)));

  it.effect("その場で行う組み立て（inline）では、処理が終わってから返す", () =>
    Effect.gen(function* () {
      let done = false;
      yield* (yield* Later).run(["t1"], "計画", Effect.sync(() => void (done = true)));
      assert.isTrue(done);
    }).pipe(Effect.provide(Later.inline)));
});
