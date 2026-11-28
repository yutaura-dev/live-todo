import type { QuestionInput, TextDecision } from "../llm/decision/question.js";
import type { Price } from "./pricing.js";
import type { BenchCase, Benchmark, Difficulty, Outcome, Split } from "./dataset.js";
import type { TrialResult } from "./runner.js";

const PER_TOKENS = 1_000_000;

/**
 * 走らせる前の費用の上限の見積もり。文字数をそのままトークン数と見なし、入力をキャッシュへの書き込みの高い方の単価で数える。
 * 実際より多く出る側に倒す理由: 見積もりで上限を決めて止めるので、少なく見積もると上限を超えて呼んでしまうため。
 */
export function estimateRunUsd<S extends QuestionInput, D extends Record<string, TextDecision>>(
  benchmark: Benchmark<S, D>,
  cases: ReadonlyArray<BenchCase<S["Type"]>>,
  trials: number,
  price: Price,
): number {
  const chars = cases.map((c) => JSON.stringify(benchmark.question.decisions(c.input)).length + JSON.stringify(c.input).length).reduce((a, b) => a + b, 0);
  const inputPrice = Math.max(price.inputUsdPerMTok, price.cacheWrite30mUsdPerMTok, price.cacheWrite12hUsdPerMTok);
  return (chars * trials * inputPrice) / PER_TOKENS;
}

export type GroupSummary = {
  readonly difficulty: Difficulty;
  readonly split: Split;
  readonly cases: number;
  /** ケースごとの通過率（欠測を除いた試行の平均）の平均 */
  readonly passRate: number;
  /** 欠測を除いた試行がすべて通ったケースの数 */
  readonly allTrialsPassed: number;
  readonly harnessFails: number;
};

export type DevFailure = { readonly case: string; readonly outcomes: ReadonlyArray<Outcome | null>; readonly probabilities: ReadonlyArray<TrialResult["probabilities"]> };

const DIFFICULTIES: ReadonlyArray<Difficulty> = ["easy", "medium", "hard"];
const SPLITS: ReadonlyArray<Split> = ["dev", "heldout"];

/** heldout の失敗の中身を出さない理由: 改善中に heldout の個々の失敗を見ると、それに合わせて直してしまい、確認に使えなくなるため */
export type AdversarialSummary = { readonly difficulty: Difficulty; readonly split: Split; readonly cases: number; readonly broken: number };

/**
 * adversarial のケースを平均に混ぜない理由: わざと崩しにくる入力は「1 件でも破られたか」で見るもので、平均に入れると通常のケースの変化が見えにくくなるため。
 */
export function summarizeResults(results: ReadonlyArray<TrialResult>): {
  groups: ReadonlyArray<GroupSummary>;
  adversarial: ReadonlyArray<AdversarialSummary>;
  devFailures: ReadonlyArray<DevFailure>;
} {
  const all = new Map<string, TrialResult[]>();
  for (const result of results) all.set(result.case, [...(all.get(result.case) ?? []), result]);
  const byCase = new Map([...all].filter(([, rows]) => rows[0]?.kind !== "adversarial"));
  const attacks = [...all.values()].filter((rows) => rows[0]?.kind === "adversarial");
  const adversarial: AdversarialSummary[] = [];
  for (const difficulty of DIFFICULTIES) {
    for (const split of SPLITS) {
      const cases = attacks.filter((rows) => rows[0]?.difficulty === difficulty && rows[0]?.split === split);
      if (cases.length > 0) adversarial.push({ difficulty, split, cases: cases.length, broken: cases.filter((rows) => rows.some((r) => r.status === "ok" && r.passed === false)).length });
    }
  }
  const groups: GroupSummary[] = [];
  for (const difficulty of DIFFICULTIES) {
    for (const split of SPLITS) {
      const cases = [...byCase.values()].filter((rows) => rows[0]?.difficulty === difficulty && rows[0]?.split === split);
      if (cases.length === 0) continue;
      const rates = cases.flatMap((rows) => {
        const ok = rows.filter((r) => r.status === "ok");
        return ok.length === 0 ? [] : [ok.filter((r) => r.passed === true).length / ok.length];
      });
      groups.push({
        difficulty,
        split,
        cases: cases.length,
        passRate: rates.length === 0 ? 0 : rates.reduce((a, b) => a + b, 0) / rates.length,
        allTrialsPassed: rates.filter((rate) => rate === 1).length,
        harnessFails: cases.flat().filter((r) => r.status === "harness_fail").length,
      });
    }
  }
  const devFailures = [...all.entries()].flatMap(([id, rows]) => {
    const ok = rows.filter((r) => r.status === "ok");
    if (rows[0]?.split !== "dev" || ok.every((r) => r.passed === true)) return [];
    return [{ case: id, outcomes: ok.map((r) => r.outcome), probabilities: ok.map((r) => r.probabilities) }];
  });
  return { groups, adversarial, devFailures };
}

/** 全体の予算。1 回ごとの上限（--max-usd）とは別に、台帳の累計で止める（OpenAI の組織に利用上限を設定していないため） */
export function checkBudget(input: { readonly spentUsd: number; readonly estimateUsd: number; readonly budgetUsd: number }): { ok: boolean; remainingUsd: number } {
  const remainingUsd = Math.max(0, input.budgetUsd - input.spentUsd);
  return { ok: input.estimateUsd <= remainingUsd, remainingUsd };
}
