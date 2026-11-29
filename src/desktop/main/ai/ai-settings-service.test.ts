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
import { DocumentStore } from "../../../store/document-store.js";
import { SecretCipher, SecretVault } from "../secrets/secret-vault.js";

const OPENAI = "LIVE_TODO_SECRET_LLM_OPENAI_API_KEY";
const ANTHROPIC = "LIVE_TODO_SECRET_LLM_ANTHROPIC_API_KEY";
/** 初めから両方のプロバイダのキーを預かっている（キーの扱いを見ないテスト用） */
const storedKeys = () => SecretVault.memory({ [OPENAI]: "sk-stored", [ANTHROPIC]: "sk-ant-stored" });
/** キーチェーンが使えない（預けられない）預かり先 */
const keychainUnavailable = SecretVault.layer({}).pipe(Layer.provide(Layer.mergeAll(DocumentStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" }))), SecretCipher.unavailable)));
type Call = { use: string; verify: boolean; apiKey: string | null };

const fakeDecisions = decisionsTest({ [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }) });

/** つなぐ口の差し替え。failing に書いた使い道は通らない。calls に、どの使い道をどのキーで確かめたかを残す */
const fakeConnector = (failing: ReadonlySet<string> = new Set(), calls: Array<Call> = []) =>
  Layer.effect(
    AiConnector,
    Effect.gen(function* () {
      const decisions = yield* Decisions;
      return AiConnector.of({
        connect: (use, _choice, options) =>
          Effect.sync(() => void calls.push({ use, verify: options?.verify ?? true, apiKey: options?.apiKey === undefined ? null : Redacted.value(options.apiKey) })).pipe(
            Effect.as(
              failing.has(use)
                ? ({ ok: false, message: "認証が通りません。API キーを確かめてください" } as const)
                : ({ ok: true, connected: (use === "decisions" ? { decisions } : {}) as Connected } as const),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(fakeDecisions.layer));

const layerWith = (failing?: ReadonlySet<string>, options: { calls?: Array<Call>; vault?: Layer.Layer<SecretVault> } = {}) =>
  AiSettingsService.layer.pipe(
    Layer.provideMerge(AiServices.live),
    Layer.provide(fakeConnector(failing, options.calls)),
    Layer.provideMerge(options.vault ?? storedKeys()),
    Layer.provide(AiSettingsStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" })))),
  );

const configureAll = Effect.gen(function* () {
  const service = yield* AiSettingsService;
  yield* service.configure("decisions", "openai-decisions");
  yield* service.configure("generation", "claude-sonnet");
  return yield* service.configure("agent", "claude-code");
});

describe("AiSettingsService（AI 設定を確かめて保存し、使える AI をつなぐ）", () => {
  it.effect("初めは初期設定中で、使い道ごとに選べる AI の一覧を返す", () =>
    Effect.gen(function* () {
      const view = yield* (yield* AiSettingsService).view();
      assert.strictEqual(view.status, "初期設定中");
      assert.deepStrictEqual(view.uses.decisions.options.map((option) => option.id), ["openai-decisions"]);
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
      const reply = yield* (yield* AiSettingsService).configure("decisions", "openai-decisions");
      assert.deepStrictEqual(reply, { ok: false, reason: "認証が通りません。API キーを確かめてください" });
      assert.strictEqual((yield* (yield* AiSettingsService).view()).uses.decisions.selected, null);
    }).pipe(Effect.provide(layerWith(new Set(["decisions"])))));

  it.effect("一覧にない AI は選べない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* AiSettingsService).configure("decisions", "unknown"), { ok: false, reason: "選べない AI です" });
    }).pipe(Effect.provide(layerWith())));

  it.effect("使えるようになるまでは、AI を呼ばない（3 つとも揃うまで Decisions を渡さない）", () =>
    Effect.gen(function* () {
      yield* (yield* AiSettingsService).configure("decisions", "openai-decisions");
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
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector()), Layer.provide(storedKeys()))));
      const restarted = yield* Effect.gen(function* () {
        const ai = yield* AiServices;
        return { active: yield* ai.active, decisions: Option.isSome(yield* ai.decisions) };
      }).pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector(new Set(["generation"]))), Layer.provide(storedKeys()))));
      assert.deepStrictEqual(restarted, { active: false, decisions: false });
    }).pipe(Effect.provide(AiSettingsStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" }))))));

  it.effect("起動したときにつなげなかった使い道があれば、使えないにして、どの使い道でなぜかを画面に出す", () =>
    Effect.gen(function* () {
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector()), Layer.provide(storedKeys()))));
      const view = yield* Effect.gen(function* () {
        return yield* (yield* AiSettingsService).view();
      }).pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector(new Set(["generation"]))), Layer.provide(storedKeys()))));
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
      const other = yield* service.configure("generation", "claude-sonnet");
      assert.deepStrictEqual(other.ok ? [other.value.status, other.value.problem] : other, ["使えない", { use: "Decisions", reason: "API キーが切れた" }]);
      assert.isFalse(yield* ai.active);
      const fixed = yield* service.configure("decisions", "openai-decisions");
      assert.deepStrictEqual(fixed.ok ? [fixed.value.status, fixed.value.problem] : fixed, ["使える", null]);
      assert.isTrue(yield* ai.active);
    }).pipe(Effect.provide(layerWith())));

  it.effect("起動したときにつなげなかった使い道を直すまでは、ほかの使い道を設定し直しても AI を渡さない", () => {
    const failing = new Set(["generation"]);
    return Effect.gen(function* () {
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector()), Layer.provide(storedKeys()))));
      const restarted = AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector(failing)), Layer.provide(storedKeys()));
      const result = yield* Effect.gen(function* () {
        const service = yield* AiSettingsService;
        const ai = yield* AiServices;
        const other = yield* service.configure("decisions", "openai-decisions");
        const before = { status: other.ok ? other.value.status : other, active: yield* ai.active };
        failing.delete("generation");
        const fixed = yield* service.configure("generation", "claude-sonnet");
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

describe(specOf(Spec.configure) + "（API キーを画面で受け取り、預かる）", () => {
  it.effect(specOf(Spec.configure, "API キーを預かっているか、いま入れたときだけ（キーの要らない AI は除く）"), () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", "openai-decisions");
      assert.deepStrictEqual(reply, { ok: false, reason: "OpenAI の API キーを入れてください" });
      assert.deepStrictEqual(calls, []);
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect("キーの要らない AI（Claude Code）は、キーを預からずに確かめる", () =>
    Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("agent", "claude-code");
      assert.isTrue(reply.ok);
    }).pipe(Effect.provide(layerWith(undefined, { vault: SecretVault.memory() }))));

  it.effect("入れたキーで確かめ、通ったときだけ預かる", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", "openai-decisions", Redacted.make("sk-new"));
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(calls, [{ use: "decisions", verify: true, apiKey: "sk-new" }]);
      assert.deepStrictEqual(Option.map(yield* (yield* SecretVault).get(OPENAI), Redacted.value), Option.some("sk-new"));
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect(specOf(Spec.configure, "認証を確かめて通ったときだけ") + "：通らなければ、入れたキーを預からず前のキーのまま", () =>
    Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", "openai-decisions", Redacted.make("sk-wrong"));
      assert.isFalse(reply.ok);
      assert.deepStrictEqual(Option.map(yield* (yield* SecretVault).get(OPENAI), Redacted.value), Option.some("sk-stored"));
    }).pipe(Effect.provide(layerWith(new Set(["decisions"])))));

  it.effect(specOf(Spec.configure, "いま入れたキーを預けられるときだけ（キーチェーンが使えなければ、平文で保存せず使わない）"), () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const reply = yield* (yield* AiSettingsService).configure("decisions", "openai-decisions", Redacted.make("sk-new"));
      assert.deepStrictEqual(reply, { ok: false, reason: "この Mac のキーチェーンが使えないため、API キーを預けられません（平文では保存しません）。キーチェーンを使えるようにしてから、もう一度確かめてください" });
      assert.deepStrictEqual(calls, []);
      assert.isFalse(yield* (yield* SecretVault).has(OPENAI));
      assert.strictEqual((yield* (yield* AiSettingsService).view()).uses.decisions.selected, null);
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: keychainUnavailable })));
  });

  it.effect("画面に返す AI 設定には、キーの値を入れず、プロバイダのキーを預かっているかだけを入れる", () =>
    Effect.gen(function* () {
      const service = yield* AiSettingsService;
      const reply = yield* service.configure("decisions", "openai-decisions", Redacted.make("sk-very-secret"));
      const view = yield* service.view();
      assert.notInclude(JSON.stringify(reply), "sk-very-secret");
      assert.notInclude(JSON.stringify(view), "sk-very-secret");
      assert.deepStrictEqual(view.uses.decisions.options[0]?.key, { provider: "OpenAI", stored: true });
      assert.deepStrictEqual(
        view.uses.generation.options.map((option) => [option.id, option.key]),
        [["claude-sonnet", { provider: "Anthropic", stored: false }], ["claude-haiku", { provider: "Anthropic", stored: false }], ["openai-gpt-mini", { provider: "OpenAI", stored: true }]],
      );
      assert.isNull(view.uses.agent.options[0]?.key);
    }).pipe(Effect.provide(layerWith(undefined, { vault: SecretVault.memory() }))));

  it.effect("同じプロバイダのキーを預かっていれば、ほかの使い道では聞き直さずに預かったキーで確かめる", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      yield* service.configure("decisions", "openai-decisions", Redacted.make("sk-new"));
      const reply = yield* service.configure("generation", "openai-gpt-mini");
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(calls.at(-1), { use: "generation", verify: true, apiKey: null });
    }).pipe(Effect.provide(layerWith(undefined, { calls, vault: SecretVault.memory() })));
  });

  it.effect("キーを差し替えたら、同じキーを使うほかの使い道も新しいキーでつなぎ直す", () => {
    const calls: Array<Call> = [];
    return Effect.gen(function* () {
      const service = yield* AiSettingsService;
      yield* service.configure("generation", "openai-gpt-mini");
      calls.length = 0;
      yield* service.configure("decisions", "openai-decisions", Redacted.make("sk-replaced"));
      assert.deepStrictEqual(calls, [
        { use: "decisions", verify: true, apiKey: "sk-replaced" },
        { use: "generation", verify: false, apiKey: null },
      ]);
    }).pipe(Effect.provide(layerWith(undefined, { calls })));
  });
});
