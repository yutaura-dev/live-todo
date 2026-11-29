import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Schema } from "effect";
import { Decision } from "effect/ai";
import { Decisions } from "./decisions.js";
import { defineQuestion } from "./question.js";
import { decisionsTest, probability } from "./test-double.js";

const question = defineQuestion({
  purpose: "test.question",
  version: 1,
  input: Schema.Struct({ title: Schema.String }),
  decisions: () => ({ yes: Decision.probability({ instructions: "x", criteria: { true: "x", false: "y" } }) }),
});

const ask = (script: Parameters<typeof decisionsTest>[0], input: unknown) =>
  Effect.gen(function* () {
    return yield* (yield* Decisions).ask(question, input as never);
  }).pipe(Effect.provide(decisionsTest(script).layer), Effect.exit);

describe("decisionsTest（テスト用の Decisions）", () => {
  it.effect("問いのキーどおりに答えを決めれば、その答えを返す", () =>
    Effect.gen(function* () {
      const exit = yield* ask({ [question.purpose]: () => ({ yes: probability(0.9) }) }, { title: "t" });
      assert.isTrue(Exit.isSuccess(exit));
    }));

  it.effect("答えのキーが問いのキーと合わなければ、テストを失敗させる（本物は問いのキーごとに答えを返すため）", () =>
    Effect.gen(function* () {
      const exit = yield* ask({ [question.purpose]: () => ({}) }, { title: "t" });
      assert.isTrue(Exit.hasDies(exit));
      const extra = yield* ask({ [question.purpose]: () => ({ yes: probability(0.9), no: probability(0.1) }) }, { title: "t" });
      assert.isTrue(Exit.hasDies(extra));
    }));

  it.effect("入力が問いの入力の形に合わなければ、テストを失敗させる", () =>
    Effect.gen(function* () {
      const exit = yield* ask({ [question.purpose]: () => ({ yes: probability(0.9) }) }, { title: 1 });
      assert.isTrue(Exit.hasDies(exit));
    }));
});
