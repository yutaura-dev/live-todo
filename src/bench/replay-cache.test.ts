import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Option, Schema } from "effect";
import { Decision } from "effect/ai";
import { Decisions } from "../llm/decision/decisions.js";
import { defineQuestion } from "../llm/decision/question.js";
import { decisionsTest, probability } from "../llm/decision/test-double.js";
import { AiUnreachableError } from "../llm/shared/errors.js";
import { cachedDecisions, ReplayCache } from "./replay-cache.js";
import { costLedgerInMemory, replayCacheInMemory } from "./test-double.js";

const questionOf = (options: { version?: number; instructions?: string } = {}) =>
  defineQuestion({
    purpose: "test.is-urgent",
    version: options.version ?? 1,
    input: Schema.Struct({ text: Schema.String }),
    decisions: () => ({ urgent: Decision.probability({ instructions: options.instructions ?? "急ぎか" }) }),
  });

const ask = (question: ReturnType<typeof questionOf>, text: string) =>
  Effect.gen(function* () {
    return yield* (yield* Decisions).ask(question, { text });
  });

function harness(options: { model?: string; answer?: () => ReturnType<typeof probability> | Effect.Effect<never, AiUnreachableError> } = {}) {
  const inner = decisionsTest({ "test.is-urgent": () => (options.answer === undefined ? { urgent: probability(0.9) } : Effect.map(options.answer() as Effect.Effect<never, AiUnreachableError>, () => ({}))) });
  const cache = replayCacheInMemory();
  const ledger = costLedgerInMemory();
  const layer = (model: string, trial = 1) =>
    cachedDecisions({ runId: "run-1", model, trial }).pipe(Layer.provide(inner.layer), Layer.provide(cache.layer), Layer.provide(ledger.layer));
  return { inner, cache, ledger, layer };
}

describe("呼んだ結果をキャッシュする Decisions", () => {
  it.effect("同じ問い・版・モデル・入力なら、2 回目は AI を呼ばずに前の答えを返す", () => {
    const h = harness();
    return Effect.gen(function* () {
      const first = yield* ask(questionOf(), "今日中に返事がほしい");
      const second = yield* ask(questionOf(), "今日中に返事がほしい");

      assert.strictEqual(h.inner.calls.length, 1);
      assert.deepStrictEqual(second, first);
    }).pipe(Effect.provide(h.layer("gpt-6-luna")));
  });

  it.effect("入力が違えば呼ぶ", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* ask(questionOf(), "今日中に返事がほしい");
      yield* ask(questionOf(), "来月でよい");

      assert.strictEqual(h.inner.calls.length, 2);
    }).pipe(Effect.provide(h.layer("gpt-6-luna")));
  });

  it.effect("版が違えば呼ぶ", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* ask(questionOf({ version: 1 }), "今日中に返事がほしい");
      yield* ask(questionOf({ version: 2 }), "今日中に返事がほしい");

      assert.strictEqual(h.inner.calls.length, 2);
    }).pipe(Effect.provide(h.layer("gpt-6-luna")));
  });

  it.effect("問いの文面が違えば、版が同じでも呼ぶ（版を上げ忘れても古い答えを使わない）", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* ask(questionOf({ instructions: "急ぎか" }), "今日中に返事がほしい");
      yield* ask(questionOf({ instructions: "今日中に手を付けるべきか" }), "今日中に返事がほしい");

      assert.strictEqual(h.inner.calls.length, 2);
    }).pipe(Effect.provide(h.layer("gpt-6-luna")));
  });

  it.effect("モデルが違えば呼ぶ", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* ask(questionOf(), "今日中に返事がほしい").pipe(Effect.provide(h.layer("gpt-6-luna")));
      yield* ask(questionOf(), "今日中に返事がほしい").pipe(Effect.provide(h.layer("other-model")));

      assert.strictEqual(h.inner.calls.length, 2);
    });
  });

  it.effect("試行の番号が違えば呼ぶ（同じ入力を何回か聞いて、答えの揺れを測るため）", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* ask(questionOf(), "今日中に返事がほしい").pipe(Effect.provide(h.layer("gpt-6-luna", 1)));
      yield* ask(questionOf(), "今日中に返事がほしい").pipe(Effect.provide(h.layer("gpt-6-luna", 2)));
      yield* ask(questionOf(), "今日中に返事がほしい").pipe(Effect.provide(h.layer("gpt-6-luna", 2)));

      assert.strictEqual(h.inner.calls.length, 2);
    });
  });

  it.effect("キャッシュから返したときも、費用 0 として台帳に記録する", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* ask(questionOf(), "今日中に返事がほしい");
      yield* ask(questionOf(), "今日中に返事がほしい");

      assert.deepStrictEqual(
        h.ledger.entries.map((e) => ({ outcome: e.outcome, usd: e.usd, purpose: e.purpose, version: e.version, model: e.model })),
        [{ outcome: "キャッシュから", usd: 0, purpose: "test.is-urgent", version: 1, model: "gpt-6-luna" }],
      );
    }).pipe(Effect.provide(h.layer("gpt-6-luna")));
  });

  it.effect("届かなかった呼び出しはキャッシュせず、次はもう一度呼ぶ", () => {
    const h = harness({ answer: () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: "test.is-urgent", reason: "Network" })) });
    return Effect.gen(function* () {
      yield* Effect.flip(ask(questionOf(), "今日中に返事がほしい"));
      yield* Effect.flip(ask(questionOf(), "今日中に返事がほしい"));

      assert.strictEqual(h.inner.calls.length, 2);
    }).pipe(Effect.provide(h.layer("gpt-6-luna")));
  });
});

describe("キャッシュのファイル", () => {
  it.effect("書いた答えを、作り直したキャッシュから読める（次に走らせるときも呼ばずに済む）", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${yield* fs.makeTempDirectoryScoped()}/cache.jsonl`;
      const entry = {
        key: "k1",
        purpose: "test.is-urgent",
        version: 1,
        model: "gpt-6-luna",
        answers: { urgent: { _tag: "Answered", value: { probability: 0.9 } } },
        record: { role: "Decisions" as const, purpose: "test.is-urgent", version: 1, modelId: null, answers: {}, usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: null, cacheWriteTokens: null } },
      };
      yield* Effect.gen(function* () {
        yield* (yield* ReplayCache).put(entry);
      }).pipe(Effect.provide(ReplayCache.file(path)));

      const read = yield* Effect.gen(function* () {
        return yield* (yield* ReplayCache).get("k1");
      }).pipe(Effect.provide(ReplayCache.file(path)));

      assert.deepStrictEqual(read, Option.some(entry));
    }).pipe(Effect.provide(NodeFileSystem.layer)));
});
