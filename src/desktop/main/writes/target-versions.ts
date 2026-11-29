import { Context, Effect, Layer, Option, Schema } from "effect";
import { paramsOf, WriteProvider } from "./write-provider.js";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** 計画を立てたときの、書き込む対象の今の版を書き込み先に聞く口（Planner が、書き込みの Action Item・完了したときにすることに持たせる） */
export class TargetVersions extends Context.Service<TargetVersions, { versionOf(subjectUri: string, operation: string, paramsJson: string): Effect.Effect<string | null> }>()(
  "live-todo/desktop/TargetVersions",
) {
  static readonly fromProvider = Layer.effect(
    TargetVersions,
    Effect.gen(function* () {
      const provider = yield* WriteProvider;
      return TargetVersions.of({
        versionOf: (subjectUri, operation, paramsJson) =>
          Effect.gen(function* () {
            // 中身を読めないものは書き込まないので、書き込み先に聞かない（版を持たなければ、版を持つ操作は書き込むときに断られる）
            const params = Option.flatMap(decodeJson(paramsJson), (raw) => paramsOf(operation, raw));
            if (Option.isNone(params)) return null;
            return (yield* provider.inspect(subjectUri, operation, params.value)).version;
          }),
      });
    }),
  );
}
