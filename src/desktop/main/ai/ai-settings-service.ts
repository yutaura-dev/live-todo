import { Context, Effect, Layer, Redacted } from "effect";
import { type AiKey, type AiProblem, type AiSettings, type AiUse, configure, reject } from "../../../domain/ai-settings/ai-settings.js";
import type { AiUnreachableError } from "../../../llm/shared/errors.js";
import { AiSettingsStore } from "../../../store/ai-settings-store.js";
import type { AiSettingsView, Reply } from "../../shared/api.js";
import { AiServices } from "./ai-services.js";
import { AI_OPTIONS, optionFor, optionOf } from "./catalog.js";
import { AiConnector } from "./connector.js";
import { SecretVault } from "../secrets/secret-vault.js";

const USES: ReadonlyArray<AiUse> = ["decisions", "generation", "agent"];
const ROLE_OF = { Decisions: "decisions", Generation: "generation", Agent: "agent" } as const;
const USE_OF = { decisions: "Decisions", generation: "Generation", agent: "Agent" } as const;

const problemOf = (error: AiUnreachableError): AiProblem => ({ use: error.role, reason: error.reason === "Permission" ? "権限がない" : "API キーが切れた" });

const KEYCHAIN_UNAVAILABLE = "この Mac のキーチェーンが使えないため、API キーを預けられません（平文では保存しません）。キーチェーンを使えるようにしてから、もう一度確かめてください";

// キーの値は返さず、預かっているかだけを返す（renderer に秘匿情報を渡さない。ADR-0002）
const useView = (vault: SecretVault["Service"], settings: AiSettings, use: AiUse) =>
  Effect.gen(function* () {
    const options = yield* Effect.forEach(AI_OPTIONS[use], ({ id, label, secret }) =>
      Effect.gen(function* () {
        return { id, label, key: secret === null ? null : { provider: secret.provider, stored: yield* vault.has(secret.name) } };
      }),
    );
    return { selected: optionFor(use, settings.uses[use])?.id ?? null, options };
  });

const viewOf = (vault: SecretVault["Service"], settings: AiSettings): Effect.Effect<AiSettingsView> =>
  Effect.gen(function* () {
    return {
      status: settings.status,
      problem: settings.problem,
      uses: { decisions: yield* useView(vault, settings, "decisions"), generation: yield* useView(vault, settings, "generation"), agent: yield* useView(vault, settings, "agent") },
    };
  });

/** AI 設定を見せ、選んだ AI を確かめて保存し、使えるようになったら AI をつなぐ */
export class AiSettingsService extends Context.Service<
  AiSettingsService,
  {
    view(): Effect.Effect<AiSettingsView>;
    /** apiKey: 画面で入れたキー（入れていなければ、預かっているキーで確かめる） */
    configure(use: AiUse, optionId: string, apiKey?: Redacted.Redacted<string>): Effect.Effect<Reply<AiSettingsView>>;
    /** アプリが AI 設定を変えたこと（認証が通らなくて使えないにした）を画面に知らせる */
    onChanged(listener: () => void): Effect.Effect<void>;
  }
>()("live-todo/desktop/AiSettingsService") {
  static readonly layer = Layer.effect(
    AiSettingsService,
    Effect.gen(function* () {
      const store = yield* AiSettingsStore;
      const connector = yield* AiConnector;
      const ai = yield* AiServices;
      const vault = yield* SecretVault;
      const listeners: Array<() => void> = [];

      // つなげない・認証が通らない使い道。設定を選び直してつながるまで残し、ほかの使い道を直しても使えるにしない（fail closed）
      const broken = new Map<AiUse, AiProblem>();
      const keepBroken = (settings: AiSettings) =>
        Effect.gen(function* () {
          const remaining = broken.values().next();
          if (remaining.done === true || settings.status !== "使える") return settings;
          return yield* reject(settings, { kind: "app" }, remaining.value).pipe(Effect.orElseSucceed(() => settings));
        });

      // 起動したときは、保存した選択につなぐだけ（毎回確かめると、そのたびに API を呼ぶため）。認証が切れていれば、呼んだときに気づく
      const saved = yield* store.load();
      for (const use of USES) {
        const choice = saved.uses[use];
        if (choice === null) continue;
        const result = yield* connector.connect(use, choice, { verify: false });
        if (result.ok) yield* ai.install(use, result.connected);
        // 起動したときにつなげないのは、預かったキーがない・復号できないとき
        else broken.set(use, { use: USE_OF[use], reason: "API キーが切れた" });
      }
      // 使えるのまま保存しておくと、画面は使えるのに AI を呼ばないまま理由も出ないので、使えないにして理由を残す
      const started = yield* keepBroken(saved);
      if (started !== saved) yield* store.save(started);
      yield* ai.setActive(started.status === "使える");

      yield* ai.onAuthFailure((error) =>
        Effect.gen(function* () {
          const current = yield* store.load();
          const use = error.role;
          const problem = problemOf(error);
          broken.set(ROLE_OF[use], problem);
          const next = yield* reject(current, { kind: "app" }, problem).pipe(Effect.orElseSucceed(() => current));
          yield* store.save(next);
          yield* ai.setActive(next.status === "使える");
          yield* Effect.sync(() => listeners.forEach((listener) => listener()));
          yield* Effect.logWarning("AI の認証が通らないので、AI 設定を使えないにした").pipe(Effect.annotateLogs({ use: ROLE_OF[use] }));
        }),
      );

      const keyOf = (secret: { name: string } | null, entered: Redacted.Redacted<string> | undefined): Effect.Effect<AiKey> =>
        Effect.gen(function* () {
          if (secret === null) return "要らない";
          if (entered !== undefined) return (yield* vault.canStore) ? "いま入れた" : "預けられない";
          return (yield* vault.has(secret.name)) ? "預かっている" : "ない";
        });

      // 同じキーを使うほかの使い道が、前のキーでつないだままにならないよう、新しいキーでつなぎ直す（確かめは、いま確かめた使い道で済んでいる）
      const reconnectSharing = (use: AiUse, secretName: string) =>
        Effect.gen(function* () {
          const saved = yield* store.load();
          for (const other of USES) {
            if (other === use) continue;
            const choice = saved.uses[other];
            if (optionFor(other, choice)?.secret?.name !== secretName || choice === null) continue;
            const result = yield* connector.connect(other, choice, { verify: false });
            if (result.ok) yield* ai.install(other, result.connected);
          }
        });

      const configureUse = (use: AiUse, optionId: string, apiKey: Redacted.Redacted<string> | undefined) =>
        Effect.gen(function* () {
          const option = optionOf(use, optionId);
          if (option === undefined) return { ok: false, reason: "選べない AI です" } as const;
          const entered = apiKey !== undefined && Redacted.value(apiKey).trim() !== "" && option.secret !== null ? apiKey : undefined;
          const key = yield* keyOf(option.secret, entered);
          // 預けられないキー・ないキーで外に問い合わせない（spec の configure は、キーを確かめる前に断る）
          if (key === "ない") return { ok: false, reason: `${option.secret?.provider ?? ""} の API キーを入れてください` } as const;
          if (key === "預けられない") return { ok: false, reason: KEYCHAIN_UNAVAILABLE } as const;
          const result = yield* connector.connect(use, option.choice, entered === undefined ? { verify: true } : { verify: true, apiKey: entered });
          if (!result.ok) return { ok: false, reason: result.message } as const;
          if (entered !== undefined && option.secret !== null) {
            const stored = yield* vault.put(option.secret.name, entered).pipe(Effect.as(true), Effect.catchTag("SecretVaultError", () => Effect.succeed(false)));
            if (!stored) return { ok: false, reason: KEYCHAIN_UNAVAILABLE } as const;
          }
          broken.delete(use);
          const next = yield* keepBroken(yield* configure(yield* store.load(), { kind: "user" }, use, option.choice, key, "通った").pipe(Effect.orDie));
          yield* store.save(next);
          yield* ai.install(use, result.connected);
          if (entered !== undefined && option.secret !== null) yield* reconnectSharing(use, option.secret.name);
          yield* ai.setActive(next.status === "使える");
          return { ok: true, value: yield* viewOf(vault, next) } as const;
        });

      return AiSettingsService.of({
        view: () => Effect.flatMap(store.load(), (settings) => viewOf(vault, settings)),
        configure: (use, optionId, apiKey) => configureUse(use, optionId, apiKey),
        onChanged: (listener) => Effect.sync(() => void listeners.push(listener)),
      });
    }),
  );
}
