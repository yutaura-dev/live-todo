import { Effect, Schema } from "effect";
import type { Usage } from "../llm/shared/record.js";

/** 100 万トークンあたりの単価（USD）。値は provider の料金表を見て人が入れる（記憶や推測で埋めない） */
export const Price = Schema.Struct({
  inputUsdPerMTok: Schema.Number,
  cachedInputUsdPerMTok: Schema.Number,
  cacheWrite30mUsdPerMTok: Schema.Number,
  cacheWrite12hUsdPerMTok: Schema.Number,
  outputUsdPerMTok: Schema.Number,
});
export type Price = typeof Price.Type;

/** 役割で分ける理由: 同じモデルでも Decisions は出力が無料で、Generation と単価が違う */
const ModelPrices = Schema.Record(Schema.String, Price);
export const PriceTable = Schema.Struct({ Decisions: ModelPrices, Generation: ModelPrices });
export type PriceTable = typeof PriceTable.Type;

export class PriceUnknownError extends Schema.TaggedError<PriceUnknownError>()("PriceUnknownError", {
  role: Schema.Literals(["Decisions", "Generation"]),
  model: Schema.String,
}) {}

/** 費用をどこまで正しく出せたか。キャッシュの内訳なし: 入力をすべてキャッシュなしの単価で数えた概算 */
export const CostBasis = Schema.Literals(["内訳まで", "キャッシュの内訳なし"]);
export type CostBasis = typeof CostBasis.Type;

const PER_TOKENS = 1_000_000;

/**
 * トークン数が分からなければ usd は null。0 にすると、記録の上で費用がかからなかったように見えてしまうため。
 * キャッシュの内訳が片方でも分からなければ、入力をすべてキャッシュなしの単価で数える。書いた分だけを 0 と見なさない理由:
 * キャッシュへの書き込みはキャッシュなしの入力より高く、少なく見積もってしまうため。
 */
export function costOf(usage: Usage, price: Price): { usd: number | null; basis: CostBasis } {
  if (usage.inputTokens === null || usage.outputTokens === null) return { usd: null, basis: "キャッシュの内訳なし" };
  const output = usage.outputTokens * price.outputUsdPerMTok;
  if (usage.cacheReadTokens === null || usage.cacheWriteTokens === null) {
    return { usd: (usage.inputTokens * price.inputUsdPerMTok + output) / PER_TOKENS, basis: "キャッシュの内訳なし" };
  }
  // 書き込みを高い方の単価で数える理由: provider の usage は 30 分・12 時間のどちらに書いたかを分けて返さないため（少なく見積もらない側に倒す）
  const cacheWritePrice = Math.max(price.cacheWrite30mUsdPerMTok, price.cacheWrite12hUsdPerMTok);
  const uncached = usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens;
  const input = uncached * price.inputUsdPerMTok + usage.cacheReadTokens * price.cachedInputUsdPerMTok + usage.cacheWriteTokens * cacheWritePrice;
  return { usd: (input + output) / PER_TOKENS, basis: "内訳まで" };
}

/** 呼ぶ前に単価を決める。単価が分からないまま呼ぶと、費用を記録できない呼び出しが出るため */
export const priceFor = Effect.fnUntraced(function* (table: PriceTable, role: "Decisions" | "Generation", model: string) {
  const price = table[role][model];
  if (price === undefined) return yield* new PriceUnknownError({ role, model });
  return price;
});
