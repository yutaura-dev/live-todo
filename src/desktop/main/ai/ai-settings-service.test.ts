import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import * as Spec from "../../../../specs/ai-settings.spec.ts";
import { factBelongsToTaskQuestion } from "../../../llm/decision/questions/index.js";
import { decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { Decisions } from "../../../llm/decision/decisions.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { StoreDatabase } from "../../../store/database.js";
import { AiSettingsStore } from "../../../store/ai-settings-store.js";
import { AiSettingsService } from "./ai-settings-service.js";
import { AiConnector, type Connected } from "./connector.js";
import { AiServices } from "./ai-services.js";
import { AiUsageLog } from "./ai-usage-log.js";
import { AiEndpoints } from "./endpoints.js";
import { DocumentStore } from "../../../store/document-store.js";
import { SecretCipher, SecretVault } from "../secrets/secret-vault.js";

const OPENAI = "LIVE_TODO_SECRET_LLM_OPENAI_API_KEY";
const ANTHROPIC = "LIVE_TODO_SECRET_LLM_ANTHROPIC_API_KEY";
const AZURE = "LIVE_TODO_SECRET_LLM_AZURE_OPENAI_API_KEY";
const AZURE_ENDPOINT = "https://my-resource.openai.azure.com";
/** 初めから両方のプロバイダのキーを預かっている（キーの扱いを見ないテスト用） */
const storedKeys = () => SecretVault.memory({ [OPENAI]: "sk-stored", [ANTHROPIC]: "sk-ant-stored" });
/** キーチェーンが使えない（預けられない）預かり先 */
const keychainUnavailable = SecretVault.layer({}).pipe(Layer.provide(Layer.mergeAll(DocumentStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" }))), SecretCipher.unavailable)));
type Call = { use: string; verify: boolean; apiKey: string | null; endpoint?: string; choice?: unknown };

const fakeDecisions = decisionsTest({ [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }) });

/** つなぐ口の差し替え。failing に書いた使い道は通らない。calls に、どの使い道をどのキーで確かめたかを残す */
const fakeConnector = (failing: ReadonlySet<string> = new Set(), calls: Array<Call> = []) =>
  Layer.effect(
    AiConnector,
    Effect.gen(function* () {
      const decisions = yield* Decisions;
      return AiConnector.of({
        connect: (use, choice, options) =>
          Effect.sync(
            () =>
              void calls.push({
                use,
                verify: options?.verify ?? true,
                apiKey: options?.apiKey === undefined ? null : Redacted.value(options.apiKey),
                ...(options?.endpoint === undefined ? {} : { endpoint: options.endpoint }),
                ...(choice.platform.startsWith("azure") || choice.platform === "microsoft-decision" || choice.model?.includes("custom") ? { choice } : {}),
              }),
          ).pipe(
            Effect.as(
              failing.has(use)
                ? ({ ok: false, message: "認証が通りません。API キーを確かめてください" } as const)
                : ({ ok: true, connected: (use === "decisions" ? { decisions } : {}) as Connected } as const),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(fakeDecisions.layer));

const layerWith = (failing?: ReadonlySet<string>, options: { calls?: Array<Call>; vault?: Layer.Layer<SecretVault>; endpoints?: Layer.Layer<AiEndpoints> } = {}) =>
  AiSettingsService.layer.pipe(
    Layer.provideMerge(AiServices.live.pipe(Layer.provide(AiUsageLog.discard))),
    Layer.provide(fakeConnector(failing, options.calls)),
    Layer.provideMerge(options.vault ?? storedKeys()),
    Layer.provideMerge(options.endpoints ?? AiEndpoints.memory()),
    Layer.provide(AiSettingsStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" })))),
  );

const configureAll = Effect.gen(function* () {
  const service = yield* AiSettingsService;
  yield* service.configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna" });
  yield* service.configure("generation", { platform: "anthropic", model: "claude-sonnet-5-5" });
  return yield* service.configure("agent", { platform: "claude-code" });
});

describe("AiSettingsService（AI 設定を確かめて保存し、使える AI をつなぐ）", () => {
  it.effect("初めは初期設定中で、使い道ごとに選べるプラットフォームの一覧を返す", () =>
    Effect.gen(function* () {
      const view = yield* (yield* AiSettingsService).view();
      assert.strictEqual(view.status, "初期設定中");
      assert.deepStrictEqual(view.uses.decisions.platforms.map((platform) => platform.id), ["openai-decisions", "azure-openai", "microsoft-decision"]);
      assert.deepStrictEqual(view.uses.generation.platforms.map((platform) => platform.id), ["anthropic", "openai", "azure-openai"]);
      assert.deepStrictEqual(view.uses.agent.platforms.map((platform) => platform.id), ["claude-code"]);
      assert.strictEqual(view.uses.decisions.selected, null);
    }).pipe(Effect.provide(layerWith())));

  it.effect("3 つとも確かめて通ったら使えるにし、Decisions をつなぐ", () =>
    Effect.gen(function* () {
      const reply = yield* configureAll;
      assert.deepStrictEqual(reply.ok ? reply.value.status : reply, "使える");
      assert.isTrue(Option.isSome(yield* (yield* AiServices).decisions));
    }).pipe(Effect.provide(layerWith())));

  it.effect("確かめて通らなければ設定せず、何をすればよいかを返す", () =>
    Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna" });
      assert.deepStrictEqual(reply, { ok: false, reason: "認証が通りません。API キーを確かめてください" });
      assert.strictEqual((yield* (yield* AiSettingsService).view()).uses.decisions.selected, null);
    }).pipe(Effect.provide(layerWith(new Set(["decisions"])))));

  it.effect("一覧にないプラットフォームは選べない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* AiSettingsService).configure("decisions", { platform: "unknown" }), { ok: false, reason: "選べない AI です" });
    }).pipe(Effect.provide(layerWith())));

  it.effect("使えるようになるまでは、AI を呼ばない（3 つとも揃うまで Decisions を渡さない）", () =>
    Effect.gen(function* () {
      yield* (yield* AiSettingsService).configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna" });
      assert.isTrue(Option.isNone(yield* (yield* AiServices).decisions));
    }).pipe(Effect.provide(layerWith())));

  it.effect("呼んだときに認証が通らなかったら、使えないにして AI を外す（直すまでアプリを止める）", () =>
    Effect.gen(function* () {
      yield* configureAll;
      yield* (yield* AiServices).reportUnreachable(new AiUnreachableError({ role: "Decisions", purpose: "x", reason: "Authentication" }));
      const view = yield* (yield* AiSettingsService).view();
      assert.deepStrictEqual({ status: view.status, problem: view.problem }, { status: "使えない", problem: { use: "Decisions", reason: "API キーが切れた" } });
      assert.isTrue(Option.isNone(yield* (yield* AiServices).decisions));
    }).pipe(Effect.provide(layerWith())));

  it.effect("呼んだときに認証が通らなくて使えないにしたら、画面に知らせる（再起動しなくても設定の画面だけにするため）", () =>
    Effect.gen(function* () {
      yield* configureAll;
      let told = 0;
      yield* (yield* AiSettingsService).onChanged(() => void (told += 1));
      yield* (yield* AiServices).reportUnreachable(new AiUnreachableError({ role: "Decisions", purpose: "x", reason: "Authentication" }));
      assert.strictEqual(told, 1);
    }).pipe(Effect.provide(layerWith())));

  it.effect("起動したときにつなげなかった使い道があれば、保存してある設定が使えるでも AI を渡さない（fail closed）", () =>
    Effect.gen(function* () {
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live.pipe(Layer.provide(AiUsageLog.discard))), Layer.provide(fakeConnector()), Layer.provide(storedKeys()), Layer.provide(AiEndpoints.memory()))));
      const restarted = yield* Effect.gen(function* () {
        const ai = yield* AiServices;
        return { active: yield* ai.active, decisions: Option.isSome(yield* ai.decisions) };
      }).pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live.pipe(Layer.provide(AiUsageLog.discard))), Layer.provide(fakeConnector(new Set(["generation"]))), Layer.provide(storedKeys()), Layer.provide(AiEndpoints.memory()))));
      assert.deepStrictEqual(restarted, { active: false, decisions: false });
    }).pipe(Effect.provide(AiSettingsStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" }))))));

  it.effect("起動したときにつなげなかった使い道があれば、使えないにして、どの使い道でなぜかを画面に出す", () =>
    Effect.gen(function* () {
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live.pipe(Layer.provide(AiUsageLog.discard))), Layer.provide(fakeConnector()), Layer.provide(storedKeys()), Layer.provide(AiEndpoints.memory()))));
      const view = yield* Effect.gen(function* () {
        return yield* (yield* AiSettingsService).view();
      }).pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live.pipe(Layer.provide(AiUsageLog.discard))), Layer.provide(fakeConnector(new Set(["generation"]))), Layer.provide(storedKeys()), Layer.provide(AiEndpoints.memory()))));
      assert.deepStrictEqual({ status: view.status, problem: view.problem }, { status: "使えない", problem: { use: "Generation", reason: "API キーが切れた" } });
    }).pipe(Effect.provide(AiSettingsStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" }))))));

  it.effect("呼んだときに権限がないと断られたら、理由を「権限がない」にして使えないにする", () =>
    Effect.gen(function* () {
      yield* configureAll;
      yield* (yield* AiServices).reportUnreachable(new AiUnreachableError({ role: "Generation", purpose: "x", reason: "Permission" }));
      const view = yield* (yield* AiSettingsService).view();
      assert.deepStrictEqual({ status: view.status, problem: view.problem }, { status: "使えない", problem: { use: "Generation", reason: "権限がない" } });
    }).pipe(Effect.provide(layerWith())));

  it.effect("認証が通らなかったのと別の使い道を設定し直しても、通らない使い道が残っていれば使えないのままにする（fail closed）", () =>
    Effect.gen(function* () {
      yield* configureAll;
      const ai = yield* AiServices;
      const service = yield* AiSettingsService;
      yield* ai.reportUnreachable(new AiUnreachableError({ role: "Decisions", purpose: "x", reason: "Authentication" }));
      const other = yield* service.configure("generation", { platform: "anthropic", model: "claude-sonnet-5-5" });
      assert.deepStrictEqual(other.ok ? [other.value.status, other.value.problem] : other, ["使えない", { use: "Decisions", reason: "API キーが切れた" }]);
      assert.isFalse(yield* ai.active);
      const fixed = yield* service.configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna" });
      assert.deepStrictEqual(fixed.ok ? [fixed.value.status, fixed.value.problem] : fixed, ["使える", null]);
      assert.isTrue(yield* ai.active);
    }).pipe(Effect.provide(layerWith())));

  it.effect("起動したときにつなげなかった使い道を直すまでは、ほかの使い道を設定し直しても AI を渡さない", () => {
    const failing = new Set(["generation"]);
    return Effect.gen(function* () {
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live.pipe(Layer.provide(AiUsageLog.discard))), Layer.provide(fakeConnector()), Layer.provide(storedKeys()), Layer.provide(AiEndpoints.memory()))));
      const restarted = AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live.pipe(Layer.provide(AiUsageLog.discard))), Layer.provide(fakeConnector(failing)), Layer.provide(storedKeys()), Layer.provide(AiEndpoints.memory()));
      const result = yield* Effect.gen(function* () {
        const service = yield* AiSettingsService;
        const ai = yield* AiServices;
        const other = yield* service.configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna" });
        const before = { status: other.ok ? other.value.status : other, active: yield* ai.active };
        failing.delete("generation");
        const fixed = yield* service.configure("generation", { platform: "anthropic", model: "claude-sonnet-5-5" });
        return { before, after: { status: fixed.ok ? fixed.value.status : fixed, active: yield* ai.active } };
      }).pipe(Effect.provide(restarted));
      assert.deepStrictEqual(result, { before: { status: "使えない", active: false }, after: { status: "使える", active: true } });
    }).pipe(Effect.provide(AiSettingsStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" })))));
  });

  it.effect("通信できなかっただけなら、使えないにはしない（次にやり直す）", () =>
    Effect.gen(function* () {
      yield* configureAll;
      yield* (yield* AiServices).reportUnreachable(new AiUnreachableError({ role: "Decisions", purpose: "x", reason: "Network" }));
      assert.strictEqual((yield* (yield* AiSettingsService).view()).status, "使える");
    }).pipe(Effect.provide(layerWith())));
});

describe(specOf(Spec.describeYourself) + "（あなたについてを保存して、画面に見せる）", () => {
  it.effect("書いたあなたについてを保存し、画面に返す。500 字を超えたら保存しない", () =>
    Effect.gen(function* () {
      const service = yield* AiSettingsService;
      const saved = yield* service.describeYourself("移行チームのリードではない");
      const tooLong = yield* service.describeYourself("あ".repeat(501));
      assert.deepStrictEqual([saved.ok ? saved.value.profile : saved, tooLong.ok, (yield* service.view()).profile], ["移行チームのリードではない", false, "移行チームのリードではない"]);
    }).pipe(Effect.provide(layerWith())));
});

describe(specOf(Spec.configure) + "（API キーを画面で受け取り、預かる）", () => {
  it.effect(specOf(Spec.configure, "認証情報を預かっているか、いま入れたときだけ（認証情報の要らない AI は除く）"), () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna" });
      assert.deepStrictEqual(reply, { ok: false, reason: "OpenAI の API キーを入れてください" });
      assert.deepStrictEqual(calls, []);
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect("キーの要らない AI（Claude Code）は、キーを預からずに確かめる", () =>
    Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("agent", { platform: "claude-code" });
      assert.isTrue(reply.ok);
    }).pipe(Effect.provide(layerWith(undefined, { vault: SecretVault.memory() }))));

  it.effect("入れたキーで確かめ、通ったときだけ預かる", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna", apiKey: Redacted.make("sk-new") });
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(calls, [{ use: "decisions", verify: true, apiKey: "sk-new" }]);
      assert.deepStrictEqual(Option.map(yield* (yield* SecretVault).get(OPENAI), Redacted.value), Option.some("sk-new"));
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect(specOf(Spec.configure, "認証を確かめて通ったときだけ") + "：通らなければ、入れたキーを預からず前のキーのまま", () =>
    Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna", apiKey: Redacted.make("sk-wrong") });
      assert.isFalse(reply.ok);
      assert.deepStrictEqual(Option.map(yield* (yield* SecretVault).get(OPENAI), Redacted.value), Option.some("sk-stored"));
    }).pipe(Effect.provide(layerWith(new Set(["decisions"])))));

  it.effect(specOf(Spec.configure, "いま入れたキーを預けられるときだけ（キーチェーンが使えなければ、平文で保存せず使わない）"), () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna", apiKey: Redacted.make("sk-new") });
      assert.deepStrictEqual(reply, { ok: false, reason: "この Mac のキーチェーンが使えないため、API キーを預けられません（平文では保存しません）。キーチェーンを使えるようにしてから、もう一度確かめてください" });
      assert.deepStrictEqual(calls, []);
      assert.isFalse(yield* (yield* SecretVault).has(OPENAI));
      assert.strictEqual((yield* (yield* AiSettingsService).view()).uses.decisions.selected, null);
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: keychainUnavailable })));
  });

  it.effect("画面に返す AI 設定には、キーの値を入れず、つなぎ先のキーを預かっているかだけを入れる", () =>
    Effect.gen(function* () {
      const service = yield* AiSettingsService;
      const reply = yield* service.configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna", apiKey: Redacted.make("sk-very-secret") });
      const view = yield* service.view();
      assert.notInclude(JSON.stringify(reply), "sk-very-secret");
      assert.notInclude(JSON.stringify(view), "sk-very-secret");
      assert.deepStrictEqual(view.uses.decisions.platforms[0]?.credential, { label: "OpenAI", keyStored: true, endpoint: null });
      assert.deepStrictEqual(
        view.uses.generation.platforms.map((platform) => [platform.id, platform.credential]),
        [
          ["anthropic", { label: "Anthropic", keyStored: false, endpoint: null }],
          ["openai", { label: "OpenAI", keyStored: true, endpoint: null }],
          ["azure-openai", { label: "Azure", keyStored: false, endpoint: { value: null } }],
        ],
      );
      assert.isNull(view.uses.agent.platforms[0]?.credential);
    }).pipe(Effect.provide(layerWith(undefined, { vault: SecretVault.memory() }))));

  it.effect("同じつなぎ先のキーを預かっていれば、ほかの使い道では聞き直さずに預かったキーで確かめる", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      yield* service.configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna", apiKey: Redacted.make("sk-new") });
      const reply = yield* service.configure("generation", { platform: "openai", model: "gpt-5-mini" });
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(calls.at(-1), { use: "generation", verify: true, apiKey: null });
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect("キーを差し替えたら、同じキーを使うほかの使い道も新しいキーでつなぎ直す", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      yield* service.configure("generation", { platform: "openai", model: "gpt-5-mini" });
      calls.length = 0;
      yield* service.configure("decisions", { platform: "openai-decisions", model: "gpt-6-luna", apiKey: Redacted.make("sk-replaced") });
      assert.deepStrictEqual(calls, [
        { use: "decisions", verify: true, apiKey: "sk-replaced" },
        { use: "generation", verify: false, apiKey: null },
      ]);
    }).pipe(Effect.provide(layerWith(undefined, { calls })));
  });
});

describe(specOf(Spec.configure) + "（プラットフォーム → モデル → 認証情報 の順に選ぶ）", () => {
  it.effect("選んだプラットフォームのモデルの候補を、画面に返す（Azure はデプロイメント名）", () =>
    Effect.gen(function* () {
      const view = yield* (yield* AiSettingsService).view();
      const anthropic = view.uses.generation.platforms.find((platform) => platform.id === "anthropic");
      const azure = view.uses.generation.platforms.find((platform) => platform.id === "azure-openai");
      assert.strictEqual(anthropic?.model?.label, "モデル");
      assert.include(anthropic?.model?.candidates ?? [], "claude-sonnet-5-5");
      assert.strictEqual(azure?.model?.label, "デプロイメント名");
      assert.isNull(view.uses.agent.platforms[0]?.model);
    }).pipe(Effect.provide(layerWith())));

  it.effect(specOf(Spec.configure, "モデルを選んだか入れたときだけ（モデルを選ばない Agent は除く）"), () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("generation", { platform: "anthropic", model: "  " });
      assert.deepStrictEqual(reply, { ok: false, reason: "モデルを選ぶか入れてください" });
      assert.deepStrictEqual(calls, []);
    }).pipe(Effect.provide(layerWith(undefined, { calls })));
  });

  it.effect("候補にないモデル名でも、入れた名前のまま確かめて保存する", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      const reply = yield* service.configure("generation", { platform: "anthropic", model: " claude-custom-1 " });
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(calls.at(-1)?.choice, { platform: "anthropic", model: "claude-custom-1" });
      assert.deepStrictEqual((yield* service.view()).uses.generation.selected, { platform: "anthropic", model: "claude-custom-1" });
    }).pipe(Effect.provide(layerWith(undefined, { calls })));
  });

  it.effect(specOf(Spec.configure, "認証情報を預かっているか、いま入れたときだけ（認証情報の要らない AI は除く）") + "：Azure はエンドポイントもないと確かめない", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", { platform: "azure-openai", model: "gpt-6-luna", apiKey: Redacted.make("az-key") });
      assert.deepStrictEqual(reply, { ok: false, reason: "Azure のエンドポイントを入れてください" });
      assert.deepStrictEqual(calls, []);
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect(specOf(Spec.configure, "エンドポイントが Azure のホストのときだけ（API キーを送る先なので、ほかのホストには送らない）"), () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", {
        platform: "azure-openai",
        model: "gpt-6-luna",
        apiKey: Redacted.make("az-key"),
        endpoint: "https://attacker.example.com",
      });
      assert.deepStrictEqual(reply, { ok: false, reason: "Azure のエンドポイント（https://<リソース名>.openai.azure.com など）を入れてください" });
      assert.deepStrictEqual(calls, []);
      assert.isFalse(yield* (yield* SecretVault).has(AZURE));
      assert.isTrue(Option.isNone(yield* (yield* AiEndpoints).get("azure")));
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect("Azure のエンドポイントと API キーを入れたら、それで確かめ、通ったときだけ両方を預かる（エンドポイントは画面に見せる）", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      const reply = yield* service.configure("decisions", { platform: "azure-openai", model: "my-luna", apiKey: Redacted.make("az-key"), endpoint: ` ${AZURE_ENDPOINT}/ ` });
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(calls, [{ use: "decisions", verify: true, apiKey: "az-key", endpoint: AZURE_ENDPOINT, choice: { platform: "azure-openai", model: "my-luna" } }]);
      assert.deepStrictEqual(Option.map(yield* (yield* SecretVault).get(AZURE), Redacted.value), Option.some("az-key"));
      const azure = (yield* service.view()).uses.decisions.platforms.find((platform) => platform.id === "azure-openai");
      assert.deepStrictEqual(azure?.credential, { label: "Azure", keyStored: true, endpoint: { value: AZURE_ENDPOINT } });
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect("確かめて通らなければ、入れたエンドポイントも預からない", () =>
    Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", { platform: "azure-openai", model: "my-luna", apiKey: Redacted.make("az-key"), endpoint: AZURE_ENDPOINT });
      assert.isFalse(reply.ok);
      assert.isTrue(Option.isNone(yield* (yield* AiEndpoints).get("azure")));
    }).pipe(Effect.provide(layerWith(new Set(["decisions"]), { vault: SecretVault.memory() }))));

  it.effect("Azure OpenAI と Microsoft-Decision は同じ Azure の認証情報を使い、入れるのは 1 回で済む", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      yield* service.configure("decisions", { platform: "microsoft-decision", model: "Decision-1.1", apiKey: Redacted.make("az-key"), endpoint: AZURE_ENDPOINT });
      const reply = yield* service.configure("generation", { platform: "azure-openai", model: "my-gpt" });
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(calls.at(-1), { use: "generation", verify: true, apiKey: null, choice: { platform: "azure-openai", model: "my-gpt" } });
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect("Azure の認証情報を差し替えたら、同じ認証情報を使うほかの使い道もつなぎ直す", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      yield* service.configure("generation", { platform: "azure-openai", model: "my-gpt" });
      calls.length = 0;
      yield* service.configure("decisions", { platform: "microsoft-decision", model: "Decision-1.1", endpoint: "https://other.services.ai.azure.com" });
      assert.deepStrictEqual(
        calls.map(({ use, verify, endpoint }) => ({ use, verify, endpoint })),
        [
          { use: "decisions", verify: true, endpoint: "https://other.services.ai.azure.com" },
          { use: "generation", verify: false, endpoint: undefined },
        ],
      );
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory({ [AZURE]: "az-key" }), endpoints: AiEndpoints.memory({ azure: AZURE_ENDPOINT }) })));
  });
});
