import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import { SecretVault } from "../secrets/secret-vault.js";
import { liveConnector } from "./connector-live.js";
import { AiConnector } from "./connector.js";

const connect = (...args: Parameters<AiConnector["Service"]["connect"]>) =>
  Effect.gen(function* () {
    return yield* (yield* AiConnector).connect(...args);
  });

const commandsOk = () => Effect.succeed(true);
const live = (commandSucceeds: () => Effect.Effect<boolean>, stored: Record<string, string> = {}) => liveConnector({ commandSucceeds }).pipe(Layer.provide(SecretVault.memory(stored)));
const commandsMissing = () => Effect.succeed(false);

describe("AI につなぐ口（実 API は呼ばない範囲）", () => {
  it.effect("API キーを預かっていなければ、画面で入れるよう伝える（API は呼ばない）", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("decisions", { provider: "openai-decisions", model: "gpt-6-luna" }, { verify: true }), {
        ok: false,
        message: "OpenAI の API キーを入れてください",
      });
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("渡したキーがあれば、預かっていなくてもそのキーでつなぐ（預ける前に確かめるため）", () =>
    Effect.gen(function* () {
      const result = yield* connect("decisions", { provider: "openai-decisions", model: "gpt-6-luna" }, { verify: false, apiKey: Redacted.make("sk-entered") });
      assert.isTrue(result.ok && result.connected.decisions !== undefined);
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("一覧にない AI にはつながない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("decisions", { provider: "somewhere", model: null }, { verify: false }), { ok: false, message: "選べない AI です" });
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("確かめずにつなぐだけなら、預かったキーで API を呼ばずに Decisions を用意する（起動したとき）", () =>
    Effect.gen(function* () {
      const result = yield* connect("decisions", { provider: "openai-decisions", model: "gpt-6-luna" }, { verify: false });
      assert.isTrue(result.ok && result.connected.decisions !== undefined);
    }).pipe(Effect.provide(live(commandsOk, { LIVE_TODO_SECRET_LLM_OPENAI_API_KEY: "test-key" }))));

  it.effect("Claude Code は、claude コマンドが動けば通る", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("agent", { provider: "claude-code", model: null }, { verify: true }), { ok: true, connected: {} });
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("claude コマンドがなければ、入れるよう伝える", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("agent", { provider: "claude-code", model: null }, { verify: true }), {
        ok: false,
        message: "claude コマンドが見つかりません。Claude Code を入れて、ログインしてください",
      });
    }).pipe(Effect.provide(live(commandsMissing))));
});
