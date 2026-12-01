import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { AiSettingsStore } from "./ai-settings-store.js";
import { StoreDatabase } from "./database.js";
import { aiSettings } from "./schema.js";

const layer = AiSettingsStore.layer.pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));

describe("AiSettingsStore（AI 設定を 1 つ保存する）", () => {
  it.effect("保存した設定を、そのまま読み出す", () =>
    Effect.gen(function* () {
      const store = yield* AiSettingsStore;
      const settings = {
        status: "初期設定中" as const,
        uses: { decisions: { platform: "azure-openai", model: "my-deployment" }, generation: null, agent: null },
        problem: null,
        profile: "移行チームのリードではない",
      };
      yield* store.save(settings);
      assert.deepStrictEqual(yield* store.load(), settings);
    }).pipe(Effect.provide(layer)));

  it.effect("プラットフォームを provider と呼んでいた版で保存した設定も読み、初期設定中に戻さない", () =>
    Effect.gen(function* () {
      const db = yield* StoreDatabase;
      const legacy = {
        status: "使える",
        uses: {
          decisions: { provider: "openai-decisions", model: "gpt-6-luna" },
          generation: { provider: "anthropic", model: "claude-sonnet-5-5" },
          agent: { provider: "claude-code", model: null },
        },
        problem: null,
      };
      yield* db.insert(aiSettings).values({ id: 1, settings: JSON.stringify(legacy) }).pipe(Effect.orDie);
      assert.deepStrictEqual(yield* (yield* AiSettingsStore).load(), {
        status: "使える",
        uses: {
          decisions: { platform: "openai-decisions", model: "gpt-6-luna" },
          generation: { platform: "anthropic", model: "claude-sonnet-5-5" },
          agent: { platform: "claude-code", model: null },
        },
        problem: null,
      });
    }).pipe(Effect.provide(layer)));

  it.effect("読めない設定は、初期設定からやり直してもらう", () =>
    Effect.gen(function* () {
      const db = yield* StoreDatabase;
      yield* db.insert(aiSettings).values({ id: 1, settings: "{broken" }).pipe(Effect.orDie);
      assert.strictEqual((yield* (yield* AiSettingsStore).load()).status, "初期設定中");
    }).pipe(Effect.provide(layer)));
});
