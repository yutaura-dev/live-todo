import { assert, describe, it } from "@effect/vitest";
import { answered, unanswered } from "../../llm/shared/answer.js";
import { workAlreadyPlannedCases } from "../datasets/routing/work-already-planned.js";
import { factBelongsOutcome, factRequestsWorkOutcome, routingBenchmarks, workAlreadyPlannedOutcome, workNeedsActionOutcome, workOutlivesOutcome } from "./routing.js";

describe("振り分けの答えを、アプリの振る舞いにする（routing.spec の判断表）", () => {
  it("作業を求めるかは、低いときだけ事実として持つだけにし、中間なら作業を切り出す", () => {
    assert.deepStrictEqual([0.9, 0.5, 0.1].map((p) => factRequestsWorkOutcome({ requestsWork: answered({ probability: p }) })), ["作業を切り出す", "作業を切り出す", "事実として持つだけ"]);
  });

  it("候補の Task の事実かは、緩めに紐づけるので中間でも紐づける", () => {
    assert.deepStrictEqual([0.9, 0.5, 0.1].map((p) => factBelongsOutcome({ belongs: answered({ probability: p }) })), ["紐づける", "紐づける", "紐づけない"]);
  });

  it("完了したあとも残るかは、低いと計画に足し、中間は足す提案、高いと新しい Task の候補にする", () => {
    assert.deepStrictEqual([0.9, 0.5, 0.1].map((p) => workOutlivesOutcome({ outlives: answered({ probability: p }) })), ["新しい Task の候補にする", "足す提案にする", "計画に足す"]);
  });

  it("新しく行動が要るかは、高いと自動で Task を作り、中間は提案、低いと作らない", () => {
    assert.deepStrictEqual([0.9, 0.6, 0.1].map((p) => workNeedsActionOutcome({ needsAction: answered({ probability: p }) })), ["自動で Task を作る", "新しい Task の提案にする", "作らない"]);
  });

  it("計画にすでにあるかは、高いときだけ計画にあるとし、中間・低いは計画にないとして判定 2 に進める（迷った作業を黙って捨てない）", () => {
    assert.deepStrictEqual([0.95, 0.5, 0.05].map((p) => workAlreadyPlannedOutcome({ planned: answered({ probability: p }) })), ["計画にある", "計画にない", "計画にない"]);
  });

  it("計画にすでにあるかを答えなかったら、判断できなかったにする（fail closed）", () => {
    assert.strictEqual(workAlreadyPlannedOutcome({ planned: unanswered("Refused") }), "判断できなかった");
  });

  it("答えなかったら、どの問いも判断できなかったにする（fail closed）", () => {
    assert.deepStrictEqual(
      [
        factRequestsWorkOutcome({ requestsWork: unanswered("Refused") }),
        factBelongsOutcome({ belongs: unanswered("Missing") }),
        workOutlivesOutcome({ outlives: unanswered("Invalid") }),
        workNeedsActionOutcome({ needsAction: unanswered("Refused") }),
      ],
      ["判断できなかった", "判断できなかった", "判断できなかった", "判断できなかった"],
    );
  });
});

describe("振り分けのベンチマークのデータ", () => {
  it("計画にすでにある作業かの問いのベンチマークがあり、合成のケースをすべて持つ", () => {
    const benchmark = routingBenchmarks({ real: [] }).find((b) => b.name === "routing.work-already-planned");
    assert.isDefined(benchmark);
    assert.isAtLeast(benchmark!.cases.length, workAlreadyPlannedCases.length);
  });

  it("作ったデータは、どの問いもデータの決まりを満たす（過学習の検査を含む）", () => {
    for (const benchmark of routingBenchmarks({ real: [] })) assert.deepStrictEqual(benchmark.check(), [], benchmark.name);
  });
});
