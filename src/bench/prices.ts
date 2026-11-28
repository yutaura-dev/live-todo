import type { PriceTable } from "./pricing.js";

/**
 * ベンチマークで使ってよいモデルの単価。ここにないモデルは priceFor が止めるので、ハーネスから呼べない。
 * モデルを足すのは、ユーザーが使ってよいと決めてから（gpt-6.1-terra などは、まだ使わない）。
 * 単価は 2026-11-29 に OpenAI の公式ページ（developers.openai.com の pricing と Decisions のガイド）で確かめた Standard の値。
 */
const GPT_6_LUNA_INPUT = { inputUsdPerMTok: 0.1, cachedInputUsdPerMTok: 0.01, cacheWrite30mUsdPerMTok: 0.125, cacheWrite12hUsdPerMTok: 0.25 } as const;

export const approvedPrices: PriceTable = {
  // Decisions は出力が課金されない
  Decisions: { "gpt-6-luna": { ...GPT_6_LUNA_INPUT, outputUsdPerMTok: 0 } },
  Generation: { "gpt-6-luna": { ...GPT_6_LUNA_INPUT, outputUsdPerMTok: 0.5 } },
};
