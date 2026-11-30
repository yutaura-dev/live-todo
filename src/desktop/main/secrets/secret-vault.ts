import { Context, Effect, Layer, Option, Redacted, Ref, Schema } from "effect";
import { DocumentStore } from "../../../store/document-store.js";

export class SecretCipherError extends Schema.TaggedError<SecretCipherError>()("SecretCipherError", {
  reason: Schema.Literals(["暗号化できない", "復号できない"]),
}) {}

/** OS の暗号化（Electron の safeStorage。macOS ではキーチェーンの鍵）。テストでは electron を読まないよう差し替える */
export class SecretCipher extends Context.Service<
  SecretCipher,
  {
    readonly available: Effect.Effect<boolean>;
    /** 暗号文は base64 で返す（アプリのデータに文字列で置くため） */
    encrypt(plain: Redacted.Redacted<string>): Effect.Effect<string, SecretCipherError>;
    decrypt(encrypted: string): Effect.Effect<Redacted.Redacted<string>, SecretCipherError>;
  }
>()("live-todo/desktop/SecretCipher") {
  static readonly unavailable = Layer.succeed(
    SecretCipher,
    SecretCipher.of({
      available: Effect.succeed(false),
      encrypt: () => Effect.fail(new SecretCipherError({ reason: "暗号化できない" })),
      decrypt: () => Effect.fail(new SecretCipherError({ reason: "復号できない" })),
    }),
  );

  /** テスト用。可逆だが平文のままにはしない（保存したものに平文が入らないことを確かめられるように） */
  static readonly reversible = Layer.succeed(
    SecretCipher,
    SecretCipher.of({
      available: Effect.succeed(true),
      encrypt: (plain) => Effect.succeed(`test:${Buffer.from([...Redacted.value(plain)].reverse().join(""), "utf8").toString("base64")}`),
      decrypt: (encrypted) =>
        encrypted.startsWith("test:")
          ? Effect.succeed(Redacted.make([...Buffer.from(encrypted.slice(5), "base64").toString("utf8")].reverse().join("")))
          : Effect.fail(new SecretCipherError({ reason: "復号できない" })),
    }),
  );
}

export class SecretVaultError extends Schema.TaggedError<SecretVaultError>()("SecretVaultError", {
  reason: Schema.Literals(["キーチェーンが使えない", "暗号化できない"]),
}) {}

/**
 * API キー・トークンの預かり先。name は LIVE_TODO_SECRET_<名前>（開発用の上書きの環境変数と同じ名前）。
 * 値は Redacted のまま渡し、renderer には預かっているか（has）だけを返す。
 */
export class SecretVault extends Context.Service<
  SecretVault,
  {
    /** いま預けられるか（キーチェーンが使えるか）。確かめる前に見て、預けられないキーで外に問い合わせない */
    readonly canStore: Effect.Effect<boolean>;
    put(name: string, value: Redacted.Redacted<string>): Effect.Effect<void, SecretVaultError>;
    get(name: string): Effect.Effect<Option.Option<Redacted.Redacted<string>>>;
    has(name: string): Effect.Effect<boolean>;
    remove(name: string): Effect.Effect<void>;
  }
>()("live-todo/desktop/SecretVault") {
  /** 暗号文を DocumentStore に置く。overrides（環境変数）に空でない値があれば、預かったものより先に使う（開発用） */
  static readonly layer = (overrides: Readonly<Record<string, string | undefined>>) =>
    Layer.effect(
      SecretVault,
      Effect.gen(function* () {
        const docs = yield* DocumentStore;
        const cipher = yield* SecretCipher;
        const overrideOf = (name: string) => {
          const value = overrides[name];
          return value === undefined || value.trim() === "" ? Option.none() : Option.some(Redacted.make(value));
        };
        const stored = (name: string) =>
          Effect.gen(function* () {
            const body = yield* docs.get(KIND, name);
            if (Option.isNone(body)) return Option.none<Redacted.Redacted<string>>();
            const decoded = decodeStored(body.value);
            if (Option.isNone(decoded)) return Option.none<Redacted.Redacted<string>>();
            return yield* cipher.decrypt(decoded.value.encrypted).pipe(
              Effect.map(Option.some),
              // 読めない値で外に問い合わせると、通らないトークンとして扱われてしまうので、預かっていないのと同じにする（入れ直してもらう）
              Effect.catchTag("SecretCipherError", () => Effect.logWarning("預かった秘匿情報を復号できない").pipe(Effect.annotateLogs({ name }), Effect.as(Option.none()))),
            );
          });
        const canStore = cipher.available;
        return SecretVault.of({
          canStore,
          put: (name, value) =>
            Effect.gen(function* () {
              if (!(yield* canStore)) return yield* new SecretVaultError({ reason: "キーチェーンが使えない" });
              const encrypted = yield* cipher.encrypt(value).pipe(Effect.mapError(() => new SecretVaultError({ reason: "暗号化できない" })));
              yield* docs.put(KIND, name, JSON.stringify({ encrypted }));
            }),
          get: (name) => {
            const override = overrideOf(name);
            return Option.isSome(override) ? Effect.succeed(override) : stored(name);
          },
          has: (name) => (Option.isSome(overrideOf(name)) ? Effect.succeed(true) : Effect.map(docs.get(KIND, name), Option.isSome)),
          remove: (name) => docs.remove(KIND, name),
        });
      }),
    );

  /** テスト用。渡した値を預かっているものとして持つ（いつでも預けられる） */
  static readonly memory = (initial: Readonly<Record<string, string>> = {}) =>
    Layer.effect(
      SecretVault,
      Effect.gen(function* () {
        const values = yield* Ref.make(new Map(Object.entries(initial).map(([name, value]) => [name, Redacted.make(value)] as const)));
        return SecretVault.of({
          canStore: Effect.succeed(true),
          put: (name, value) => Ref.update(values, (map) => new Map(map).set(name, value)),
          get: (name) => Effect.map(Ref.get(values), (map) => Option.fromNullishOr(map.get(name))),
          has: (name) => Effect.map(Ref.get(values), (map) => map.has(name)),
          remove: (name) =>
            Ref.update(values, (map) => {
              const next = new Map(map);
              next.delete(name);
              return next;
            }),
        });
      }),
    );
}

const KIND = "secret";
const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ encrypted: Schema.String })));
