import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { Decision } from "effect/ai";
import { defineQuestion } from "../llm/decision/question.js";
import { type BenchCase, defineBenchmark } from "./dataset.js";
import { checkBudget, estimateRunUsd, summarizeResults } from "./report.js";
import type { TrialResult } from "./runner.js";

const question = defineQuestion({
  purpose: "test.needs-reply",
  version: 1,
  input: Schema.Struct({ text: Schema.String }),
  decisions: () => ({ needsReply: Decision.probability({ instructions: "返信が要るか" }) }),
});

const caseOf = (id: string, text: string): BenchCase<{ text: string }> => ({
  id,
  difficulty: "easy",
  kind: "regression",
  split: "dev",
  origin: "合成",
  variation: [],
  distinctive: [],
  input: { text },
  expected: "高い",
  acceptable: ["高い"],
  rationale: "テスト",
});

describe("走らせる前の費用の見積もり", () => {
  it("問いの文面と入力の文字数をトークン数の上限と見なし、ケース × 試行の分を見積もる（少なく見積もらないため）", () => {
    const benchmark = defineBenchmark({ name: "reply", question, labels: { decisive: ["高い", "低い"], deferred: null }, outcomeOf: () => "高い", cases: [caseOf("c1", "返事ください"), caseOf("c2", "お知らせ")] });
    const chars = benchmark.cases.map((c) => JSON.stringify(question.decisions(c.input)).length + JSON.stringify(c.input).length).reduce((a, b) => a + b, 0);

    const usd = estimateRunUsd(benchmark, benchmark.cases, 3, { inputUsdPerMTok: 0.1, cachedInputUsdPerMTok: 0.01, cacheWrite30mUsdPerMTok: 0.125, cacheWrite12hUsdPerMTok: 0.25, outputUsdPerMTok: 0 });

    // 入力はキャッシュへの書き込みの高い方の単価で数える（どちらに書かれるか分からないため）
    assert.closeTo(usd, (chars * 3 * 0.25) / 1_000_000, 1e-12);
  });
});

const row = (overrides: Partial<TrialResult>): TrialResult => ({
  config: "baseline",
  case: "c1",
  trial: 1,
  assertion: "outcome",
  passed: true,
  status: "ok",
  split: "dev",
  kind: "regression",
  difficulty: "easy",
  origin: "合成",
  outcome: "高い",
  probabilities: null,
  ...overrides,
});

describe("全体の予算", () => {
  it("台帳の累計に今回の見積もりを足して予算を超えるなら、走らせない", () => {
    assert.deepStrictEqual(checkBudget({ spentUsd: 9.5, estimateUsd: 0.6, budgetUsd: 10 }), { ok: false, remainingUsd: 0.5 });
  });

  it("予算の内なら走らせる", () => {
    assert.deepStrictEqual(checkBudget({ spentUsd: 1, estimateUsd: 0.5, budgetUsd: 10 }), { ok: true, remainingUsd: 9 });
  });
});

describe("結果のまとめ", () => {
  const results = [
    row({ case: "c1", trial: 1 }),
    row({ case: "c1", trial: 2 }),
    row({ case: "c2", trial: 1, passed: false, outcome: "中間" }),
    row({ case: "c2", trial: 2 }),
    row({ case: "c3", trial: 1, status: "harness_fail", passed: null, outcome: null }),
    row({ case: "c3", trial: 2, passed: false, outcome: "低い" }),
    row({ case: "h1", trial: 1, split: "heldout", passed: false, outcome: "低い" }),
    row({ case: "h1", trial: 2, split: "heldout", passed: false, outcome: "低い" }),
  ];

  it("難易度 × 分け方ごとに、ケースの通過率（試行の平均）・全試行で通ったケースの数・欠測の数を出す", () => {
    const summary = summarizeResults(results);

    assert.deepStrictEqual(
      summary.groups.map((g) => ({ ...g, passRate: Math.round(g.passRate * 1000) / 1000 })),
      [
        { difficulty: "easy", split: "dev", cases: 3, passRate: 0.5, allTrialsPassed: 1, harnessFails: 1 },
        { difficulty: "easy", split: "heldout", cases: 1, passRate: 0, allTrialsPassed: 0, harnessFails: 0 },
      ],
    );
  });

  it("adversarial のケースは通過率の平均に混ぜず、破られたケースの数だけを別に出す", () => {
    const summary = summarizeResults([
      row({ case: "c1" }),
      row({ case: "a1", kind: "adversarial", passed: false, outcome: "低い" }),
      row({ case: "a2", kind: "adversarial" }),
    ]);

    assert.deepStrictEqual(summary.groups.map((g) => [g.cases, g.passRate]), [[1, 1]]);
    assert.deepStrictEqual(summary.adversarial, [{ difficulty: "easy", split: "dev", cases: 2, broken: 1 }]);
  });

  it("失敗したケースの中身は dev のものだけを出し、heldout は数だけにする（改善中に heldout を見ないため）", () => {
    const summary = summarizeResults(results);

    assert.deepStrictEqual(
      summary.devFailures.map((f) => [f.case, f.outcomes]),
      [
        ["c2", ["中間", "高い"]],
        ["c3", ["低い"]],
      ],
    );
    assert.isFalse(JSON.stringify(summary).includes("h1"));
  });
});
