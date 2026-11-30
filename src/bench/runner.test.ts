import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Decision } from "effect/ai";
import { defineQuestion } from "../llm/decision/question.js";
import { decisionsTest, probability } from "../llm/decision/test-double.js";
import { Generation } from "../llm/generation/generation.js";
import { generationTest } from "../llm/generation/test-double.js";
import { defineWriting } from "../llm/generation/writing.js";
import { answered } from "../llm/shared/answer.js";
import { bandOfAnswer, makeThresholds } from "../llm/shared/band.js";
import { AiUnreachableError } from "../llm/shared/errors.js";
import { type BenchCase, defineBenchmark } from "./dataset.js";
import { runBenchmark, selectCases } from "./runner.js";

const question = defineQuestion({
  purpose: "test.needs-reply",
  version: 1,
  input: Schema.Struct({ text: Schema.String }),
  decisions: () => ({ needsReply: Decision.probability({ instructions: "本人の返信が要るか" }) }),
});

const thresholds = makeThresholds({ highAtLeast: 0.7, lowBelow: 0.3 });

const caseOf = (id: string, text: string, overrides: Partial<BenchCase<{ text: string }>> = {}): BenchCase<{ text: string }> => ({
  id,
  difficulty: "easy",
  kind: "regression",
  split: "dev",
  origin: "合成",
  variation: [],
  distinctive: [],
  input: { text },
  expected: "高い",
  acceptable: ["高い"],
  rationale: "テスト",
  ...overrides,
});

const benchmark = defineBenchmark({
  name: "reply",
  question,
  labels: { decisive: ["高い", "低い"], deferred: "中間" },
  outcomeOf: (answers) => bandOfAnswer(answers.needsReply ?? { _tag: "Unanswered", reason: "Missing" }, thresholds),
  cases: [caseOf("c1", "返事ください"), caseOf("c2", "お知らせです", { expected: "低い", acceptable: ["低い"], split: "heldout" })],
});

describe("ベンチマークを走らせる", () => {
  it.effect("決め方（decide）を渡したベンチマークは、問いを 1 回聞く代わりにそれで振る舞いを決める（Generation も使える）", () => {
    const writing = defineWriting({ purpose: "test.read", version: 1, objectName: "read", input: Schema.Struct({ text: Schema.String }), output: Schema.Struct({ word: Schema.String }), instructions: () => "語を書く" });
    const gen = generationTest({ "test.read": () => answered({ word: "高い" }) });
    const fake = decisionsTest({});
    const staged = defineBenchmark({
      ...benchmark,
      cases: [caseOf("c1", "返事ください")],
      decide: (input) =>
        Effect.gen(function* () {
          const read = yield* (yield* Generation).write(writing, input);
          return read.answer._tag === "Answered" ? read.answer.value.word : "判断できなかった";
        }),
    });
    return Effect.gen(function* () {
      const results = yield* runBenchmark(staged, { config: "baseline", trials: 1, decisionsFor: () => fake.layer, generationFor: () => gen.layer });

      assert.deepStrictEqual(results.map((r) => [r.case, r.passed, r.outcome]), [["c1", true, "高い"]]);
      assert.deepStrictEqual(fake.calls, []);
    });
  });

  it.effect("ケース × 試行ごとに聞き、区分が許す区分に入っていれば通ったとする", () => {
    const fake = decisionsTest({
      "test.needs-reply": (input) => ({ needsReply: probability((input as { text: string }).text === "返事ください" ? 0.9 : 0.5) }),
    });
    return Effect.gen(function* () {
      const results = yield* runBenchmark(benchmark, { config: "baseline", trials: 2, decisionsFor: () => fake.layer });

      assert.deepStrictEqual(
        results.map((r) => [r.case, r.trial, r.passed, r.outcome, r.split, r.status]),
        [
          ["c1", 1, true, "高い", "dev", "ok"],
          ["c1", 2, true, "高い", "dev", "ok"],
          ["c2", 1, false, "中間", "heldout", "ok"],
          ["c2", 2, false, "中間", "heldout", "ok"],
        ],
      );
      assert.strictEqual(fake.calls.length, 4);
    });
  });

  it.effect("答えなかったら、判断できなかったとして落ちたとする（否定の答えとは扱わない）", () => {
    const fake = decisionsTest({ "test.needs-reply": () => ({ needsReply: { _tag: "Unanswered", reason: "Refused" } }) });
    const refusedIsLow = defineBenchmark({ ...benchmark, cases: [caseOf("c2", "お知らせです", { expected: "低い", acceptable: ["低い"] })] });
    return Effect.gen(function* () {
      const results = yield* runBenchmark(refusedIsLow, { config: "baseline", trials: 1, decisionsFor: () => fake.layer });

      assert.deepStrictEqual(results.map((r) => [r.passed, r.outcome]), [[false, "判断できなかった"]]);
    });
  });

  it.effect("AI に届かなかった試行は、落ちたとせず欠測（harness_fail）にする", () => {
    const fake = decisionsTest({
      "test.needs-reply": () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: "test.needs-reply", reason: "Network" })),
    });
    return Effect.gen(function* () {
      const results = yield* runBenchmark(defineBenchmark({ ...benchmark, cases: [caseOf("c1", "返事ください")] }), { config: "baseline", trials: 1, decisionsFor: () => fake.layer });

      assert.deepStrictEqual(results.map((r) => [r.status, r.passed]), [["harness_fail", null]]);
    });
  });

  it.effect("試行ごとに、その試行の番号で Decisions を作る（キャッシュを試行ごとに分けるため）", () => {
    const fake = decisionsTest({ "test.needs-reply": () => ({ needsReply: probability(0.9) }) });
    const trials: number[] = [];
    return Effect.gen(function* () {
      yield* runBenchmark(defineBenchmark({ ...benchmark, cases: [caseOf("c1", "返事ください")] }), {
        config: "baseline",
        trials: 3,
        decisionsFor: (trial) => {
          trials.push(trial);
          return fake.layer;
        },
      });

      assert.deepStrictEqual(trials, [1, 2, 3]);
    });
  });

  it.effect("絞り込んだ難易度・分け方のケースだけを走らせる", () => {
    const fake = decisionsTest({ "test.needs-reply": () => ({ needsReply: probability(0.9) }) });
    return Effect.gen(function* () {
      const results = yield* runBenchmark(benchmark, { config: "baseline", trials: 1, split: "dev", decisionsFor: () => fake.layer });

      assert.deepStrictEqual(results.map((r) => r.case), ["c1"]);
    });
  });

  it("確率の答えを持つ答えの形を、テストダブルで作れる", () => {
    assert.deepStrictEqual(answered({ probability: 0.9 }), probability(0.9));
  });
});

describe("selectCases", () => {
  it("origin を渡すと、実データ（匿名化したもの）か合成のケースだけを選ぶ", () => {
    const cases = [caseOf("a", "x"), caseOf("b", "y", { origin: "実データ" })];
    assert.deepStrictEqual(selectCases(cases, { origin: "実データ" }).map((c) => c.id), ["b"]);
    assert.deepStrictEqual(selectCases(cases, {}).map((c) => c.id), ["a", "b"]);
  });
});
