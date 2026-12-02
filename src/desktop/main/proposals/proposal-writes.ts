import { Context, Effect, Layer, Option, Semaphore } from "effect";

/**
 * 提案への書き込みを 1 つずつにする（振り分けと、起動したときの見直し案の片付けが、同じ提案を読んでから書くので、重なると片方の書き込みが消える）。
 * 振り分け・片付けが同じものを使うように、1 つだけ作って core に入れる（TaskBusy と同じ）
 */
export class ProposalWrites extends Context.Service<ProposalWrites, { readonly exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> }>()("live-todo/desktop/ProposalWrites") {
  static readonly layer = Layer.effect(
    ProposalWrites,
    Effect.map(Semaphore.make(1), (semaphore) => ProposalWrites.of({ exclusive: (effect) => semaphore.withPermits(1)(effect) })),
  );
}

/** 層を渡されていなければ、その場で作る（振り分けと片付けを同時に動かさないテストのため。アプリは core の 1 つを使う） */
export const proposalWritesOrOwn = Effect.gen(function* () {
  const found = yield* Effect.serviceOption(ProposalWrites);
  if (Option.isSome(found)) return found.value;
  const semaphore = yield* Semaphore.make(1);
  return ProposalWrites.of({ exclusive: (effect) => semaphore.withPermits(1)(effect) });
});
