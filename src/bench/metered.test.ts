import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer, Schema } from "effect";
import { AiError, Decision, DecisionModel } from "effect/ai";
import { Decisions, decisionsFromModel } from "../llm/decision/decisions.js";
import { defineQuestion } from "../llm/decision/question.js";
import { Generation } from "../llm/generation/generation.js";
import { generationTest } from "../llm/generation/test-double.js";
import { defineWriting } from "../llm/generation/writing.js";
import { answered } from "../llm/shared/answer.js";
import { CostLedger, CostLedgerWriteError } from "./cost-ledger.js";
import { meteredDecisions, meteredGeneration } from "./metered.js";
import { costLedgerInMemory } from "./test-double.js";

const question = defineQuestion({
  purpose: "test.is-urgent",
  version: 3,
  input: Schema.Struct({ text: Schema.String }),
  decisions: () => ({ urgent: Decision.probability({ instructions: "急ぎか" }) }),
});

const writing = defineWriting({
  purpose: "test.summary",
  version: 2,
  objectName: "summary",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ summary: Schema.String }),
  instructions: () => "要約を 1 文で書く",
});

const price = { inputUsdPerMTok: 0.4, cachedInputUsdPerMTok: 0.04, cacheWrite30mUsdPerMTok: 0.5, cacheWrite12hUsdPerMTok: 1, outputUsdPerMTok: 1.6 };

function decisionModel(answer: () => Effect.Effect<Record<string, DecisionModel.ProviderAnswer>, AiError.AiError>) {
  return decisionsFromModel.pipe(
    Layer.provide(
      Layer.effect(
        DecisionModel.DecisionModel,
        DecisionModel.make({
          decide: () => answer().pipe(Effect.map((answers) => ({ answers, usage: { inputTokens: 2000, outputTokens: 10 }, modelId: "gpt-6-luna-2026-11" }))),
        }),
      ),
    ),
  );
}

const ask = Effect.gen(function* () {
  return yield* (yield* Decisions).ask(question, { text: "今日中に返事がほしい" });
});

describe("費用を記録する Decisions", () => {
  it.effect("呼ぶたびに、時刻・走らせた回・問いの ID と版・モデル・トークン・費用を台帳に記録する", () => {
    const ledger = costLedgerInMemory();
    return Effect.gen(function* () {
      yield* ask;

      assert.strictEqual(ledger.entries.length, 1);
      const { usd, ...rest } = ledger.entries[0]!;
      assert.closeTo(usd ?? Number.NaN, 0.000816, 1e-12);
      assert.deepStrictEqual(rest, {
        at: "1970-01-01T00:00:00.000Z",
        runId: "run-1",
        role: "Decisions",
        purpose: "test.is-urgent",
        version: 3,
        model: "gpt-6-luna",
        modelId: "gpt-6-luna-2026-11",
        outcome: "届いた",
        usage: { inputTokens: 2000, outputTokens: 10, cacheReadTokens: null, cacheWriteTokens: null },
        basis: "キャッシュの内訳なし",
      });
    }).pipe(
      Effect.provide(
        meteredDecisions({ runId: "run-1", model: "gpt-6-luna", price }).pipe(
          Layer.provide(decisionModel(() => Effect.succeed({ urgent: { _tag: "Probability", probability: 0.9 } }))),
          Layer.provide(ledger.layer),
        ),
      ),
    );
  });

  it.effect("AI に届かなかったときも記録し、エラーはそのまま返す", () => {
    const ledger = costLedgerInMemory();
    return Effect.gen(function* () {
      const error = yield* Effect.flip(ask);

      assert.strictEqual(error._tag, "AiUnreachableError");
      assert.deepStrictEqual(
        ledger.entries.map((e) => ({ outcome: e.outcome, usd: e.usd })),
        [{ outcome: "届かなかった", usd: null }],
      );
    }).pipe(
      Effect.provide(
        meteredDecisions({ runId: "run-1", model: "gpt-6-luna", price }).pipe(
          Layer.provide(decisionModel(() => Effect.fail(new AiError.AiError({ module: "test", method: "decide", reason: new AiError.RateLimitError({}) })))),
          Layer.provide(ledger.layer),
        ),
      ),
    );
  });
});

describe("台帳に書けないとき", () => {
  it.effect("費用を記録できなければ、答えを返さずに止める（記録のない呼び出しを続けさせない）", () => {
    const failing = Layer.succeed(CostLedger, CostLedger.of({ record: () => Effect.fail(new CostLedgerWriteError({ path: "costs.jsonl", cause: "disk full" })) }));
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(ask);

      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause));
    }).pipe(
      Effect.provide(
        meteredDecisions({ runId: "run-1", model: "gpt-6-luna", price }).pipe(
          Layer.provide(decisionModel(() => Effect.succeed({ urgent: { _tag: "Probability", probability: 0.9 } }))),
          Layer.provide(failing),
        ),
      ),
    );
  });
});

describe("費用を記録する Generation", () => {
  it.effect("トークン数が分からない呼び出しも記録し、費用は分からない（null）にする", () => {
    const ledger = costLedgerInMemory();
    return Effect.gen(function* () {
      const result = yield* (yield* Generation).write(writing, { text: "本文" });

      assert.deepStrictEqual(result.answer, answered({ summary: "まとめ" }));
      assert.deepStrictEqual(
        ledger.entries.map((e) => ({ role: e.role, purpose: e.purpose, version: e.version, model: e.model, usd: e.usd })),
        [{ role: "Generation", purpose: "test.summary", version: 2, model: "gemini-3-pro", usd: null }],
      );
    }).pipe(
      Effect.provide(
        meteredGeneration({ runId: "run-1", model: "gemini-3-pro", price }).pipe(
          Layer.provide(generationTest({ "test.summary": () => answered({ summary: "まとめ" }) }).layer),
          Layer.provide(ledger.layer),
        ),
      ),
    );
  });
});
