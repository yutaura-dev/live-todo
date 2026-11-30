import { Context, Effect, Layer, Option, Ref, Schema } from "effect";
import { DocumentStore } from "../../../store/document-store.js";

const KIND = "ai-endpoint";
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ endpoint: Schema.String })));

/**
 * つなぎ先ごとのエンドポイント（今は Azure だけ）。秘匿情報ではないので暗号化せずに置き、画面にも見せる。
 * SecretVault に一緒に入れない理由: SecretVault は値を renderer に返さない決まりで、エンドポイントは画面で見て直せるようにしたいため
 */
export class AiEndpoints extends Context.Service<
  AiEndpoints,
  { get(credential: string): Effect.Effect<Option.Option<string>>; put(credential: string, endpoint: string): Effect.Effect<void> }
>()("live-todo/desktop/AiEndpoints") {
  static readonly layer = Layer.effect(
    AiEndpoints,
    Effect.gen(function* () {
      const docs = yield* DocumentStore;
      return AiEndpoints.of({
        get: (credential) => Effect.map(docs.get(KIND, credential), (body) => Option.map(Option.flatMap(body, decode), ({ endpoint }) => endpoint)),
        put: (credential, endpoint) => docs.put(KIND, credential, JSON.stringify({ endpoint })),
      });
    }),
  );

  /** テスト用 */
  static readonly memory = (initial: Readonly<Record<string, string>> = {}) =>
    Layer.effect(
      AiEndpoints,
      Effect.gen(function* () {
        const values = yield* Ref.make(new Map(Object.entries(initial)));
        return AiEndpoints.of({
          get: (credential) => Effect.map(Ref.get(values), (map) => Option.fromNullishOr(map.get(credential))),
          put: (credential, endpoint) => Ref.update(values, (map) => new Map(map).set(credential, endpoint)),
        });
      }),
    );
}
