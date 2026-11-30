import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { AiProblem, AiSettings, initialSettings } from "../domain/ai-settings/ai-settings.js";
import { StoreDatabase } from "./database.js";
import { aiSettings } from "./schema.js";

const ROW_ID = 1;
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(AiSettings));

// プラットフォームを provider と呼んでいた版の形。読めないと初期設定中に戻り、3 つとも選び直すことになるので、読み替える
const LegacyChoice = Schema.NullOr(Schema.Struct({ provider: Schema.String, model: Schema.NullOr(Schema.String) }));
const LegacyAiSettings = Schema.Struct({
  status: AiSettings.fields.status,
  uses: Schema.Struct({ decisions: LegacyChoice, generation: LegacyChoice, agent: LegacyChoice }),
  problem: Schema.NullOr(AiProblem),
});
const decodeLegacy = Schema.decodeUnknownEffect(Schema.fromJsonString(LegacyAiSettings));
const fromLegacyChoice = (choice: typeof LegacyChoice.Type) => (choice === null ? null : { platform: choice.provider, model: choice.model });
const fromLegacy = (legacy: typeof LegacyAiSettings.Type): AiSettings => ({
  ...legacy,
  uses: { decisions: fromLegacyChoice(legacy.uses.decisions), generation: fromLegacyChoice(legacy.uses.generation), agent: fromLegacyChoice(legacy.uses.agent) },
});
const decodeAny = (raw: string) => decode(raw).pipe(Effect.catch(() => Effect.map(decodeLegacy(raw), fromLegacy)));

export class AiSettingsStore extends Context.Service<AiSettingsStore, { load(): Effect.Effect<AiSettings>; save(settings: AiSettings): Effect.Effect<void> }>()(
  "live-todo/store/AiSettingsStore",
) {
  static readonly layer = Layer.effect(
    AiSettingsStore,
    Effect.gen(function* () {
      const db = yield* StoreDatabase;
      // 読めない設定は、初めからやり直してもらう（キーは持たないので、選び直すだけで済む）
      const load = () =>
        db
          .select()
          .from(aiSettings)
          .where(eq(aiSettings.id, ROW_ID))
          .pipe(
            Effect.orDie,
            Effect.flatMap(([row]) => (row === undefined ? Effect.succeed(initialSettings) : decodeAny(row.settings).pipe(Effect.orElseSucceed(() => initialSettings)))),
          );
      const save = (settings: AiSettings) => {
        const row = { id: ROW_ID, settings: JSON.stringify(settings) };
        return db.insert(aiSettings).values(row).onConflictDoUpdate({ target: aiSettings.id, set: row }).pipe(Effect.asVoid, Effect.orDie);
      };
      return AiSettingsStore.of({ load, save });
    }),
  );
}
