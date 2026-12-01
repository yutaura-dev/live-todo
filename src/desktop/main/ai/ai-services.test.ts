import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { priorityLevelQuestion } from "../../../llm/decision/questions/index.js";
import { Decisions, type DecisionResult } from "../../../llm/decision/decisions.js";
import { Generation, type GenerationResult } from "../../../llm/generation/generation.js";
import { taskDraftWriting } from "../../../llm/generation/writings/index.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import type { Usage } from "../../../llm/shared/record.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { Calendar } from "../prioritizer.js";
import { AiServices } from "./ai-services.js";
import { AiUsageLog } from "./ai-usage-log.js";

const usage: Usage = { inputTokens: 1200, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null };

const decisions = (reachable: boolean) =>
  Decisions.of({
    ask: (question) =>
      reachable
        ? Effect.succeed({ answers: {}, record: { role: "Decisions", purpose: question.purpose, version: question.version, modelId: null, answers: {}, usage } } as unknown as DecisionResult<never>)
        : Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: question.purpose, reason: "Network" })),
  });
const generation = Generation.of({
  write: (writing) =>
    Effect.succeed({ answer: { _tag: "Unanswered", reason: "Invalid" }, record: { role: "Generation", purpose: writing.purpose, version: writing.version, modelId: null, answers: {}, usage: { inputTokens: 500, outputTokens: 80, cacheReadTokens: 100, cacheWriteTokens: 0 } } } as unknown as GenerationResult<never>),
});

const layer = AiServices.live.pipe(
  Layer.provideMerge(AiUsageLog.layer),
  Layer.provide(DocumentStore.layer),
  Layer.provide(Calendar.fixed({ today: "2026-12-01", timeZone: "Asia/Tokyo" })),
  Layer.provide(StoreDatabase.layer({ filename: ":memory:" })),
);

const install = (reachable: boolean) =>
  Effect.gen(function* () {
    const ai = yield* AiServices;
    yield* ai.install("decisions", { decisions: decisions(reachable) }, { platform: "azure-openai", model: "gpt-6-luna" });
    yield* ai.install("generation", { generation }, { platform: "anthropic", model: "claude-haiku-5-5" });
    yield* ai.setActive(true);
    return ai;
  });

describe("AiServices（呼んだ AI の使用量を数える）", () => {
  it.effect("Decisions と Generation を呼ぶと、選んだプラットフォーム・モデルと用途の行に、回数とトークン数を足す（答えなかった回も数える）", () =>
    Effect.gen(function* () {
      const ai = yield* install(true);
      yield* Option.getOrThrow(yield* ai.decisions).ask(priorityLevelQuestion, {} as never);
      yield* Option.getOrThrow(yield* ai.generation).write(taskDraftWriting, {} as never);
      const costs = yield* (yield* AiUsageLog).costs("今日");

      assert.deepStrictEqual(
        costs.uses.map((use) => use.rows.map((row) => ({ use: row.use, purpose: row.purpose, platform: row.platform, model: row.model, calls: row.calls, input: row.inputTokens, read: row.cacheReadTokens }))),
        [
          [{ use: "Decisions", purpose: priorityLevelQuestion.purpose, platform: "azure-openai", model: "gpt-6-luna", calls: 1, input: 1200, read: 0 }],
          [{ use: "Generation", purpose: taskDraftWriting.purpose, platform: "anthropic", model: "claude-haiku-5-5", calls: 1, input: 500, read: 100 }],
        ],
      );
    }).pipe(Effect.provide(layer)));

  it.effect("届かなかった呼び出しは数えない（provider が課金しないため）", () =>
    Effect.gen(function* () {
      const ai = yield* install(false);
      yield* Option.getOrThrow(yield* ai.decisions).ask(priorityLevelQuestion, {} as never).pipe(Effect.ignore);

      assert.strictEqual((yield* (yield* AiUsageLog).costs("今日")).uses.find((use) => use.use === "Decisions")!.calls, 0);
    }).pipe(Effect.provide(layer)));
});
