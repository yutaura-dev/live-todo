import { assert, describe, it } from "@effect/vitest";
import { probability } from "../../llm/decision/test-double.js";
import { arrivalImpactCases } from "../datasets/others/arrival-impact.js";
import { answered, unanswered } from "../../llm/shared/answer.js";
import {
  arrivalImpactOutcome,
  blockingNowOutcome,
  blocksOthersOutcome,
  detachOutcome,
  itemEffortOutcome,
  optionAspectsOutcome,
  otherBenchmarks,
  priorityLevelOutcome,
  recommendationOutcome,
} from "./others.js";

const classified = <L extends string>(probabilities: Record<L, number>) => {
  const label = (Object.entries(probabilities) as Array<[L, number]>).sort((a, b) => b[1] - a[1])[0]![0];
  return answered({ label, probabilities });
};

describe("残りの問いの答えを、アプリの振る舞いにする", () => {
  it("届いた事実で何が変わるかは、task.spec の判断表の振る舞いにし、迷ったら今の状況に確かめるを書く", () => {
    const p = (x: number) => answered({ probability: x });
    assert.deepStrictEqual(
      [
        arrivalImpactOutcome({ nothingLeft: p(0.1), stateChanges: p(0.1), needsRewrite: p(0.1) }),
        arrivalImpactOutcome({ nothingLeft: p(0.9), stateChanges: p(0.9), needsRewrite: p(0.9) }),
        arrivalImpactOutcome({ nothingLeft: p(0.1), stateChanges: p(0.9), needsRewrite: p(0.9) }),
        arrivalImpactOutcome({ nothingLeft: p(0.1), stateChanges: p(0.1), needsRewrite: p(0.9) }),
        arrivalImpactOutcome({ nothingLeft: p(0.1), stateChanges: p(0.5), needsRewrite: p(0.1) }),
      ],
      ["何も変えない", "もう要らなくなったとして終える", "列が変わるかを確かめる", "Generation が書く", "今の状況に「確かめる」を書く"],
    );
  });

  it("事実を外したあと計画を見直すかは、高いと見直し、低いとそのまま、間は迷った", () => {
    assert.deepStrictEqual([0.9, 0.45, 0.1].map((p) => detachOutcome({ step0: answered({ probability: p }) })), ["計画を見直す", "迷った", "計画はそのまま"]);
  });

  it("他の人を止めているかは、高いと止めている、低いと止めていない、間は迷った", () => {
    assert.deepStrictEqual([0.9, 0.45, 0.1].map((p) => blocksOthersOutcome({ blocksOthers: answered({ probability: p }) })), ["止めている", "迷った", "止めていない"]);
  });

  it("優先度は、期限ごとの答えから決めたラベル、決まらなければラベル未定", () => {
    const p = (x: number) => answered({ probability: x });
    assert.deepStrictEqual(
      [
        priorityLevelOutcome({ now: p(0.05), today: p(0.9), within3: p(0.95), within10: p(0.95), within30: p(0.95) }),
        priorityLevelOutcome({ now: p(0.05), today: p(0.45), within3: p(0.9), within10: p(0.95), within30: p(0.95) }),
      ],
      ["今日中", "ラベル未定"],
    );
  });

  it("止めている Task を今すぐにするかは、今すぐと判定できなければ今日中", () => {
    assert.deepStrictEqual([blockingNowOutcome({ now: answered({ probability: 0.9 }) }), blockingNowOutcome({ now: unanswered("Refused") })], ["今すぐ", "今日中"]);
  });

  it("選択肢ごとの観点は、得るもの・失うもの・出さない・判断できなかったを選択肢の順に並べる", () => {
    const answers = {
      aspect0_differs: probability(0.9),
      option0_aspect0_better: probability(0.95),
      option1_aspect0_better: probability(0.5),
    };
    assert.strictEqual(optionAspectsOutcome(answers, { options: 2, aspects: ["期日"] }), "0:得るもの / 1:判断できなかった");
  });

  it("おすすめは選択肢の番号、閾値に届かなければ勧めない", () => {
    assert.deepStrictEqual(
      [recommendationOutcome({ recommendation: answered({ label: "option1", probabilities: { option0: 0.1, option1: 0.9 } }) }), recommendationOutcome({ recommendation: unanswered("Invalid") })],
      ["option1", "勧めない"],
    );
  });

  it("手間は閾値以上の手間、届かなければ判断できなかった", () => {
    assert.deepStrictEqual(
      [itemEffortOutcome({ effort: classified({ easy: 0.8, normal: 0.1, hard: 0.05, tedious: 0.05 }) }), itemEffortOutcome({ effort: classified({ easy: 0.3, normal: 0.3, hard: 0.2, tedious: 0.2 }) })],
      ["easy", "判断できなかった"],
    );
  });
});

describe("残りの問いのベンチマークのデータ", () => {
  it("作ったデータは、どの問いもデータの決まりを満たす（過学習の検査を含む）", () => {
    for (const benchmark of otherBenchmarks()) assert.deepStrictEqual(benchmark.check(), [], benchmark.name);
  });
});

describe("実データのケース（残りの問い）", () => {
  it("届いた事実で何が変わるかには、その問いの実データのケースも足す", () => {
    const real = { benchmark: "task.arrival-impact", case: { ...arrivalImpactCases[0]!, id: "arr-real-01", origin: "実データ" as const } };
    const arrival = otherBenchmarks({ real: [real] }).find((b) => b.name === "task.arrival-impact")!;
    assert.isTrue(arrival.cases.some((c) => c.id === "arr-real-01"));
  });
});
