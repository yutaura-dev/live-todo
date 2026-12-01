import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { type AiCostPeriod, AiUsage, type AiUsageUse, addCall, type CostSummary, oldestKeptDay, periodRange, summarizeCosts, usageKey } from "../../../domain/ai-usage/ai-usage.js";
import { APP_PRICES } from "../../../domain/ai-usage/prices.js";
import type { Usage } from "../../../llm/shared/record.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { Calendar } from "../prioritizer.js";

export const usageDocuments = documentsOf("ai-usage", Schema.Struct({ id: Schema.String, ...AiUsage.fields }));

export type UsageCall = { readonly use: AiUsageUse; readonly purpose: string; readonly platform: string; readonly model: string; readonly usage: Usage };

/**
 * AI の使用量（ai-usage.value）。Decisions と Generation を呼ぶたびに足し、設定の画面の「AI の費用」で期間ごとに読む。
 * 記録できなくても AI の呼び出しは止めない（費用は見せるためだけのもので、判定や Task を変えないため）
 */
export class AiUsageLog extends Context.Service<
  AiUsageLog,
  {
    record(call: UsageCall): Effect.Effect<void>;
    costs(period: AiCostPeriod): Effect.Effect<CostSummary>;
  }
>()("live-todo/desktop/AiUsageLog") {
  static readonly layer = Layer.effect(
    AiUsageLog,
    Effect.gen(function* () {
      const documents = yield* DocumentStore;
      const calendar = yield* Calendar;
      // 読んでから保存するまでを重ねない（振り分けは並べて呼ぶので、同じ行に同時に足すと回数を取りこぼす）
      const writes = yield* Semaphore.make(1);
      let prunedOn: string | null = null;
      const provide = Effect.provideService(DocumentStore, documents);

      const prune = (today: string) =>
        Effect.gen(function* () {
          const oldest = oldestKeptDay(today);
          for (const row of yield* usageDocuments.all()) if (row.day < oldest) yield* documents.remove("ai-usage", row.id);
          prunedOn = today;
        });

      const record = (call: UsageCall) =>
        Semaphore.withPermits(
          writes,
          1,
          Effect.gen(function* () {
            const day = yield* calendar.today;
            const id = usageKey({ day, ...call });
            const found = yield* usageDocuments.find(id);
            const { id: _id, ...current } = found._tag === "Some" ? found.value : { id };
            const next = addCall(found._tag === "Some" ? (current as AiUsage) : undefined, { day, ...call });
            yield* usageDocuments.save({ id, ...next });
            if (prunedOn !== day) yield* prune(day);
          }),
        ).pipe(
          provide,
          Effect.catchCause(() => Effect.logWarning("AI の使用量を記録できなかった")),
        );

      const costs = (period: AiCostPeriod) =>
        Effect.gen(function* () {
          const range = periodRange(period, yield* calendar.today);
          // 読めない行があれば die にする（黙って飛ばすと、費用が実際より小さく見えるため）
          return summarizeCosts(yield* usageDocuments.all().pipe(Effect.orDie), range, APP_PRICES);
        }).pipe(provide);

      return AiUsageLog.of({ record, costs });
    }),
  );

  /** 使用量を見ないテスト用。記録を捨て、費用は何も呼んでいないものとして返す */
  static readonly discard = Layer.succeed(
    AiUsageLog,
    AiUsageLog.of({ record: () => Effect.void, costs: (period) => Effect.succeed(summarizeCosts([], periodRange(period, "2026-01-01"), APP_PRICES)) }),
  );
}
