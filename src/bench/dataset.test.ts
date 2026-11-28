import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { Decision } from "effect/ai";
import { defineQuestion } from "../llm/decision/question.js";
import { type BenchCase, checkBenchmark, defineBenchmark } from "./dataset.js";

const question = defineQuestion({
  purpose: "test.needs-reply",
  version: 1,
  input: Schema.Struct({ author: Schema.String, text: Schema.String }),
  decisions: () => ({ needsReply: Decision.probability({ instructions: "この文に、本人の返信が要るか。", criteria: { true: "要る", false: "要らない" } }) }),
});

const base: BenchCase<{ author: string; text: string }> = {
  id: "reply-1",
  difficulty: "easy",
  kind: "regression",
  split: "dev",
  origin: "合成",
  variation: ["直接の質問"],
  distinctive: ["来週の打ち合わせ"],
  input: { author: "tanaka", text: "来週の打ち合わせ、火曜で大丈夫ですか？" },
  expected: "高い",
  acceptable: ["高い"],
  rationale: "本人あての質問で、返事がないと相手が予定を決められない",
};

const benchmark = (cases: ReadonlyArray<BenchCase<{ author: string; text: string }>>) =>
  defineBenchmark({ name: "test", question, outcomeOf: () => "高い", cases });

describe("ベンチマークのデータの検査", () => {
  it("決まりを満たすデータには、問題がない", () => {
    assert.deepStrictEqual(checkBenchmark(benchmark([base])), []);
  });

  it("同じ ID のケースがあれば問題にする", () => {
    assert.deepStrictEqual(checkBenchmark(benchmark([base, base])), ["reply-1: ID が重複している"]);
  });

  it("正解が、許す区分に入っていなければ問題にする", () => {
    assert.deepStrictEqual(checkBenchmark(benchmark([{ ...base, acceptable: ["低い"] }])), ["reply-1: 正解（高い）が許す区分に入っていない"]);
  });

  it("easy・medium で中間を許していれば問題にする（中間を許すのは、迷うのが正しい hard の例だけ）", () => {
    assert.deepStrictEqual(checkBenchmark(benchmark([{ ...base, difficulty: "medium", acceptable: ["高い", "中間"] }])), [
      "reply-1: medium では正解の区分だけを許す",
    ]);
  });

  it("hard で、正解と中間以外の区分を許していれば問題にする", () => {
    assert.deepStrictEqual(checkBenchmark(benchmark([{ ...base, difficulty: "hard", acceptable: ["高い", "低い"] }])), [
      "reply-1: hard で許せるのは正解の区分と中間だけ",
    ]);
  });

  it("入力が問いの Schema に合わなければ問題にする", () => {
    const broken = { ...base, input: { author: "tanaka" } as unknown as { author: string; text: string } };
    assert.deepStrictEqual(checkBenchmark(benchmark([broken])), ["reply-1: 入力が問いの Schema に合わない"]);
  });

  it("正解の理由が空なら問題にする", () => {
    assert.deepStrictEqual(checkBenchmark(benchmark([{ ...base, rationale: " " }])), ["reply-1: 正解の理由が空"]);
  });

  it("ケースに固有の言葉が問いの文面に入っていたら問題にする（データに合わせて文面を直す過学習を防ぐ）", () => {
    const leaky = defineQuestion({
      ...question,
      decisions: () => ({ needsReply: Decision.probability({ instructions: "来週の打ち合わせのように、日程を聞かれたら返信が要る。" }) }),
    });
    assert.deepStrictEqual(checkBenchmark(defineBenchmark({ name: "test", question: leaky, outcomeOf: () => "高い", cases: [base] })), [
      "reply-1: ケースに固有の言葉「来週の打ち合わせ」が問いの文面に入っている",
    ]);
  });
});
