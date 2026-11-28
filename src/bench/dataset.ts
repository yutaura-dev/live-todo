import { Schema } from "effect";
import type { DecisionAnswers } from "../llm/decision/decisions.js";
import type { DecisionQuestion, QuestionInput, TextDecision } from "../llm/decision/question.js";
import type { Band } from "../llm/shared/band.js";

export type Difficulty = "easy" | "medium" | "hard";
/** target: 狙った失敗を起こす / trap: 直しすぎると落ちる / regression: 前から通る代表例 / adversarial: わざと崩しにくる入力（平均に混ぜない） */
export type CaseKind = "target" | "trap" | "regression" | "adversarial";
/** dev: 改善中に結果を見てよい / heldout: 段階の終わりの確認にだけ使い、改善中は見ない */
export type Split = "dev" | "heldout";
export type Outcome = Band | "判断できなかった";

export interface BenchCase<I> {
  readonly id: string;
  readonly difficulty: Difficulty;
  readonly kind: CaseKind;
  readonly split: Split;
  readonly origin: "合成" | "実データ";
  /** どんな変化をつけた例か（Source・言い回し・難しさの種類） */
  readonly variation: ReadonlyArray<string>;
  /** このケースに固有の言い回し。問いの文面に入っていたら過学習として検査で落とす */
  readonly distinctive: ReadonlyArray<string>;
  readonly input: I;
  readonly expected: "高い" | "低い";
  /** 通ったとする区分。easy・medium は正解だけ。hard で迷うのが正しい例だけ中間を足せる */
  readonly acceptable: ReadonlyArray<Band>;
  /** なぜその正解か（問いの文面を見ずに、事実だけから書く） */
  readonly rationale: string;
}

export interface Benchmark<S extends QuestionInput, D extends Record<string, TextDecision>> {
  readonly name: string;
  readonly question: DecisionQuestion<S, D>;
  /** 答えを、判断表が読む区分にする（アプリと同じ解釈の関数を使う） */
  readonly outcomeOf: (answers: DecisionAnswers<D>) => Outcome;
  readonly cases: ReadonlyArray<BenchCase<S["Type"]>>;
}

export const defineBenchmark = <S extends QuestionInput, D extends Record<string, TextDecision>>(benchmark: Benchmark<S, D>): Benchmark<S, D> => benchmark;

/** 入力のうち、送り主・URL はケースに固有なので、どのケースでも漏れの検査に入れる */
function identifiersIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(identifiersIn);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, v]) => ((key === "author" || key === "url") && typeof v === "string" && v !== "" ? [v] : identifiersIn(v)));
}

/** データの決まりに合わない点を返す（空なら問題なし） */
export function checkBenchmark<S extends QuestionInput, D extends Record<string, TextDecision>>(benchmark: Benchmark<S, D>): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const isInput = Schema.is(benchmark.question.input as unknown as Schema.Top);
  for (const c of benchmark.cases) {
    if (seen.has(c.id)) {
      problems.push(`${c.id}: ID が重複している`);
      continue;
    }
    seen.add(c.id);
    if (!c.acceptable.includes(c.expected)) problems.push(`${c.id}: 正解（${c.expected}）が許す区分に入っていない`);
    else if (c.difficulty !== "hard" && (c.acceptable.length !== 1 || c.acceptable[0] !== c.expected)) problems.push(`${c.id}: ${c.difficulty} では正解の区分だけを許す`);
    else if (c.difficulty === "hard" && c.acceptable.some((band) => band !== c.expected && band !== "中間")) problems.push(`${c.id}: hard で許せるのは正解の区分と中間だけ`);
    if (c.rationale.trim() === "") problems.push(`${c.id}: 正解の理由が空`);
    if (!isInput(c.input)) {
      problems.push(`${c.id}: 入力が問いの Schema に合わない`);
      continue;
    }
    const asked = JSON.stringify(benchmark.question.decisions(c.input));
    for (const word of [...c.distinctive, ...identifiersIn(c.input)]) {
      if (asked.includes(word)) problems.push(`${c.id}: ケースに固有の言葉「${word}」が問いの文面に入っている`);
    }
  }
  return problems;
}
