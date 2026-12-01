import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Schema } from "effect";
import * as UsageSpec from "../../../specs/ai-usage.value.ts";
import { AiUsage, addCall, periodRange, summarizeCosts } from "./ai-usage.js";
import { APP_PRICES } from "./prices.js";

const call = (overrides: Partial<Parameters<typeof addCall>[1]> = {}): Parameters<typeof addCall>[1] => ({
  day: "2026-12-01",
  use: "Generation",
  purpose: "plan.draft",
  platform: "anthropic",
  model: "claude-sonnet-5-5",
  usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 600, cacheWriteTokens: 100 },
  ...overrides,
});

describe("使用量を足す（ai-usage.value）", () => {
  it("同じ日・使い道・用途・モデルの呼び出しは、1 行に回数とトークン数を足す", () => {
    const first = addCall(undefined, call());
    const second = addCall(first, call({ usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } }));

    assert.deepStrictEqual(
      { calls: second.calls, input: second.inputTokens, output: second.outputTokens, read: second.cacheReadTokens, write: second.cacheWriteTokens },
      { calls: 2, input: 1500, output: 250, read: 600, write: 100 },
    );
  });

  it(specOf(UsageSpec, { invariant: "数えられなかった回数は、呼んだ回数を超えない" }), () => {
    const row = addCall(undefined, call({ usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null } }));

    assert.deepStrictEqual({ calls: row.calls, uncounted: row.uncountedCalls, input: row.inputTokens }, { calls: 1, uncounted: 1, input: 0 });
  });

  it(specOf(UsageSpec, { invariant: "キャッシュの分は、入力の合計を超えない" }), () => {
    // キャッシュの内訳を返さない provider の回は、入力をキャッシュなしとして足す（少なく見積もらない）
    const row = addCall(undefined, call({ usage: { inputTokens: 800, outputTokens: 10, cacheReadTokens: null, cacheWriteTokens: null } }));

    assert.deepStrictEqual({ input: row.inputTokens, read: row.cacheReadTokens, write: row.cacheWriteTokens }, { input: 800, read: 0, write: 0 });
  });

  it(specOf(UsageSpec, { invariant: "数は 0 以上の整数" }), () => {
    const decode = Schema.decodeUnknownExit(AiUsage);
    assert.isTrue(decode(UsageSpec.examples.valid.計画を書く)._tag === "Success");
    assert.isTrue(decode(UsageSpec.examples.invalid.トークン数が整数でない)._tag === "Failure");
  });
});

describe("期間", () => {
  it("今日・過去 7 日・今月・先月の、始めと終わりの日（どちらも含む）", () => {
    assert.deepStrictEqual(
      {
        今日: periodRange("今日", "2026-12-01"),
        "過去 7 日": periodRange("過去 7 日", "2026-12-01"),
        今月: periodRange("今月", "2026-12-01"),
        先月: periodRange("先月", "2026-12-01"),
        年をまたぐ先月: periodRange("先月", "2026-01-15"),
      },
      {
        今日: { from: "2026-12-01", to: "2026-12-01" },
        "過去 7 日": { from: "2026-11-25", to: "2026-12-01" },
        今月: { from: "2026-12-01", to: "2026-12-01" },
        先月: { from: "2026-11-01", to: "2026-11-30" },
        年をまたぐ先月: { from: "2025-12-01", to: "2025-12-31" },
      },
    );
  });
});

describe("費用のまとめ（ai-settings.spec の判断表）", () => {
  const range = { from: "2026-11-25", to: "2026-12-01" };

  it("単価表にあれば金額を出す（Generation の Sonnet 5.5: 入力 2・キャッシュ読み 0.1・書き込み 4・出力 10 ドル / 100 万トークン）", () => {
    const summary = summarizeCosts([addCall(undefined, call())], range, APP_PRICES);
    const row = summary.uses.find((use) => use.use === "Generation")!.rows[0]!;

    // 300 × 2 + 600 × 0.1 + 100 × 4 + 200 × 10 = 3060（100 万トークンあたり）
    assert.closeTo(row.usd ?? Number.NaN, 0.00306, 1e-12);
    assert.deepStrictEqual({ total: summary.excludesUnpriced }, { total: false });
    assert.closeTo(summary.totalUsd, 0.00306, 1e-12);
  });

  it("Azure OpenAI は OpenAI と同じ単価と見なし、デプロイメント名をモデルの名前として引く", () => {
    const azure = addCall(undefined, call({ use: "Decisions", purpose: "priority.level", platform: "azure-openai", model: "gpt-6-luna", usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null } }));
    const row = summarizeCosts([azure], range, APP_PRICES).uses.find((use) => use.use === "Decisions")!.rows[0]!;

    assert.closeTo(row.usd ?? Number.NaN, 0.1, 1e-12);
  });

  it("Generation の gpt-6-luna も単価表にある", () => {
    const luna = addCall(undefined, call({ platform: "openai", model: "gpt-6-luna", usage: { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 } }));

    assert.closeTo(summarizeCosts([luna], range, APP_PRICES).totalUsd, 0.6, 1e-12);
  });

  it("単価表にない名前は、0 にせず分からない（null）にし、合計から除いたことを添える", () => {
    const unknown = addCall(undefined, call({ platform: "azure-openai", model: "my-deploy" }));
    const known = addCall(undefined, call());
    const summary = summarizeCosts([unknown, known], range, APP_PRICES);
    const rows = summary.uses.find((use) => use.use === "Generation")!.rows;

    assert.deepStrictEqual(rows.map((row) => [row.model, row.usd === null]), [["claude-sonnet-5-5", false], ["my-deploy", true]]);
    assert.isTrue(summary.excludesUnpriced);
    assert.isTrue(summary.uses.find((use) => use.use === "Generation")!.excludesUnpriced);
    assert.closeTo(summary.totalUsd, 0.00306, 1e-12);
  });

  it("期間の外の日は数えず、日をまたいだ同じ用途・モデルは 1 行にまとめる", () => {
    const rows = [addCall(undefined, call({ day: "2026-11-24" })), addCall(undefined, call({ day: "2026-11-25" })), addCall(undefined, call({ day: "2026-12-01" }))];
    const generation = summarizeCosts(rows, range, APP_PRICES).uses.find((use) => use.use === "Generation")!;

    assert.deepStrictEqual(generation.rows.map((row) => row.calls), [2]);
    assert.strictEqual(generation.calls, 2);
  });

  it("Decisions と Generation は、呼んでいなくても並べる（Agent は数えない）", () => {
    assert.deepStrictEqual(summarizeCosts([], range, APP_PRICES).uses.map((use) => [use.use, use.rows.length, use.usd]), [["Decisions", 0, 0], ["Generation", 0, 0]]);
  });

  it("内訳は金額の大きい順（単価が分からないものは最後）", () => {
    const small = addCall(undefined, call({ purpose: "task.draft", usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }));
    const big = addCall(undefined, call({ purpose: "plan.draft" }));
    const unknown = addCall(undefined, call({ purpose: "task.rewrite", model: "unknown" }));
    const purposes = summarizeCosts([unknown, small, big], range, APP_PRICES).uses.find((use) => use.use === "Generation")!.rows.map((row) => row.purpose);

    assert.deepStrictEqual(purposes, ["plan.draft", "task.draft", "task.rewrite"]);
  });
});
