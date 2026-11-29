import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { factBelongsToTaskQuestion } from "../../../llm/decision/questions/index.js";
import { decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { Decisions } from "../../../llm/decision/decisions.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { StoreDatabase } from "../../../store/database.js";
import { AiSettingsStore } from "../../../store/ai-settings-store.js";
import { AiSettingsService } from "./ai-settings-service.js";
import { AiConnector, type Connected } from "./connector.js";
import { AiServices } from "./ai-services.js";

const fakeDecisions = decisionsTest({ [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }) });

/** つなぐ口の差し替え。checks に書いた使い道だけ通る */
const fakeConnector = (failing: ReadonlySet<string> = new Set()) =>
  Layer.effect(
    AiConnector,
    Effect.gen(function* () {
      const decisions = yield* Decisions;
      return AiConnector.of({
        connect: (use) =>
          failing.has(use)
            ? Effect.succeed({ ok: false, message: "LIVE_TODO_SECRET_LLM_OPENAI_API_KEY を .env.local に書いてください" } as const)
            : Effect.succeed({ ok: true, connected: (use === "decisions" ? { decisions } : {}) as Connected } as const),
      });
    }),
  ).pipe(Layer.provide(fakeDecisions.layer));

const layerWith = (failing?: ReadonlySet<string>) =>
  AiSettingsService.layer.pipe(
    Layer.provideMerge(AiServices.live),
    Layer.provide(fakeConnector(failing)),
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
      assert.deepStrictEqual(reply, { ok: false, reason: "LIVE_TODO_SECRET_LLM_OPENAI_API_KEY を .env.local に書いてください" });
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
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector()))));
      const restarted = yield* Effect.gen(function* () {
        const ai = yield* AiServices;
        return { active: yield* ai.active, decisions: Option.isSome(yield* ai.decisions) };
      }).pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector(new Set(["generation"]))))));
      assert.deepStrictEqual(restarted, { active: false, decisions: false });
    }).pipe(Effect.provide(AiSettingsStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" }))))));

  it.effect("起動したときにつなげなかった使い道があれば、使えないにして、どの使い道でなぜかを画面に出す", () =>
    Effect.gen(function* () {
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector()))));
      const view = yield* Effect.gen(function* () {
        return yield* (yield* AiSettingsService).view();
      }).pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector(new Set(["generation"]))))));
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
      yield* configureAll.pipe(Effect.provide(AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector()))));
      const restarted = AiSettingsService.layer.pipe(Layer.provideMerge(AiServices.live), Layer.provide(fakeConnector(failing)));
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
