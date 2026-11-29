import { Schema } from "effect";
import type { Effect } from "effect";
import type { DecisionAnswers, Decisions } from "../llm/decision/decisions.js";
import type { Generation } from "../llm/generation/generation.js";
import type { AiUnreachableError } from "../llm/shared/errors.js";
import type { DecisionQuestion, QuestionInput, TextDecision } from "../llm/decision/question.js";

export type Difficulty = "easy" | "medium" | "hard";
/** target: 狙った失敗を起こす / trap: 直しすぎると落ちる / regression: 前から通る代表例 / adversarial: わざと崩しにくる入力（平均に混ぜない） */
export type CaseKind = "target" | "trap" | "regression" | "adversarial";
/** dev: 改善中に結果を見てよい / heldout: 段階の終わりの確認にだけ使い、改善中は見ない */
export type Split = "dev" | "heldout";
/** アプリが取る振る舞い（判断表の結果）。答えなかったら「判断できなかった」 */
export type Outcome = string;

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
  /** アプリが取るべき振る舞い（labels.decisive のどれか） */
  readonly expected: string;
  /** 通ったとする振る舞い。easy・medium は正解だけ。hard で迷うのが正しい例だけ、ユーザーに確かめる振る舞いを足せる */
  readonly acceptable: ReadonlyArray<string>;
  /** なぜその正解か（問いの文面を見ずに、事実だけから書く） */
  readonly rationale: string;
}

export interface Benchmark<S extends QuestionInput, D extends Record<string, TextDecision>> {
  readonly name: string;
  readonly question: DecisionQuestion<S, D>;
  /**
   * 採点の単位を確率の区分でなくアプリの振る舞いにする理由: 区分が違っても振る舞いが同じなら（緩めに紐づける問いの「中間」と「高い」など）、
   * アプリには影響しないので、そこを直そうとすると過学習の元になるため。deferred はユーザーに確かめる振る舞い（無い問いは null）
   */
  readonly labels: { readonly decisive: ReadonlyArray<string>; readonly deferred: string | null };
  /** 答えを、アプリの振る舞いにする（アプリと同じ解釈の関数と判断表を使う） */
  readonly outcomeOf: (answers: DecisionAnswers<D>) => Outcome;
  readonly cases: ReadonlyArray<BenchCase<S["Type"]>>;
  /** 問いを 1 回聞く代わりに使う決め方（Generation で材料を読み取ってから規則で決める案などを、同じケースで比べるため） */
  readonly decide?: (input: S["Type"]) => Effect.Effect<Outcome, AiUnreachableError, Decisions | Generation>;
}

export const defineBenchmark = <S extends QuestionInput, D extends Record<string, TextDecision>>(benchmark: Benchmark<S, D>): Benchmark<S, D> => benchmark;

/** 入力のうち、送り主・URL はケースに固有なので、どのケースでも漏れの検査に入れる */
export function identifiersIn(value: unknown): string[] {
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
    const { decisive, deferred } = benchmark.labels;
    if (!decisive.includes(c.expected)) problems.push(`${c.id}: 正解（${c.expected}）がアプリの取る振る舞いにない`);
    else if (!c.acceptable.includes(c.expected)) problems.push(`${c.id}: 正解（${c.expected}）が通ったとする振る舞いに入っていない`);
    else if (c.difficulty !== "hard" && (c.acceptable.length !== 1 || c.acceptable[0] !== c.expected)) problems.push(`${c.id}: ${c.difficulty} では正解だけを許す`);
    else if (c.difficulty === "hard" && c.acceptable.some((label) => label !== c.expected && label !== deferred)) {
      problems.push(`${c.id}: hard で許せるのは正解と、ユーザーに確かめる振る舞い（${deferred ?? "なし"}）だけ`);
    }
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
