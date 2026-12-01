import { Effect, Schema } from "effect";
import type { PriceTable } from "../llm/shared/pricing.js";

export { CostBasis, costOf, Price, PriceTable } from "../llm/shared/pricing.js";

export class PriceUnknownError extends Schema.TaggedError<PriceUnknownError>()("PriceUnknownError", {
  role: Schema.Literals(["Decisions", "Generation"]),
  model: Schema.String,
}) {}

/** 呼ぶ前に単価を決める。単価が分からないまま呼ぶと、費用を記録できない呼び出しが出るため */
export const priceFor = Effect.fnUntraced(function* (table: PriceTable, role: "Decisions" | "Generation", model: string) {
  const price = table[role][model];
  if (price === undefined) return yield* new PriceUnknownError({ role, model });
  return price;
});
