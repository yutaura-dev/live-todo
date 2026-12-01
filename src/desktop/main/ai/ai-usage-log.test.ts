import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { Calendar } from "../prioritizer.js";
import { AiUsageLog, usageDocuments } from "./ai-usage-log.js";

const layer = (today = "2026-12-01") =>
  AiUsageLog.layer.pipe(Layer.provideMerge(DocumentStore.layer), Layer.provide(Calendar.fixed({ today, timeZone: "Asia/Tokyo" })), Layer.provide(StoreDatabase.layer({ filename: ":memory:" })));

const counted = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe("AI の使用量の記録（ai-usage.value）", () => {
  it.effect("呼ぶたびに、この Mac の今日の行に足し、期間の費用として読める", () =>
    Effect.gen(function* () {
      const log = yield* AiUsageLog;
      yield* log.record({ use: "Generation", purpose: "plan.draft", platform: "anthropic", model: "claude-sonnet-5-5", usage: counted });
      yield* log.record({ use: "Generation", purpose: "plan.draft", platform: "anthropic", model: "claude-sonnet-5-5", usage: counted });
      const costs = yield* log.costs("今日");
      const generation = costs.uses.find((use) => use.use === "Generation")!;

      assert.deepStrictEqual({ from: costs.from, to: costs.to, calls: generation.rows[0]?.calls, input: generation.rows[0]?.inputTokens }, { from: "2026-12-01", to: "2026-12-01", calls: 2, input: 2000 });
      // (1000 × 2 + 200 × 10) × 2 = 8000（100 万トークンあたり）
      assert.closeTo(costs.totalUsd, 0.008, 1e-12);
    }).pipe(Effect.provide(layer())));

  it.effect("400 日より前の行は捨てる", () =>
    Effect.gen(function* () {
      const old = { day: "2025-10-27", use: "Decisions", purpose: "priority.level", platform: "openai-decisions", model: "gpt-6-luna", calls: 1, uncountedCalls: 0, inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } as const;
      const kept = { ...old, day: "2025-10-28" };
      yield* usageDocuments.save({ id: "old", ...old });
      yield* usageDocuments.save({ id: "kept", ...kept });
      yield* (yield* AiUsageLog).record({ use: "Decisions", purpose: "priority.level", platform: "openai-decisions", model: "gpt-6-luna", usage: counted });

      assert.deepStrictEqual([Option.isSome(yield* usageDocuments.find("old")), Option.isSome(yield* usageDocuments.find("kept"))], [false, true]);
    }).pipe(Effect.provide(layer("2026-12-01"))));

  it.effect("同時に呼んでも、足した回数を取りこぼさない（振り分けは並べて呼ぶため）", () =>
    Effect.gen(function* () {
      const log = yield* AiUsageLog;
      yield* Effect.forEach(Array.from({ length: 8 }), () => log.record({ use: "Decisions", purpose: "routing.fact-belongs-to-task", platform: "openai-decisions", model: "gpt-6-luna", usage: counted }), { concurrency: "unbounded" });

      assert.strictEqual((yield* log.costs("今日")).uses.find((use) => use.use === "Decisions")!.calls, 8);
    }).pipe(Effect.provide(layer())));
});
