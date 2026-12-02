import type { DecisionAnswers } from "../../llm/decision/decisions.js";
import {
  factBelongsToTaskQuestion,
  factRequestsWorkQuestion,
  routingBand,
  workAlreadyPlannedQuestion,
  workNeedsNewActionQuestion,
  workOutlivesTaskQuestion,
} from "../../llm/decision/questions/routing.js";
import { type AnyBenchmark, eraseBenchmark } from "../any-benchmark.js";
import { type BenchCase, defineBenchmark } from "../dataset.js";
import { factBelongsToTaskCases, factBelongsToTaskTraps } from "../datasets/routing/fact-belongs-to-task.js";
import { factBelongsToTaskHardCases } from "../datasets/routing/fact-belongs-to-task.hard.js";
import { factBelongsToTaskMediumCases } from "../datasets/routing/fact-belongs-to-task.medium.js";
import { factRequestsWorkCases, factRequestsWorkTraps } from "../datasets/routing/fact-requests-work.js";
import { factRequestsWorkHardCases } from "../datasets/routing/fact-requests-work.hard.js";
import { factRequestsWorkYouCases } from "../datasets/routing/fact-requests-work.you.js";
import { factRequestsWorkClosedCases } from "../datasets/routing/fact-requests-work.closed.js";
import { factRequestsWorkMediumCases } from "../datasets/routing/fact-requests-work.medium.js";
import { workAlreadyPlannedCases } from "../datasets/routing/work-already-planned.js";
import { workAlreadyPlannedRealPatternCases } from "../datasets/routing/work-already-planned.real-patterns.js";
import { workNeedsNewActionCases } from "../datasets/routing/work-needs-new-action.js";
import { workNeedsNewActionHardCases } from "../datasets/routing/work-needs-new-action.hard.js";
import { workNeedsNewActionMediumCases } from "../datasets/routing/work-needs-new-action.medium.js";
import { workNeedsNewActionYouCases } from "../datasets/routing/work-needs-new-action.you.js";
import { workOutlivesTaskCases } from "../datasets/routing/work-outlives-task.js";
import { workOutlivesTaskHardCases } from "../datasets/routing/work-outlives-task.hard.js";
import { workOutlivesTaskHardExtraCases } from "../datasets/routing/work-outlives-task.hard-extra.js";
import { workOutlivesTaskHardHeldoutExtraCases } from "../datasets/routing/work-outlives-task.hard-heldout-extra.js";
import { workOutlivesTaskMediumCases } from "../datasets/routing/work-outlives-task.medium.js";

// 区分からアプリの振る舞いへの対応は routing.spec の判断表に合わせる（作業を求めるかは、低いときだけ作業の切り出しを呼ばない）

export function factRequestsWorkOutcome(answers: DecisionAnswers<ReturnType<typeof factRequestsWorkQuestion.decisions>>): string {
  const band = routingBand(factRequestsWorkQuestion, answers.requestsWork);
  return band === "判断できなかった" ? band : band === "低い" ? "事実として持つだけ" : "作業を切り出す";
}

export function factBelongsOutcome(answers: DecisionAnswers<ReturnType<typeof factBelongsToTaskQuestion.decisions>>): string {
  const band = routingBand(factBelongsToTaskQuestion, answers.belongs);
  return band === "判断できなかった" ? band : band === "低い" ? "紐づけない" : "紐づける";
}

export function workOutlivesOutcome(answers: DecisionAnswers<ReturnType<typeof workOutlivesTaskQuestion.decisions>>): string {
  const band = routingBand(workOutlivesTaskQuestion, answers.outlives);
  return band === "判断できなかった" ? band : band === "低い" ? "計画に足す" : band === "中間" ? "足す提案にする" : "新しい Task の候補にする";
}

export function workAlreadyPlannedOutcome(answers: DecisionAnswers<ReturnType<typeof workAlreadyPlannedQuestion.decisions>>): string {
  const band = routingBand(workAlreadyPlannedQuestion, answers.planned);
  return band === "判断できなかった" ? band : band === "高い" ? "計画にある" : "計画にない";
}

export function workNeedsActionOutcome(answers: DecisionAnswers<ReturnType<typeof workNeedsNewActionQuestion.decisions>>): string {
  const band = routingBand(workNeedsNewActionQuestion, answers.needsAction);
  return band === "判断できなかった" ? band : band === "高い" ? "自動で Task を作る" : band === "中間" ? "新しい Task の提案にする" : "作らない";
}

/** 実データのケース（コミットしないファイルから読む）。どのベンチマークのケースかを名前で持つ */
export type RealCase = { readonly benchmark: string; readonly case: BenchCase<unknown> };

/** 実データの入力の形は checkBenchmark が問いの Schema で確かめるので、ここでは名前で振り分けるだけにする */
const realFor = <I>(real: ReadonlyArray<RealCase>, name: string) => real.filter((r) => r.benchmark === name).map((r) => r.case as BenchCase<I>);

export function routingBenchmarks(options: { readonly real: ReadonlyArray<RealCase> }): ReadonlyArray<AnyBenchmark> {
  return [
    eraseBenchmark(
      defineBenchmark({
        name: factRequestsWorkQuestion.purpose,
        question: factRequestsWorkQuestion,
        labels: { decisive: ["作業を切り出す", "事実として持つだけ"], deferred: null },
        outcomeOf: factRequestsWorkOutcome,
        cases: [...factRequestsWorkCases, ...factRequestsWorkTraps, ...factRequestsWorkMediumCases, ...factRequestsWorkHardCases, ...factRequestsWorkYouCases, ...factRequestsWorkClosedCases, ...realFor<(typeof factRequestsWorkCases)[number]["input"]>(options.real, factRequestsWorkQuestion.purpose)],
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: factBelongsToTaskQuestion.purpose,
        question: factBelongsToTaskQuestion,
        labels: { decisive: ["紐づける", "紐づけない"], deferred: null },
        outcomeOf: factBelongsOutcome,
        cases: [...factBelongsToTaskCases, ...factBelongsToTaskTraps, ...factBelongsToTaskMediumCases, ...factBelongsToTaskHardCases, ...realFor<(typeof factBelongsToTaskCases)[number]["input"]>(options.real, factBelongsToTaskQuestion.purpose)],
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: workOutlivesTaskQuestion.purpose,
        question: workOutlivesTaskQuestion,
        labels: { decisive: ["計画に足す", "新しい Task の候補にする"], deferred: "足す提案にする" },
        outcomeOf: workOutlivesOutcome,
        cases: [...workOutlivesTaskCases, ...workOutlivesTaskMediumCases, ...workOutlivesTaskHardCases, ...workOutlivesTaskHardExtraCases, ...workOutlivesTaskHardHeldoutExtraCases, ...realFor<(typeof workOutlivesTaskCases)[number]["input"]>(options.real, workOutlivesTaskQuestion.purpose)],
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: workAlreadyPlannedQuestion.purpose,
        question: workAlreadyPlannedQuestion,
        labels: { decisive: ["計画にある", "計画にない"], deferred: null },
        outcomeOf: workAlreadyPlannedOutcome,
        cases: [...workAlreadyPlannedCases, ...workAlreadyPlannedRealPatternCases, ...realFor<(typeof workAlreadyPlannedCases)[number]["input"]>(options.real, workAlreadyPlannedQuestion.purpose)],
      }),
    ),
    eraseBenchmark(
      defineBenchmark({
        name: workNeedsNewActionQuestion.purpose,
        question: workNeedsNewActionQuestion,
        labels: { decisive: ["自動で Task を作る", "作らない"], deferred: "新しい Task の提案にする" },
        outcomeOf: workNeedsActionOutcome,
        cases: [...workNeedsNewActionCases, ...workNeedsNewActionMediumCases, ...workNeedsNewActionHardCases, ...workNeedsNewActionYouCases, ...realFor<(typeof workNeedsNewActionCases)[number]["input"]>(options.real, workNeedsNewActionQuestion.purpose)],
      }),
    ),
  ];
}
