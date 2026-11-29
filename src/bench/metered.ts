import { DateTime, Effect, Layer } from "effect";
import { Decisions } from "../llm/decision/decisions.js";
import { Generation } from "../llm/generation/generation.js";
import type { AiRole, CallRecord } from "../llm/shared/record.js";
import { type CostEntry, CostLedger } from "./cost-ledger.js";
import { costOf, type Price } from "./pricing.js";

/** 単価は呼ぶ側で priceFor から引いて渡す（単価が分からないモデルでは、この層を作れないようにするため） */
export type MeterOptions = { readonly runId: string; readonly model: string; readonly price: Price };

type Called = { readonly role: AiRole; readonly purpose: string; readonly version: number };

const makeRecorder = Effect.gen(function* () {
  const ledger = yield* CostLedger;
  return (options: MeterOptions, called: Called, result: { outcome: CostEntry["outcome"]; record: CallRecord | null }) =>
    Effect.gen(function* () {
      const usage = result.record?.usage ?? { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
      const cost = result.outcome === "届いた" ? costOf(usage, options.price) : { usd: null, basis: null };
      yield* ledger.record({
        at: DateTime.formatIso(yield* DateTime.now),
        runId: options.runId,
        ...called,
        model: options.model,
        modelId: result.record?.modelId ?? null,
        outcome: result.outcome,
        usage,
        usd: cost.usd,
        basis: cost.basis,
      });
      // 台帳に書けなければ走らせるのをやめる（die）。エラーで返さない理由: Decisions・Generation の I/F は AiUnreachableError しか
      // 返さない約束で、呼ぶ側に「記録できなかったが続ける」道を作らないため
    }).pipe(Effect.orDie);
});

/** 呼ぶたびに費用を台帳に記録する Decisions。届かなかった呼び出しも記録する */
export const meteredDecisions = (options: MeterOptions) =>
  Layer.effect(
    Decisions,
    Effect.gen(function* () {
      const inner = yield* Decisions;
      const record = yield* makeRecorder;
      return Decisions.of({
        ask: (question, input) => {
          const called = { role: "Decisions" as const, purpose: question.purpose, version: question.version };
          return inner.ask(question, input).pipe(
            Effect.tap((result) => record(options, called, { outcome: "届いた", record: result.record })),
            Effect.tapError(() => record(options, called, { outcome: "届かなかった", record: null })),
          );
        },
      });
    }),
  );

/** 呼ぶたびに費用を台帳に記録する Generation。届かなかった呼び出しも記録する */
export const meteredGeneration = (options: MeterOptions) =>
  Layer.effect(
    Generation,
    Effect.gen(function* () {
      const inner = yield* Generation;
      const record = yield* makeRecorder;
      return Generation.of({
        write: (writing, input) => {
          const called = { role: "Generation" as const, purpose: writing.purpose, version: writing.version };
          return inner.write(writing, input).pipe(
            Effect.tap((result) => record(options, called, { outcome: "届いた", record: result.record })),
            Effect.tapError(() => record(options, called, { outcome: "届かなかった", record: null })),
          );
        },
      });
    }),
  );
