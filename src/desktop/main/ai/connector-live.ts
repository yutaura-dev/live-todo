import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import { OpenAiClient, OpenAiDecisionModel, OpenAiLanguageModel } from "@effect/ai-openai";
import { type Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Decision, type DecisionModel, type LanguageModel } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import type { AiUse, Choice } from "../../../domain/ai-settings/ai-settings.js";
import { Decisions, decisionsFromModel } from "../../../llm/decision/decisions.js";
import { defineQuestion } from "../../../llm/decision/question.js";
import { Generation, generationFromModel } from "../../../llm/generation/generation.js";
import { defineWriting } from "../../../llm/generation/writing.js";
import type { AiUnreachableError } from "../../../llm/shared/errors.js";
import { MicrosoftDecisionModel } from "../../../core/judge/microsoft-decision-model.js";
import { AZURE_ENDPOINT_INVALID, AZURE_ENDPOINT_MISSING, isAzureEndpoint, platformOf } from "./catalog.js";
import { AiConnector, type ConnectResult } from "./connector.js";
import { AiEndpoints } from "./endpoints.js";
import { SecretVault } from "../secrets/secret-vault.js";

// 認証を確かめるための、いちばん小さい呼び出し（中身に意味はなく、答えが返れば通った）
const checkQuestion = defineQuestion({
  purpose: "ai-settings.check",
  version: 1,
  input: Schema.Struct({ text: Schema.String }),
  decisions: () => ({ ok: Decision.probability({ instructions: "この文は挨拶か" }) }),
});
const checkWriting = defineWriting({
  purpose: "ai-settings.check",
  version: 1,
  objectName: "check",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ reply: Schema.String }),
  instructions: () => "「はい」とだけ返してください",
});

const serviceOf = <I, S>(tag: Context.Service<I, S>) =>
  Effect.gen(function* () {
    return yield* tag;
  });

const unreachableMessage = (error: AiUnreachableError) =>
  error.reason === "Authentication"
    ? "認証が通りません。API キーを確かめてください"
    : error.reason === "Permission"
      ? "このモデルを使う権限がありません。API キーの権限を確かめてください"
      : `AI に届きませんでした（${error.reason}）。少し待ってから確かめ直してください`;

// v1 API は OpenAI 互換なので OpenAiClient の接続先だけを変える。公式の REST 例の api-key ヘッダでなく Bearer にする理由:
// OpenAI SDK に API キーを渡す公式の手順と同じで、Authorization は既定で伏せ字にされる（api-key は対象外）ため
const azureClient = (apiKey: Redacted.Redacted<string>, endpoint: string) => OpenAiClient.layer({ apiKey, apiUrl: `${endpoint}/openai/v1` });

const languageModelOf = (choice: Choice, apiKey: Redacted.Redacted<string>, endpoint: string | undefined): Layer.Layer<LanguageModel.LanguageModel> | null => {
  const model = choice.model ?? "";
  if (choice.platform === "anthropic") {
    return AnthropicLanguageModel.layer({ model, config: { max_tokens: 4096 } }).pipe(Layer.provide(AnthropicClient.layer({ apiKey })), Layer.provide(FetchHttpClient.layer));
  }
  if (choice.platform === "openai") return OpenAiLanguageModel.layer({ model }).pipe(Layer.provide(OpenAiClient.layer({ apiKey })), Layer.provide(FetchHttpClient.layer));
  if (choice.platform === "azure-openai" && endpoint !== undefined) {
    return OpenAiLanguageModel.layer({ model }).pipe(Layer.provide(azureClient(apiKey, endpoint)), Layer.provide(FetchHttpClient.layer));
  }
  return null;
};

const decisionModelOf = (choice: Choice, apiKey: Redacted.Redacted<string>, endpoint: string | undefined): Layer.Layer<DecisionModel.DecisionModel> | null => {
  const model = choice.model ?? "";
  if (choice.platform === "openai-decisions") return OpenAiDecisionModel.layer({ model }).pipe(Layer.provide(OpenAiClient.layer({ apiKey })), Layer.provide(FetchHttpClient.layer));
  if (endpoint === undefined) return null;
  if (choice.platform === "azure-openai") return OpenAiDecisionModel.layer({ model }).pipe(Layer.provide(azureClient(apiKey, endpoint)), Layer.provide(FetchHttpClient.layer));
  if (choice.platform === "microsoft-decision") return MicrosoftDecisionModel.layer({ endpoint, deployment: model, apiKey }).pipe(Layer.provide(FetchHttpClient.layer));
  return null;
};

/**
 * 実際の provider につなぐ。キーは渡されたもの、なければ SecretVault に預かったものを使い、renderer には渡さない。
 * commandSucceeds は Agent（CLI）があるかを確かめるため（テストでは差し替える）。
 */
export const liveConnector = (deps: { commandSucceeds: (command: string, args: ReadonlyArray<string>) => Effect.Effect<boolean> }) =>
  Layer.effect(
    AiConnector,
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      const endpoints = yield* AiEndpoints;
      const connect = Effect.fnUntraced(function* (
        use: AiUse,
        choice: Choice,
        options: { verify: boolean; apiKey?: Redacted.Redacted<string>; endpoint?: string },
      ): Effect.fn.Return<ConnectResult> {
        const platform = platformOf(use, choice.platform);
        if (platform === undefined) return { ok: false, message: "選べない AI です" };
        const credential = platform.credential;
        let endpoint: string | undefined;
        // 起動したときも、画面から来たときも、Azure のホスト以外には API キーを送らない
        if (credential?.endpoint === true) {
          endpoint = options.endpoint ?? Option.getOrUndefined(yield* endpoints.get(credential.id));
          if (endpoint === undefined) return { ok: false, message: AZURE_ENDPOINT_MISSING };
          if (!isAzureEndpoint(endpoint)) return { ok: false, message: AZURE_ENDPOINT_INVALID };
        }
        const key = credential === null ? Option.none() : options.apiKey !== undefined ? Option.some(options.apiKey) : yield* vault.get(credential.secret);
        if (credential !== null && (Option.isNone(key) || Redacted.value(key.value).trim() === "")) return { ok: false, message: `${credential.label} の API キーを入れてください` };
        const apiKey = Option.getOrElse(key, () => Redacted.make(""));

        if (use === "decisions") {
          const model = decisionModelOf(choice, apiKey, endpoint);
          if (model === null) return { ok: false, message: "選べない AI です" };
          const decisions = yield* Effect.provide(serviceOf(Decisions), decisionsFromModel.pipe(Layer.provide(model)));
          if (options.verify) {
            const failed = yield* decisions.ask(checkQuestion, { text: "こんにちは" }).pipe(
              Effect.as(null),
              Effect.catchTag("AiUnreachableError", (error) => Effect.succeed(unreachableMessage(error))),
            );
            if (failed !== null) return { ok: false, message: failed };
          }
          return { ok: true, connected: { decisions } };
        }

        if (use === "generation") {
          const model = languageModelOf(choice, apiKey, endpoint);
          if (model === null) return { ok: false, message: "選べない AI です" };
          const generation = yield* Effect.provide(serviceOf(Generation), generationFromModel.pipe(Layer.provide(model)));
          if (options.verify) {
            const failed = yield* generation.write(checkWriting, { text: "確かめ" }).pipe(
              Effect.as(null),
              Effect.catchTag("AiUnreachableError", (error) => Effect.succeed(unreachableMessage(error))),
            );
            if (failed !== null) return { ok: false, message: failed };
          }
          return { ok: true, connected: { generation } };
        }

        // Agent は呼ぶ口がまだないので、CLI があることだけを確かめる
        if (!options.verify) return { ok: true, connected: {} };
        const found = yield* deps.commandSucceeds("claude", ["--version"]);
        return found ? { ok: true, connected: {} } : { ok: false, message: "claude コマンドが見つかりません。Claude Code を入れて、ログインしてください" };
      });
      return AiConnector.of({ connect: (use, choice, options) => connect(use, choice, options ?? { verify: true }) });
    }),
  );
