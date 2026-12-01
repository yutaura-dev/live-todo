import { Context, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { type BusyKind, busyDuring, TaskBusy } from "./task-busy.js";

/**
 * 画面の操作のあとに、AI に頼む処理を後から行い、その間は Task を処理中にする（task.spec: 画面の操作は AI の答えを待たない）。
 * effect は失敗しないものを渡す（できなかったことは、呼ぶ側が noteAiFailed で今の状況に書く）
 */
export class Later extends Context.Service<
  Later,
  {
    run(taskIds: ReadonlyArray<string>, kind: BusyKind, effect: Effect.Effect<void>): Effect.Effect<void>;
    /** 後から行った処理が終わったら（落ちても）、処理した Task を渡して呼ぶ（できた計画の自動の作業を始める・要らなくなった作業をやめるため） */
    onSettled(listener: (taskIds: ReadonlyArray<string>) => Effect.Effect<void>): Effect.Effect<void>;
    /** 後から行っている処理が、すべて終わるまで待つ（テストと、終わるのを待ちたい呼び出し元のため） */
    readonly whenIdle: Effect.Effect<void>;
  }
>()("live-todo/desktop/Later") {
  /** 画面から使う組み立て */
  static readonly forked = Layer.effect(
    Later,
    Effect.gen(function* () {
      const during = busyDuring(yield* Effect.serviceOption(TaskBusy));
      const fibers = new Set<Fiber.Fiber<void>>();
      const listeners: Array<(taskIds: ReadonlyArray<string>) => Effect.Effect<void>> = [];
      const settle = (taskIds: ReadonlyArray<string>) =>
        Effect.forEach(listeners, (listener) => listener(taskIds).pipe(Effect.catchCause((cause) => Effect.logWarning("後から行った処理の後始末ができなかった").pipe(Effect.annotateLogs({ cause: String(cause) })))), { discard: true });
      const run = (taskIds: ReadonlyArray<string>, kind: BusyKind, effect: Effect.Effect<void>) =>
        Effect.gen(function* () {
          // 処理中の印を付けてから返す（返した直後に読み直した画面に、処理中が出るように）
          const marked = yield* Deferred.make<void>();
          const holder: { fiber?: Fiber.Fiber<void> } = {};
          const body = during(taskIds, kind, Effect.andThen(Deferred.succeed(marked, undefined), effect)).pipe(
            Effect.catchCause((cause) => Effect.logWarning("後から行う処理が落ちた").pipe(Effect.annotateLogs({ taskIds: taskIds.join(","), cause: String(cause) }))),
            Effect.andThen(Effect.suspend(() => settle(taskIds))),
            Effect.ensuring(Effect.sync(() => void (holder.fiber && fibers.delete(holder.fiber)))),
          );
          const fiber = yield* Effect.forkDetach(body);
          holder.fiber = fiber;
          fibers.add(fiber);
          yield* Deferred.await(marked);
        });
      const whenIdle: Effect.Effect<void> = Effect.gen(function* () {
        while (fibers.size > 0) yield* Fiber.awaitAll([...fibers]);
      });
      return Later.of({ run, whenIdle, onSettled: (listener) => Effect.sync(() => void listeners.push(listener)) });
    }),
  );

  /** その場で行い、終わってから返す（結果をすぐ確かめたいテスト・組み立てのため） */
  static readonly inline = Layer.effect(
    Later,
    Effect.gen(function* () {
      const during = busyDuring(yield* Effect.serviceOption(TaskBusy));
      // その場で行うので、後始末は呼ぶ側（操作の応答）がもう行っている
      return Later.of({ run: (taskIds, kind, effect) => during(taskIds, kind, effect), whenIdle: Effect.void, onSettled: () => Effect.void });
    }),
  );
}

/** Later がない組み立て（テストなど）では、その場で行う */
export const laterOf = (later: Option.Option<Later["Service"]>, busy: ReturnType<typeof busyDuring>): Later["Service"] =>
  Option.isSome(later) ? later.value : { run: (taskIds, kind, effect) => busy(taskIds, kind, effect), whenIdle: Effect.void, onSettled: () => Effect.void };
