import type { PriceTable } from "../../llm/shared/pricing.js";

/**
 * アプリが「AI の費用」を数える単価（100 万トークンあたり、USD。Standard の値）。ベンチマークの単価表（src/bench/prices.ts）と分ける理由:
 * あちらは「ベンチマークで呼んでよいモデル」を決める表で、アプリでは AI 設定で選べるモデルを広く数えたいため。
 * 引くのはモデルの名前だけで、プラットフォームは見ない（Azure OpenAI は OpenAI と同じ単価と見なし、デプロイメント名をモデルの名前として引く）。
 * - gpt-6-luna・Decision-1.1: src/bench/prices.ts と同じ値（2026-11-29・30 に OpenAI と Azure の公式の価格表で確かめたもの）
 * - claude-*-5-5: 2026-12-01 に Anthropic の価格表（claude-api skill の 2026-11-03 の表）で確かめた。キャッシュの書き込みは 5 分が入力の 1.25 倍・1 時間が 2 倍
 *   Haiku 5.5 はプロンプトが 10 万トークン以下の単価（それを超えると入力 0.5・出力 2.5 になるが、1 回ごとの長さを持たないので分けない）。
 *   Haiku 5.5 のキャッシュ読みは、表にある「ほかのモデルは入力の 0.1 倍」で数えた
 * - gpt-5-mini: 2026-12-01 に OpenAI のモデルのページで確かめた。OpenAI はキャッシュへの書き込みに上乗せがないので、書き込みは入力と同じ単価
 */
const GPT_6_LUNA_INPUT = { inputUsdPerMTok: 0.1, cachedInputUsdPerMTok: 0.01, cacheWrite30mUsdPerMTok: 0.125, cacheWrite12hUsdPerMTok: 0.25 } as const;
const DECISION_1_1 = { inputUsdPerMTok: 0.042, cachedInputUsdPerMTok: 0.042, cacheWrite30mUsdPerMTok: 0.042, cacheWrite12hUsdPerMTok: 0.042, outputUsdPerMTok: 0 } as const;
const anthropic = (input: number, cacheRead: number, output: number) =>
  ({ inputUsdPerMTok: input, cachedInputUsdPerMTok: cacheRead, cacheWrite30mUsdPerMTok: input * 1.25, cacheWrite12hUsdPerMTok: input * 2, outputUsdPerMTok: output }) as const;

export const APP_PRICES: PriceTable = {
  // Decisions は出力が課金されない
  Decisions: { "gpt-6-luna": { ...GPT_6_LUNA_INPUT, outputUsdPerMTok: 0 }, "Decision-1.1": DECISION_1_1 },
  Generation: {
    "gpt-6-luna": { ...GPT_6_LUNA_INPUT, outputUsdPerMTok: 0.5 },
    "gpt-5-mini": { inputUsdPerMTok: 0.25, cachedInputUsdPerMTok: 0.025, cacheWrite30mUsdPerMTok: 0.25, cacheWrite12hUsdPerMTok: 0.25, outputUsdPerMTok: 2 },
    "claude-opus-5-5": anthropic(4, 0.2, 20),
    "claude-sonnet-5-5": anthropic(2, 0.1, 10),
    "claude-haiku-5-5": anthropic(0.1, 0.01, 0.5),
  },
};
