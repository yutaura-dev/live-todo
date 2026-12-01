import { Context, Effect, Layer, Option, Redacted } from "effect";
import { type AiCredential, type AiModel, type AiProblem, type AiSettings, type AiUse, configure, describeYourself, reject } from "../../../domain/ai-settings/ai-settings.js";
import type { AiUnreachableError } from "../../../llm/shared/errors.js";
import { AiSettingsStore } from "../../../store/ai-settings-store.js";
import type { AiSettingsView, Reply } from "../../shared/api.js";
import { AiServices } from "./ai-services.js";
import { AI_PLATFORMS, AZURE_ENDPOINT_INVALID, AZURE_ENDPOINT_MISSING, type Credential, isAzureEndpoint, normalizeEndpoint, platformOf } from "./catalog.js";
import { AiEndpoints } from "./endpoints.js";
import { AiConnector } from "./connector.js";
import { SecretVault } from "../secrets/secret-vault.js";

const USES: ReadonlyArray<AiUse> = ["decisions", "generation", "agent"];
const ROLE_OF = { Decisions: "decisions", Generation: "generation", Agent: "agent" } as const;
const USE_OF = { decisions: "Decisions", generation: "Generation", agent: "Agent" } as const;

const problemOf = (error: AiUnreachableError): AiProblem => ({ use: error.role, reason: error.reason === "Permission" ? "権限がない" : "API キーが切れた" });

const KEYCHAIN_UNAVAILABLE = "この Mac のキーチェーンが使えないため、API キーを預けられません（平文では保存しません）。キーチェーンを使えるようにしてから、もう一度確かめてください";

// キーの値は返さず、預かっているかだけを返す（renderer に秘匿情報を渡さない。ADR-0002）。エンドポイントは秘匿情報ではないので返す
const useView = (vault: SecretVault["Service"], endpoints: AiEndpoints["Service"], settings: AiSettings, use: AiUse) =>
  Effect.gen(function* () {
    const platforms = yield* Effect.forEach(AI_PLATFORMS[use], ({ id, label, model, credential }) =>
      Effect.gen(function* () {
        return {
          id,
          label,
          model: model === null ? null : { label: model.label, candidates: [...model.candidates] },
          credential:
            credential === null
              ? null
              : {
                  label: credential.label,
                  keyStored: yield* vault.has(credential.secret),
                  endpoint: credential.endpoint ? { value: Option.getOrNull(yield* endpoints.get(credential.id)) } : null,
                },
        };
      }),
    );
    const choice = settings.uses[use];
    return { selected: choice !== null && platformOf(use, choice.platform) !== undefined ? choice : null, platforms };
  });

const viewOf = (vault: SecretVault["Service"], endpoints: AiEndpoints["Service"], settings: AiSettings): Effect.Effect<AiSettingsView> =>
  Effect.gen(function* () {
    return {
      status: settings.status,
      profile: settings.profile ?? "",
      problem: settings.problem,
      uses: {
        decisions: yield* useView(vault, endpoints, settings, "decisions"),
        generation: yield* useView(vault, endpoints, settings, "generation"),
        agent: yield* useView(vault, endpoints, settings, "agent"),
      },
    };
  });

/** 画面で選んだ・入れたもの。apiKey・endpoint を入れていなければ、預かっているもので確かめる */
export type AiConfigureInput = { readonly platform: string; readonly model?: string; readonly apiKey?: Redacted.Redacted<string>; readonly endpoint?: string };

/** AI 設定を見せ、選んだ AI を確かめて保存し、使えるようになったら AI をつなぐ */
export class AiSettingsService extends Context.Service<
  AiSettingsService,
  {
    view(): Effect.Effect<AiSettingsView>;
    configure(use: AiUse, input: AiConfigureInput): Effect.Effect<Reply<AiSettingsView>>;
    /** あなたについてを書き直す（ai-settings.spec の describeYourself） */
    describeYourself(text: string): Effect.Effect<Reply<AiSettingsView>>;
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
      const endpoints = yield* AiEndpoints;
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
        if (result.ok) yield* ai.install(use, result.connected, choice);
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

      type Entered = { readonly apiKey: Redacted.Redacted<string> | undefined; readonly endpoint: string | undefined };

      const credentialOf = (credential: Credential | null, entered: Entered): Effect.Effect<{ state: AiCredential; message: string | null }> =>
        Effect.gen(function* () {
          if (credential === null) return { state: "要らない", message: null };
          if (credential.endpoint) {
            const endpoint = entered.endpoint ?? Option.getOrUndefined(yield* endpoints.get(credential.id));
            if (endpoint === undefined) return { state: "ない", message: AZURE_ENDPOINT_MISSING };
            if (!isAzureEndpoint(endpoint)) return { state: "Azure 以外のエンドポイント", message: AZURE_ENDPOINT_INVALID };
          }
          if (entered.apiKey === undefined && !(yield* vault.has(credential.secret))) return { state: "ない", message: `${credential.label} の API キーを入れてください` };
          if (entered.apiKey !== undefined && !(yield* vault.canStore)) return { state: "預けられない", message: KEYCHAIN_UNAVAILABLE };
          return { state: entered.apiKey !== undefined || entered.endpoint !== undefined ? "いま入れた" : "預かっている", message: null };
        });

      // 同じ認証情報を使うほかの使い道が、前の認証情報でつないだままにならないよう、新しいものでつなぎ直す（確かめは、いま確かめた使い道で済んでいる）
      const reconnectSharing = (use: AiUse, credentialId: Credential["id"]) =>
        Effect.gen(function* () {
          const saved = yield* store.load();
          for (const other of USES) {
            if (other === use) continue;
            const choice = saved.uses[other];
            if (choice === null || platformOf(other, choice.platform)?.credential?.id !== credentialId) continue;
            const result = yield* connector.connect(other, choice, { verify: false });
            if (result.ok) yield* ai.install(other, result.connected, choice);
          }
        });

      const configureUse = (use: AiUse, input: AiConfigureInput) =>
        Effect.gen(function* () {
          const platform = platformOf(use, input.platform);
          if (platform === undefined) return { ok: false, reason: "選べない AI です" } as const;
          const modelName = platform.model === null ? null : (input.model ?? "").trim();
          const model: AiModel = modelName === null ? "要らない" : modelName === "" ? "ない" : "選んだ・入れた";
          if (model === "ない") return { ok: false, reason: `${platform.model?.label ?? "モデル"}を選ぶか入れてください` } as const;
          const credential = platform.credential;
          const entered: Entered = {
            apiKey: credential !== null && input.apiKey !== undefined && Redacted.value(input.apiKey).trim() !== "" ? input.apiKey : undefined,
            endpoint: credential?.endpoint === true && input.endpoint !== undefined && input.endpoint.trim() !== "" ? normalizeEndpoint(input.endpoint) : undefined,
          };
          // 揃っていない・預けられない・Azure 以外に送ることになる認証情報で、外に問い合わせない（spec の configure は、確かめる前に断る）
          const { state, message } = yield* credentialOf(credential, entered);
          if (message !== null) return { ok: false, reason: message } as const;
          const choice = { platform: platform.id, model: modelName };
          const result = yield* connector.connect(use, choice, {
            verify: true,
            ...(entered.apiKey === undefined ? {} : { apiKey: entered.apiKey }),
            ...(entered.endpoint === undefined ? {} : { endpoint: entered.endpoint }),
          });
          if (!result.ok) return { ok: false, reason: result.message } as const;
          if (credential !== null && entered.apiKey !== undefined) {
            const stored = yield* vault.put(credential.secret, entered.apiKey).pipe(Effect.as(true), Effect.catchTag("SecretVaultError", () => Effect.succeed(false)));
            if (!stored) return { ok: false, reason: KEYCHAIN_UNAVAILABLE } as const;
          }
          if (credential !== null && entered.endpoint !== undefined) yield* endpoints.put(credential.id, entered.endpoint);
          broken.delete(use);
          const next = yield* keepBroken(yield* configure(yield* store.load(), { kind: "user" }, use, choice, model, state, "通った").pipe(Effect.orDie));
          yield* store.save(next);
          yield* ai.install(use, result.connected, choice);
          if (credential !== null && state === "いま入れた") yield* reconnectSharing(use, credential.id);
          yield* ai.setActive(next.status === "使える");
          return { ok: true, value: yield* viewOf(vault, endpoints, next) } as const;
        });

      return AiSettingsService.of({
        view: () => Effect.flatMap(store.load(), (settings) => viewOf(vault, endpoints, settings)),
        configure: configureUse,
        describeYourself: (text) =>
          Effect.gen(function* () {
            const described = yield* describeYourself(yield* store.load(), { kind: "user" }, text).pipe(Effect.result);
            if (described._tag === "Failure") return { ok: false, reason: described.failure.reason } as const;
            yield* store.save(described.success);
            return { ok: true, value: yield* viewOf(vault, endpoints, described.success) } as const;
          }),
        onChanged: (listener) => Effect.sync(() => void listeners.push(listener)),
      });
    }),
  );
}
