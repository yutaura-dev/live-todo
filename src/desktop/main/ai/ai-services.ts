import { Context, Effect, Layer, Option, Ref } from "effect";
import type { AiUse, Choice } from "../../../domain/ai-settings/ai-settings.js";
import { Decisions } from "../../../llm/decision/decisions.js";
import { Generation } from "../../../llm/generation/generation.js";
import type { AiUnreachableError } from "../../../llm/shared/errors.js";
import type { CallRecord } from "../../../llm/shared/record.js";
import type { Connected } from "./connector.js";
import { AiUsageLog } from "./ai-usage-log.js";

type Installed = { readonly connected: Connected; readonly choice: Choice };
type State = { connected: Partial<Record<AiUse, Installed>>; active: boolean; onAuthFailure: (error: AiUnreachableError) => Effect.Effect<void> };

/**
 * 今つながっている AI。呼ぶ側は呼ぶたびにここから取る（設定を選び直したら、すぐ次の呼び出しから変わるように）。
 * AI 設定が使えるときだけ渡し、それまでは none（3 つとも揃うまで AI を呼ばない。ai-settings.spec）。
 */
export class AiServices extends Context.Service<
  AiServices,
  {
    readonly decisions: Effect.Effect<Option.Option<Decisions["Service"]>>;
    readonly generation: Effect.Effect<Option.Option<Generation["Service"]>>;
    /** AI 設定が使えるか（Agent に作業を渡してよいか。3 つとも揃うまで AI を呼ばない） */
    readonly active: Effect.Effect<boolean>;
    /** choice: 何につないだか（使用量を、選んだプラットフォーム・モデルの行に数えるため） */
    install(use: AiUse, connected: Connected, choice: Choice): Effect.Effect<void>;
    setActive(active: boolean): Effect.Effect<void>;
    onAuthFailure(handler: (error: AiUnreachableError) => Effect.Effect<void>): Effect.Effect<void>;
    /** AI に届かなかったことを知らせる。認証が通らなかった・権限がなかったときだけ、AI 設定を使えないにする */
    reportUnreachable(error: AiUnreachableError): Effect.Effect<void>;
  }
>()("live-todo/desktop/AiServices") {
  static readonly live = Layer.effect(
    AiServices,
    Effect.gen(function* () {
      const usage = yield* AiUsageLog;
      const state = yield* Ref.make<State>({ connected: {}, active: false, onAuthFailure: () => Effect.void });
      const reportUnreachable = (error: AiUnreachableError) =>
        error.reason === "Authentication" || error.reason === "Permission" ? Effect.flatMap(Ref.get(state), (s) => s.onAuthFailure(error)) : Effect.void;
      const countFor = (use: "Decisions" | "Generation", choice: Choice) => (record: CallRecord) =>
        usage.record({ use, purpose: record.purpose, platform: choice.platform, model: choice.model ?? "", usage: record.usage });
      const decisions = Effect.map(Ref.get(state), (s) => {
        const installed = s.connected.decisions;
        const inner = s.active ? installed?.connected.decisions : undefined;
        if (inner === undefined || installed === undefined) return Option.none();
        const count = countFor("Decisions", installed.choice);
        // 呼んだら認証が通らなかったことに気づけるよう、失敗を見てから返す。届いた呼び出しだけを数える（届かなかったものは課金されない）
        return Option.some(Decisions.of({ ask: (question, input) => inner.ask(question, input).pipe(Effect.tap((result) => count(result.record)), Effect.tapError(reportUnreachable)) }));
      });
      const generation = Effect.map(Ref.get(state), (s) => {
        const installed = s.connected.generation;
        const inner = s.active ? installed?.connected.generation : undefined;
        if (inner === undefined || installed === undefined) return Option.none();
        const count = countFor("Generation", installed.choice);
        return Option.some(Generation.of({ write: (writing, input) => inner.write(writing, input).pipe(Effect.tap((result) => count(result.record)), Effect.tapError(reportUnreachable)) }));
      });
      return AiServices.of({
        decisions,
        generation,
        active: Effect.map(Ref.get(state), (s) => s.active),
        install: (use, connected, choice) => Ref.update(state, (s) => ({ ...s, connected: { ...s.connected, [use]: { connected, choice } } })),
        setActive: (active) => Ref.update(state, (s) => ({ ...s, active })),
        onAuthFailure: (handler) => Ref.update(state, (s) => ({ ...s, onAuthFailure: handler })),
        reportUnreachable,
      });
    }),
  );

  /** テスト用。環境にある Decisions・Generation（なければ none）を、いつも使えるものとして渡す */
  static readonly fromContext = Layer.effect(
    AiServices,
    Effect.gen(function* () {
      const decisions = yield* Effect.serviceOption(Decisions);
      const generation = yield* Effect.serviceOption(Generation);
      return AiServices.of({
        decisions: Effect.succeed(decisions),
        generation: Effect.succeed(generation),
        active: Effect.succeed(true),
        install: () => Effect.void,
        setActive: () => Effect.void,
        onAuthFailure: () => Effect.void,
        reportUnreachable: () => Effect.void,
      });
    }),
  );
}
