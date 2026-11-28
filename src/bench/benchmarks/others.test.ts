import { assert, describe, it } from "@effect/vitest";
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
    assert.deepStrictEqual(
      [
        arrivalImpactOutcome({ impact: classified({ 関係ない: 0.9, "列・終わり方が変わる": 0.05, "文章・計画が変わる": 0.05 }) }),
        arrivalImpactOutcome({ impact: classified({ 関係ない: 0.05, "列・終わり方が変わる": 0.9, "文章・計画が変わる": 0.05 }) }),
        arrivalImpactOutcome({ impact: classified({ 関係ない: 0.05, "列・終わり方が変わる": 0.05, "文章・計画が変わる": 0.9 }) }),
        arrivalImpactOutcome({ impact: classified({ 関係ない: 0.4, "列・終わり方が変わる": 0.2, "文章・計画が変わる": 0.4 }) }),
      ],
      ["何も変えない", "列を変え、今の状況は Generation が書く", "Generation が書く", "今の状況に「確かめる」を書く"],
    );
  });

  it("事実を外したあと計画を見直すかは、高いと見直し、低いとそのまま、間は迷った", () => {
    assert.deepStrictEqual([0.9, 0.45, 0.1].map((p) => detachOutcome({ needsReplan: answered({ probability: p }) })), ["計画を見直す", "迷った", "計画はそのまま"]);
  });

  it("他の人を止めているかは、高いと止めている、低いと止めていない、間は迷った", () => {
    assert.deepStrictEqual([0.9, 0.45, 0.1].map((p) => blocksOthersOutcome({ blocksOthers: answered({ probability: p }) })), ["止めている", "迷った", "止めていない"]);
  });

  it("優先度は、閾値以上のラベル、届かなければラベル未定", () => {
    type Level = "それより先でよい" | "30 日以内" | "10 日以内" | "3 日以内" | "今日中" | "今すぐ";
    const rate = (probabilities: Record<Level, number>) => answered({ rating: 0, label: "今日中" as Level, probabilities });
    assert.deepStrictEqual(
      [
        priorityLevelOutcome({ level: rate({ それより先でよい: 0, "30 日以内": 0, "10 日以内": 0, "3 日以内": 0.1, 今日中: 0.8, 今すぐ: 0.1 }) }),
        priorityLevelOutcome({ level: rate({ それより先でよい: 0.2, "30 日以内": 0.2, "10 日以内": 0.2, "3 日以内": 0.2, 今日中: 0.1, 今すぐ: 0.1 }) }),
      ],
      ["今日中", "ラベル未定"],
    );
  });

  it("止めている Task を今すぐにするかは、今すぐと判定できなければ今日中", () => {
    assert.deepStrictEqual([blockingNowOutcome({ now: answered({ probability: 0.9 }) }), blockingNowOutcome({ now: unanswered("Refused") })], ["今すぐ", "今日中"]);
  });

  it("選択肢ごとの観点は、得るもの・失うもの・出さない・判断できなかったを選択肢の順に並べる", () => {
    const answers = {
      option0_aspect0: classified({ 良い: 0.9, 差がない: 0.05, 悪い: 0.05 }),
      option1_aspect0: classified({ 良い: 0.4, 差がない: 0.3, 悪い: 0.3 }),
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
      [itemEffortOutcome({ effort: classified({ easy: 0.8, normal: 0.1, hard: 0.05, tedious: 0.05 }) }), itemEffortOutcome({ effort: classified({ easy: 0.4, normal: 0.4, hard: 0.1, tedious: 0.1 }) })],
      ["easy", "判断できなかった"],
    );
  });
});

describe("残りの問いのベンチマークのデータ", () => {
  it("作ったデータは、どの問いもデータの決まりを満たす（過学習の検査を含む）", () => {
    for (const benchmark of otherBenchmarks()) assert.deepStrictEqual(benchmark.check(), [], benchmark.name);
  });
});
