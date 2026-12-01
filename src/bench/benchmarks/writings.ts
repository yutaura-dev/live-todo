import type { Effect } from "effect";
import type { WritingInput, WritingOutput } from "../../llm/generation/writing.js";
import { extractWorkWriting, taskDraftWriting, proposalReasonWriting } from "../../llm/generation/writings/routing.js";
import { draftPlanInSteps, planWriting } from "../../llm/generation/writings/plan.js";
import { rewriteTaskWriting } from "../../llm/generation/writings/task.js";
import { pointDetailsWriting, recommendationReasonWriting } from "../../llm/generation/writings/decision-point.js";
import { recurringDraftWriting } from "../../llm/generation/writings/recurring.js";
import type { Difficulty, Split } from "../dataset.js";
import { checkGenBenchmark, defineGenBenchmark, type GenBenchmark, type GenCase, type GenRunOptions, runGenBenchmark } from "../generation.js";
import type { Price } from "../pricing.js";
import { selectCases, type TrialResult } from "../runner.js";
import { routingExtractWorkCases } from "../datasets/writings/routing-extract-work.js";
import { routingExtractWorkYouCases } from "../datasets/writings/routing-extract-work.you.js";
import { taskDraftYouCases } from "../datasets/writings/task-draft.you.js";
import { taskDraftCases } from "../datasets/writings/task-draft.js";
import { proposalReasonCases } from "../datasets/writings/proposal-reason.js";
import { planDraftCases } from "../datasets/writings/plan-draft.js";
import { taskRewriteCases } from "../datasets/writings/task-rewrite.js";
import { decisionPointPointDetailsCases } from "../datasets/writings/decision-point-point-details.js";
import { decisionPointRecommendationReasonCases } from "../datasets/writings/decision-point-recommendation-reason.js";
import { recurringDraftCases } from "../datasets/writings/recurring-draft.js";

/** 書き物のベンチマークを、入力の型を外に出さずにまとめて扱う形（AnyBenchmark と同じ理由） */
export interface AnyGenBenchmark {
  readonly name: string;
  readonly cases: ReadonlyArray<GenCase<unknown>>;
  check(): string[];
  run(options: GenRunOptions): Effect.Effect<TrialResult[]>;
  estimateUsd(trials: number, prices: { readonly generation: Price; readonly decisions: Price }, filter: { readonly split?: Split; readonly difficulty?: Difficulty }): number;
}

/** 出力を多めに 1,500 トークンと見なす（計画の木など長い出力があるため。少なく見積もらない側に倒す） */
const OUTPUT_TOKENS = 1500;
const PER_TOKENS = 1_000_000;

const erase = <I extends WritingInput, O extends WritingOutput>(benchmark: GenBenchmark<I, O>): AnyGenBenchmark => ({
  name: benchmark.name,
  cases: benchmark.cases,
  check: () => checkGenBenchmark(benchmark),
  run: (options) => runGenBenchmark(benchmark, options),
  estimateUsd: (trials, prices, filter) =>
    selectCases(benchmark.cases, filter).reduce((sum, c) => {
      const inputChars = benchmark.writing.instructions(c.input).length + JSON.stringify(c.input).length;
      // 何段かに分けて書く案は呼ぶ回数がわからないので、多めに 3 回と見なす
      const write = (benchmark.write === undefined ? 1 : 3) * inputChars * Math.max(prices.generation.inputUsdPerMTok, prices.generation.cacheWrite12hUsdPerMTok) + OUTPUT_TOKENS * prices.generation.outputUsdPerMTok * (benchmark.write === undefined ? 1 : 3);
      const judge = c.assertions.length * (inputChars + OUTPUT_TOKENS + 300) * Math.max(prices.decisions.inputUsdPerMTok, prices.decisions.cacheWrite12hUsdPerMTok);
      return sum + ((write + judge) * trials) / PER_TOKENS;
    }, 0),
});

export function writingBenchmarks(): ReadonlyArray<AnyGenBenchmark> {
  return [
    erase(defineGenBenchmark({ name: extractWorkWriting.purpose, writing: extractWorkWriting, cases: [...routingExtractWorkCases, ...routingExtractWorkYouCases] })),
    erase(defineGenBenchmark({ name: taskDraftWriting.purpose, writing: taskDraftWriting, cases: [...taskDraftCases, ...taskDraftYouCases] })),
    erase(defineGenBenchmark({ name: proposalReasonWriting.purpose, writing: proposalReasonWriting, cases: proposalReasonCases })),
    erase(defineGenBenchmark({ name: planWriting.purpose, writing: planWriting, cases: planDraftCases })),
    // 計画を 2 段（手順の一覧 → 木）で書く案。同じケース・同じ採点で plan.draft と比べる
    erase(defineGenBenchmark({ name: "plan.draft.steps", writing: planWriting, write: draftPlanInSteps, cases: planDraftCases })),
    erase(defineGenBenchmark({ name: rewriteTaskWriting.purpose, writing: rewriteTaskWriting, cases: taskRewriteCases })),
    erase(defineGenBenchmark({ name: pointDetailsWriting.purpose, writing: pointDetailsWriting, cases: decisionPointPointDetailsCases })),
    erase(defineGenBenchmark({ name: recommendationReasonWriting.purpose, writing: recommendationReasonWriting, cases: decisionPointRecommendationReasonCases })),
    erase(defineGenBenchmark({ name: recurringDraftWriting.purpose, writing: recurringDraftWriting, cases: recurringDraftCases })),
  ];
}
