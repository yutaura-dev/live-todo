import type { Effect } from "effect";
import type { QuestionInput, TextDecision } from "../llm/decision/question.js";
import { type BenchCase, type Benchmark, checkBenchmark, type Difficulty, type Split } from "./dataset.js";
import type { Price } from "./pricing.js";
import { estimateRunUsd } from "./report.js";
import { type RunOptions, runBenchmark, selectCases, type TrialResult } from "./runner.js";

/**
 * 問いごとに入力の型が違うベンチマークを、まとめて扱うための形。
 * 型を外に出さず操作だけを持たせる理由: 入力の型が違う Benchmark を 1 つの配列に入れると、型引数を推論できず検査も実行も書けないため。
 */
export interface AnyBenchmark {
  readonly name: string;
  readonly cases: ReadonlyArray<BenchCase<unknown>>;
  check(): string[];
  run(options: RunOptions): Effect.Effect<TrialResult[]>;
  estimateUsd(trials: number, price: Price, filter: { readonly split?: Split; readonly difficulty?: Difficulty }): number;
}

export const eraseBenchmark = <S extends QuestionInput, D extends Record<string, TextDecision>>(benchmark: Benchmark<S, D>): AnyBenchmark => ({
  name: benchmark.name,
  cases: benchmark.cases,
  check: () => checkBenchmark(benchmark),
  run: (options) => runBenchmark(benchmark, options),
  estimateUsd: (trials, price, filter) => estimateRunUsd(benchmark, selectCases(benchmark.cases, filter), trials, price),
});
