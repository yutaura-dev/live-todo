import { Effect, Layer } from "effect";
import { Decisions } from "../llm/decision/decisions.js";
import type { Generation } from "../llm/generation/generation.js";
import type { QuestionInput, TextDecision } from "../llm/decision/question.js";
import type { BenchCase, Benchmark, CaseKind, Difficulty, Outcome, Split } from "./dataset.js";

/** 1 ケース・1 試行の結果。eval-kit.ts compare が読む形（config・case・trial・assertion・passed・status・split）を含む */
export type TrialResult = {
  readonly config: string;
  readonly case: string;
  readonly trial: number;
  readonly assertion: "outcome";
  /** 欠測（harness_fail）のときは null */
  readonly passed: boolean | null;
  readonly status: "ok" | "harness_fail";
  readonly split: Split;
  readonly kind: CaseKind;
  readonly difficulty: Difficulty;
  readonly origin: "合成" | "実データ";
  readonly outcome: Outcome | null;
  readonly probabilities: Readonly<Record<string, Readonly<Record<string, number>>>> | null;
};

export type RunOptions = {
  readonly config: string;
  readonly trials: number;
  readonly split?: Split;
  readonly difficulty?: Difficulty;
  /** 実データ（匿名化したもの）か合成のケースだけを走らせる */
  readonly origin?: Origin;
  /** 同時に走らせるケースの数（既定は 1） */
  readonly concurrency?: number;
  /** 試行ごとの Decisions。試行の番号を渡す理由: キャッシュを試行ごとに分け、答えの揺れを測るため */
  readonly decisionsFor: (trial: number) => Layer.Layer<Decisions>;
  /** 決め方（decide）が Generation を使うベンチマークのときだけ要る */
  readonly generationFor?: (trial: number) => Layer.Layer<Generation>;
};

export type Origin = BenchCase<unknown>["origin"];
export type CaseFilter = { readonly split?: Split; readonly difficulty?: Difficulty; readonly origin?: Origin };

export const selectCases = <C extends { readonly split: Split; readonly difficulty: Difficulty; readonly origin: Origin }>(cases: ReadonlyArray<C>, filter: CaseFilter) =>
  cases.filter(
    (c) => (filter.split === undefined || c.split === filter.split) && (filter.difficulty === undefined || c.difficulty === filter.difficulty) && (filter.origin === undefined || c.origin === filter.origin),
  );

/**
 * ケース × 試行ごとに問いを聞き、アプリの振る舞いが通ったとする振る舞いに入っていれば通ったとする。答えなかったら「判断できなかった」で落ちる。
 * AI に届かなかった試行を落ちたとしない理由: 成果物（問い）の失敗ではなく実行環境の問題で、0 点にすると比較が歪むため。
 */
export const runBenchmark = Effect.fnUntraced(function* <S extends QuestionInput, D extends Record<string, TextDecision>>(benchmark: Benchmark<S, D>, options: RunOptions) {
  const cases = selectCases(benchmark.cases, options);
  const perCase = yield* Effect.forEach(cases, (c) => runCase(benchmark, c, options), { concurrency: options.concurrency ?? 1 });
  return perCase.flat();
});

const runCase = Effect.fnUntraced(function* <S extends QuestionInput, D extends Record<string, TextDecision>>(benchmark: Benchmark<S, D>, c: BenchCase<S["Type"]>, options: RunOptions) {
  const results: TrialResult[] = [];
  const base = { config: options.config, case: c.id, assertion: "outcome" as const, split: c.split, kind: c.kind, difficulty: c.difficulty, origin: c.origin };
  for (let trial = 1; trial <= options.trials; trial++) {
    if (benchmark.decide !== undefined) {
      const generation = options.generationFor;
      if (generation === undefined) return yield* Effect.die(new Error(`${benchmark.name} は Generation を使うので generationFor が要る`));
      const decided = yield* benchmark.decide(c.input).pipe(Effect.provide(Layer.merge(options.decisionsFor(trial), generation(trial))), Effect.result);
      if (decided._tag === "Failure") {
        results.push({ ...base, trial, passed: null, status: "harness_fail", outcome: null, probabilities: null });
        continue;
      }
      results.push({ ...base, trial, passed: decided.success !== "判断できなかった" && c.acceptable.includes(decided.success), status: "ok", outcome: decided.success, probabilities: null });
      continue;
    }
    const asked = yield* Effect.gen(function* () {
      return yield* (yield* Decisions).ask(benchmark.question, c.input);
    }).pipe(Effect.provide(options.decisionsFor(trial)), Effect.result);
    if (asked._tag === "Failure") {
      results.push({ ...base, trial, passed: null, status: "harness_fail", outcome: null, probabilities: null });
      continue;
    }
    const outcome = benchmark.outcomeOf(asked.success.answers);
    const probabilities = Object.fromEntries(
      Object.entries(asked.success.record.answers).flatMap(([key, answer]) => (answer._tag === "Answered" ? [[key, answer.probabilities]] : [])),
    );
    results.push({ ...base, trial, passed: outcome !== "判断できなかった" && c.acceptable.includes(outcome), status: "ok", outcome, probabilities });
  }
  return results;
});
