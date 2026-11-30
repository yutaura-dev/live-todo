import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import { SecretVault } from "../secrets/secret-vault.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { liveConnector, unreachableMessage } from "./connector-live.js";
import { AiConnector } from "./connector.js";
import { AiEndpoints } from "./endpoints.js";

const connect = (...args: Parameters<AiConnector["Service"]["connect"]>) =>
  Effect.gen(function* () {
    return yield* (yield* AiConnector).connect(...args);
  });

const commandsOk = () => Effect.succeed(true);
const live = (commandSucceeds: () => Effect.Effect<boolean>, stored: Record<string, string> = {}, endpoints: Record<string, string> = {}) =>
  liveConnector({ commandSucceeds }).pipe(Layer.provide(SecretVault.memory(stored)), Layer.provide(AiEndpoints.memory(endpoints)));
const AZURE_KEY = { LIVE_TODO_SECRET_LLM_AZURE_OPENAI_API_KEY: "az-key" };
const AZURE_ENDPOINT = "https://my-resource.openai.azure.com";
const commandsMissing = () => Effect.succeed(false);

describe("AI につなぐ口（実 API は呼ばない範囲）", () => {
  it.effect("API キーを預かっていなければ、画面で入れるよう伝える（API は呼ばない）", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("decisions", { platform: "openai-decisions", model: "gpt-6-luna" }, { verify: true }), {
        ok: false,
        message: "OpenAI の API キーを入れてください",
      });
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("渡したキーがあれば、預かっていなくてもそのキーでつなぐ（預ける前に確かめるため）", () =>
    Effect.gen(function* () {
      const result = yield* connect("decisions", { platform: "openai-decisions", model: "gpt-6-luna" }, { verify: false, apiKey: Redacted.make("sk-entered") });
      assert.isTrue(result.ok && result.connected.decisions !== undefined);
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("一覧にない AI にはつながない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("decisions", { platform: "somewhere", model: null }, { verify: false }), { ok: false, message: "選べない AI です" });
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("確かめずにつなぐだけなら、預かったキーで API を呼ばずに Decisions を用意する（起動したとき）", () =>
    Effect.gen(function* () {
      const result = yield* connect("decisions", { platform: "openai-decisions", model: "gpt-6-luna" }, { verify: false });
      assert.isTrue(result.ok && result.connected.decisions !== undefined);
    }).pipe(Effect.provide(live(commandsOk, { LIVE_TODO_SECRET_LLM_OPENAI_API_KEY: "test-key" }))));

  it.effect("Claude Code は、claude コマンドが動けば通る", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("agent", { platform: "claude-code", model: null }, { verify: true }), { ok: true, connected: {} });
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("claude コマンドがなければ、入れるよう伝える", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("agent", { platform: "claude-code", model: null }, { verify: true }), {
        ok: false,
        message: "claude コマンドが見つかりません。Claude Code を入れて、ログインしてください",
      });
    }).pipe(Effect.provide(live(commandsMissing))));

  it.effect("Azure のエンドポイントを預かっていなければ、入れるよう伝える（API は呼ばない）", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("generation", { platform: "azure-openai", model: "my-gpt" }, { verify: true }), {
        ok: false,
        message: "Azure のエンドポイントを入れてください",
      });
    }).pipe(Effect.provide(live(commandsOk, AZURE_KEY))));

  it.effect("Azure のホストでないエンドポイントには、API キーを送らない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* connect("decisions", { platform: "microsoft-decision", model: "Decision-1.1" }, { verify: true, endpoint: "https://attacker.example.com" }), {
        ok: false,
        message: "Azure のエンドポイント（https://<リソース名>.openai.azure.com など）を入れてください",
      });
    }).pipe(Effect.provide(live(commandsOk, AZURE_KEY))));

  it.effect("預かった Azure のエンドポイントとキーで、Azure OpenAI の Generation を用意する（起動したとき）", () =>
    Effect.gen(function* () {
      const result = yield* connect("generation", { platform: "azure-openai", model: "my-gpt" }, { verify: false });
      assert.isTrue(result.ok && result.connected.generation !== undefined);
    }).pipe(Effect.provide(live(commandsOk, AZURE_KEY, { azure: AZURE_ENDPOINT }))));

  it.effect("渡した Azure のエンドポイントとキーで、Azure OpenAI の Decisions を用意する", () =>
    Effect.gen(function* () {
      const result = yield* connect("decisions", { platform: "azure-openai", model: "gpt-6-luna" }, { verify: false, apiKey: Redacted.make("az-entered"), endpoint: AZURE_ENDPOINT });
      assert.isTrue(result.ok && result.connected.decisions !== undefined);
    }).pipe(Effect.provide(live(commandsOk))));

  it.effect("Microsoft-Decision も、同じ Azure の認証情報で Decisions を用意する", () =>
    Effect.gen(function* () {
      const result = yield* connect("decisions", { platform: "microsoft-decision", model: "Decision-1.1" }, { verify: false });
      assert.isTrue(result.ok && result.connected.decisions !== undefined);
    }).pipe(Effect.provide(live(commandsOk, AZURE_KEY, { azure: AZURE_ENDPOINT }))));
});

describe("確かめが通らなかったときに見せる言葉", () => {
  const error = (reason: AiUnreachableError["reason"], detail?: string) => new AiUnreachableError({ role: "Generation", purpose: "ai-settings.check", reason, ...(detail === undefined ? {} : { detail }) });

  it("AI がリクエストを断ったら、待っても直らないので、provider の理由と見直すところを見せる", () => {
    const message = unreachableMessage(error("Request", "Unsupported parameter: 'text.format'"));
    assert.include(message, "Unsupported parameter: 'text.format'");
    assert.include(message, "対応しているか確かめてください");
    assert.notInclude(message, "少し待って");
  });

  it("理由の分からない断り（見つからない など）も、provider の理由を見せて設定を見直してもらう", () => {
    const message = unreachableMessage(error("Unknown", "DeploymentNotFound"));
    assert.include(message, "DeploymentNotFound");
    assert.include(message, "モデル（デプロイメント名）");
    assert.notInclude(message, "少し待って");
  });

  it("通信できない・混んでいるだけなら、待ってから確かめ直してもらう", () => {
    assert.include(unreachableMessage(error("Network")), "少し待ってから");
    assert.include(unreachableMessage(error("RateLimit")), "少し待ってから");
  });

  it("認証が通らない・権限がないときは、今までどおりキーを確かめてもらう", () => {
    assert.strictEqual(unreachableMessage(error("Authentication")), "認証が通りません。API キーを確かめてください");
    assert.strictEqual(unreachableMessage(error("Permission")), "このモデルを使う権限がありません。API キーの権限を確かめてください");
  });
});
