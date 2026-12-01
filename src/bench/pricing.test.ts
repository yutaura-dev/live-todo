import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { approvedPrices } from "./prices.js";
import { costOf, priceFor } from "./pricing.js";

const price = { inputUsdPerMTok: 0.4, cachedInputUsdPerMTok: 0.04, cacheWrite30mUsdPerMTok: 0.5, cacheWrite12hUsdPerMTok: 1, outputUsdPerMTok: 1.6 };
const decisionsPrice = { inputUsdPerMTok: 0.1, cachedInputUsdPerMTok: 0.01, cacheWrite30mUsdPerMTok: 0.125, cacheWrite12hUsdPerMTok: 0.25, outputUsdPerMTok: 0 };
const table = { Decisions: { "gpt-6-luna": decisionsPrice }, Generation: { "gpt-6-luna": price } };

describe("費用の計算", () => {
  it("キャッシュの内訳が分かれば、それぞれの単価で数える（書き込みは 30 分・12 時間のどちらか分からないので高い方）", () => {
    const cost = costOf({ inputTokens: 3000, outputTokens: 10, cacheReadTokens: 2000, cacheWriteTokens: 500 }, price);

    // 500 × 0.4 + 2000 × 0.04 + 500 × 1 + 10 × 1.6 = 796（100 万トークンあたり）
    assert.strictEqual(cost.basis, "内訳まで");
    assert.closeTo(cost.usd ?? Number.NaN, 0.000796, 1e-12);
  });

  it("キャッシュの内訳が分からなければ、入力をすべてキャッシュなしの単価で数え、概算と記す", () => {
    const cost = costOf({ inputTokens: 2000, outputTokens: 10, cacheReadTokens: null, cacheWriteTokens: null }, price);

    assert.strictEqual(cost.basis, "キャッシュの内訳なし");
    assert.closeTo(cost.usd ?? Number.NaN, 0.000816, 1e-12);
  });

  it("キャッシュに書いた分だけ分からないときも概算にする（書き込みは入力より高く、0 と見なすと少なく出るため）", () => {
    const cost = costOf({ inputTokens: 2000, outputTokens: 10, cacheReadTokens: 1024, cacheWriteTokens: null }, price);

    assert.strictEqual(cost.basis, "キャッシュの内訳なし");
  });

  it("トークン数が分からなければ、0 ではなく分からない（null）にする", () => {
    assert.isNull(costOf({ inputTokens: 2000, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null }, price).usd);
  });
});

describe("単価表", () => {
  it.effect("同じモデルでも、役割（Decisions・Generation）ごとの単価を返す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* priceFor(table, "Decisions", "gpt-6-luna"), decisionsPrice);
      assert.deepStrictEqual(yield* priceFor(table, "Generation", "gpt-6-luna"), price);
    }));

  it.effect("単価表にないモデルは PriceUnknownError にする（費用を記録できないまま呼ばないため）", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(priceFor(table, "Generation", "unknown-model"));

      assert.deepStrictEqual({ tag: error._tag, role: error.role, model: error.model }, { tag: "PriceUnknownError", role: "Generation", model: "unknown-model" });
    }));
});

describe("使ってよいモデル", () => {
  it("Decisions は gpt-6-luna とアプリの Decisions の Decision-1.1、Generation は gpt-6-luna だけ（ほかのモデルは、ユーザーが使ってよいと決めてから足す）", () => {
    assert.deepStrictEqual({ Decisions: Object.keys(approvedPrices.Decisions), Generation: Object.keys(approvedPrices.Generation) }, {
      Decisions: ["gpt-6-luna", "Decision-1.1"],
      Generation: ["gpt-6-luna"],
    });
  });

  it.effect("gpt-6.1-terra は単価表になく、ハーネスで呼べない", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(priceFor(approvedPrices, "Generation", "gpt-6.1-terra"));

      assert.strictEqual(error._tag, "PriceUnknownError");
    }));
});
