import type { PriceTable } from "./pricing.js";

/**
 * ベンチマークで使ってよいモデルの単価。ここにないモデルは priceFor が止めるので、ハーネスから呼べない。
 * モデルを足すのは、ユーザーが使ってよいと決めてから（gpt-6.1-terra などは、まだ使わない）。
 * 単価は 2026-11-29 に OpenAI の公式ページ（developers.openai.com の pricing と Decisions のガイド）で確かめた Standard の値。
 * Decision-1.1（Microsoft-Decision）は 2026-11-30 に Azure の公開の価格表（prices.azure.com の Retail Prices API、Microsoft Decision Models）で確かめた。
 * 100 万トークンあたり Global が 0.042・Data Zone が 0.046〜0.05 で、入力と出力を分けない 1 つのメーター。使っているデプロイ（Decision-1.1）はグローバル標準なので 0.042（2026-11-30 に Microsoft Foundry のデプロイの一覧で確かめた）。
 * キャッシュの割引は価格表にないので、キャッシュした入力も同じ単価で数える
 */
const DECISION_1_1 = { inputUsdPerMTok: 0.042, cachedInputUsdPerMTok: 0.042, cacheWrite30mUsdPerMTok: 0.042, cacheWrite12hUsdPerMTok: 0.042, outputUsdPerMTok: 0 } as const;
const GPT_6_LUNA_INPUT = { inputUsdPerMTok: 0.1, cachedInputUsdPerMTok: 0.01, cacheWrite30mUsdPerMTok: 0.125, cacheWrite12hUsdPerMTok: 0.25 } as const;

export const approvedPrices: PriceTable = {
  // Decisions は出力が課金されない
  Decisions: { "gpt-6-luna": { ...GPT_6_LUNA_INPUT, outputUsdPerMTok: 0 }, "Decision-1.1": DECISION_1_1 },
  Generation: { "gpt-6-luna": { ...GPT_6_LUNA_INPUT, outputUsdPerMTok: 0.5 } },
};
