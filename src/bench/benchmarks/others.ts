import type { DecisionAnswers } from "../../llm/decision/decisions.js";
import { optionAspectAnswer, optionAspectsQuestion, interpretOptionAspects, interpretRecommendation, recommendationQuestion } from "../../llm/decision/questions/decision-point.js";
import { interpretEffort, itemEffortQuestion } from "../../llm/decision/questions/plan.js";
import { priorityLevelByRule } from "../../llm/priority-by-rule.js";
import { blockingNowQuestion, interpretBlockingNow, interpretPriorityLevel, priorityLevelQuestion } from "../../llm/decision/questions/priority.js";
import { arrivalImpactQuestion, blocksOthersBand, blocksOthersQuestion, detachNeedsReplanQuestion, interpretArrivalImpact, interpretDetach } from "../../llm/decision/questions/task.js";
import type { Aspect } from "../../llm/shared/vocabulary.js";
import { type AnyBenchmark, eraseBenchmark } from "../any-benchmark.js";
import type { RealCase } from "./routing.js";
import { defineBenchmark } from "../dataset.js";
import { arrivalImpactCases } from "../datasets/others/arrival-impact.js";
import { arrivalImpactNothingLeftCases } from "../datasets/others/arrival-impact.nothing-left.js";
import { detachNeedsReplanCases } from "../datasets/others/detach-needs-replan.js";
import { detachNeedsReplanHeldoutExtraCases } from "../datasets/others/detach-needs-replan.heldout-extra.js";
import { blocksOthersCases } from "../datasets/others/blocks-others.js";
import { priorityLevelCases } from "../datasets/others/priority-level.js";
import { blockingNowCases } from "../datasets/others/blocking-now.js";
import { optionAspectsCases } from "../datasets/others/option-aspects.js";
import { recommendationCases } from "../datasets/others/recommendation.js";
import { itemEffortCases } from "../datasets/others/item-effort.js";

// 答えからアプリの振る舞いへの対応は、task.spec・prioritization.spec・action-definition.value.ts の判断表に合わせる

export function arrivalImpactOutcome(answers: DecisionAnswers<ReturnType<typeof arrivalImpactQuestion.decisions>>): string {
  const impact = interpretArrivalImpact(answers);
  if (impact === "関係ない") return "何も変えない";
  if (impact === "やることがなくなった") return "もう要らなくなったとして終える";
  // また開いた・どちらとも言えない列の変化は、ユーザーに確かめてもらう（task.spec の判断表）
  if (impact === "列・終わり方が変わる") return "列が変わるかを確かめる";
  if (impact === "文章・計画が変わる") return "Generation が書く";
  return "今の状況に「確かめる」を書く";
}

export function detachOutcome(answers: DecisionAnswers<ReturnType<typeof detachNeedsReplanQuestion.decisions>>): string {
  const result = interpretDetach(answers);
  return result === "見直す" ? "計画を見直す" : result === "そのまま" ? "計画はそのまま" : "迷った";
}

export function blocksOthersOutcome(answers: DecisionAnswers<ReturnType<typeof blocksOthersQuestion.decisions>>): string {
  const band = blocksOthersBand(answers.blocksOthers);
  return band === "高い" ? "止めている" : band === "低い" ? "止めていない" : "迷った";
}

export const priorityLevelOutcome = (answers: DecisionAnswers<ReturnType<typeof priorityLevelQuestion.decisions>>): string => interpretPriorityLevel(answers);

export const blockingNowOutcome = (answers: DecisionAnswers<ReturnType<typeof blockingNowQuestion.decisions>>): string => interpretBlockingNow(answers.now);

/** 選択肢ごとに、観点が得るもの・失うもの・出さない（差がない）・判断できなかったのどれかを、選択肢の順に並べる（観点は 1 つにしたケースで使う） */
export function optionAspectsOutcome(answers: Readonly<Record<string, unknown>>, shape?: { readonly options: number; readonly aspects: ReadonlyArray<Aspect> }): string {
  const options = shape?.options ?? new Set(Object.keys(answers).filter((key) => key.startsWith("option")).map((key) => key.replace(/_aspect\d+_better$/, ""))).size;
  const aspects: ReadonlyArray<Aspect> = shape?.aspects ?? ["期日"];
  const result = interpretOptionAspects({ options: Array.from({ length: options }), aspects }, optionAspectAnswer(answers as Parameters<typeof optionAspectAnswer>[0]));
  return result
    .map((o, i) => {
      const aspect = aspects[0]!;
      const label = o.gains.some((p) => p.aspect === aspect) ? "得るもの" : o.costs.some((p) => p.aspect === aspect) ? "失うもの" : o.unclear.includes(aspect) ? "判断できなかった" : "出さない";
      return `${i}:${label}`;
    })
    .join(" / ");
}

export function recommendationOutcome(answers: DecisionAnswers<ReturnType<typeof recommendationQuestion.decisions>>): string {
  const index = interpretRecommendation(answers.recommendation);
  return index === null ? "勧めない" : `option${index}`;
}

export const itemEffortOutcome = (answers: DecisionAnswers<ReturnType<typeof itemEffortQuestion.decisions>>): string => interpretEffort(answers.effort);

const ASPECT_LABELS = ["得るもの", "失うもの", "出さない", "判断できなかった"];
const twoOptionLabels = ASPECT_LABELS.flatMap((a) => ASPECT_LABELS.map((b) => `0:${a} / 1:${b}`));

export function otherBenchmarks(options: { readonly real?: ReadonlyArray<RealCase> } = {}): ReadonlyArray<AnyBenchmark> {
  const real = (name: string) => (options.real ?? []).filter((r) => r.benchmark === name).map((r) => r.case as (typeof arrivalImpactCases)[number]);
  return [
    eraseBenchmark(
      defineBenchmark({
        name: arrivalImpactQuestion.purpose,
        question: arrivalImpactQuestion,
        labels: { decisive: ["何も変えない", "もう要らなくなったとして終える", "列が変わるかを確かめる", "Generation が書く"], deferred: "今の状況に「確かめる」を書く" },
        outcomeOf: arrivalImpactOutcome,
        cases: [...arrivalImpactCases, ...arrivalImpactNothingLeftCases, ...real(arrivalImpactQuestion.purpose)],
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: detachNeedsReplanQuestion.purpose,
        question: detachNeedsReplanQuestion,
        labels: { decisive: ["計画を見直す", "計画はそのまま"], deferred: "迷った" },
        outcomeOf: detachOutcome,
        cases: [...detachNeedsReplanCases, ...detachNeedsReplanHeldoutExtraCases],
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: blocksOthersQuestion.purpose,
        question: blocksOthersQuestion,
        labels: { decisive: ["止めている", "止めていない"], deferred: "迷った" },
        outcomeOf: blocksOthersOutcome,
        cases: blocksOthersCases,
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: priorityLevelQuestion.purpose,
        question: priorityLevelQuestion,
        labels: { decisive: ["今すぐ", "今日中", "3 日以内", "10 日以内", "30 日以内", "それより先でよい"], deferred: "ラベル未定" },
        outcomeOf: priorityLevelOutcome,
        cases: priorityLevelCases,
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: `${priorityLevelQuestion.purpose}.rule`,
        question: priorityLevelQuestion,
        labels: { decisive: ["今すぐ", "今日中", "3 日以内", "10 日以内", "30 日以内", "それより先でよい"], deferred: "ラベル未定" },
        outcomeOf: priorityLevelOutcome,
        cases: priorityLevelCases,
        decide: (input) => priorityLevelByRule(input),
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: blockingNowQuestion.purpose,
        question: blockingNowQuestion,
        labels: { decisive: ["今すぐ", "今日中"], deferred: null },
        outcomeOf: blockingNowOutcome,
        cases: blockingNowCases,
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: optionAspectsQuestion.purpose,
        question: optionAspectsQuestion,
        labels: { decisive: twoOptionLabels, deferred: null },
        outcomeOf: (answers) => optionAspectsOutcome(answers),
        cases: optionAspectsCases,
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: recommendationQuestion.purpose,
        question: recommendationQuestion,
        labels: { decisive: ["option0", "option1", "option2"], deferred: "勧めない" },
        outcomeOf: recommendationOutcome,
        cases: recommendationCases,
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: itemEffortQuestion.purpose,
        question: itemEffortQuestion,
        labels: { decisive: ["easy", "normal", "hard", "tedious"], deferred: "判断できなかった" },
        outcomeOf: itemEffortOutcome,
        cases: itemEffortCases,
      }),
    ),
  ];
}
