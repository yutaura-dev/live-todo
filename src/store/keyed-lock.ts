import { Effect, Semaphore } from "effect";

/**
 * キーごとに 1 本ずつ通す鍵（キーが違えば並んで動く）。読んでから保存するまでを、同じキーのほかの処理と重ねないために使う。
 * 鍵は入れ子にできない（同じキーの中で同じキーを取ると、自分を待って止まる）。
 */
export const makeKeyedLock = Effect.sync(() => {
  const locks = new Map<string, Semaphore.Semaphore>();
  return (key: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.suspend(() => {
        let lock = locks.get(key);
        if (lock === undefined) {
          lock = Semaphore.makeUnsafe(1);
          locks.set(key, lock);
        }
        return Semaphore.withPermits(lock, 1, effect);
      });
});
