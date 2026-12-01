import { Effect, Schema } from "effect";

// specs/ai-settings.spec.ts の AI Settings（PC に 1 つ）

/** どれを使うか（プラットフォームとモデル。Agent はモデルを選ばないので null） */
export const Choice = Schema.Struct({ platform: Schema.String, model: Schema.NullOr(Schema.String) });
export type Choice = typeof Choice.Type;

export const AiUse = Schema.Literals(["decisions", "generation", "agent"]);
export type AiUse = typeof AiUse.Type;

export const AiProblem = Schema.Struct({
  use: Schema.Literals(["Decisions", "Generation", "Agent"]),
  reason: Schema.Literals(["API キーが切れた", "権限がない"]),
});
export type AiProblem = typeof AiProblem.Type;

export const AiSettings = Schema.Struct({
  status: Schema.Literals(["初期設定中", "使える", "使えない"]),
  uses: Schema.Struct({ decisions: Schema.NullOr(Choice), generation: Schema.NullOr(Choice), agent: Schema.NullOr(Choice) }),
  problem: Schema.NullOr(AiProblem),
  /** あなたについて（ユーザーが書いた。AI に渡す材料に添える）。持つ前に保存した設定は空として読む */
  profile: Schema.optionalKey(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
});
export type AiSettings = typeof AiSettings.Type;

export type AiSettingsActor = { readonly kind: "user" } | { readonly kind: "app" };

export class AiSettingsDenied extends Schema.TaggedError<AiSettingsDenied>()("AiSettingsDenied", { operation: Schema.String, reason: Schema.String }) {}

const guard = (operation: string) => (holds: boolean, reason: string) => (holds ? Effect.void : Effect.fail(new AiSettingsDenied({ operation, reason })));

export const initialSettings: AiSettings = { status: "初期設定中", uses: { decisions: null, generation: null, agent: null }, problem: null, profile: "" };

/** あなたについての上限（AI に毎回渡すので。ai-settings.spec の describeYourself） */
export const PROFILE_MAX_CHARS = 500;

/** あなたについてを書く・書き直す（前後の空白は落とす。空にすれば渡さない） */
export const describeYourself = Effect.fn("AiSettings.describeYourself")(function* (settings: AiSettings, actor: AiSettingsActor, text: string) {
  const ensure = guard("describeYourself");
  const profile = text.trim();
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(profile.length <= PROFILE_MAX_CHARS, "500 字以内のときだけ（AI に毎回渡すので）");
  return { ...settings, profile };
});

export type AiModel = "選んだ・入れた" | "要らない" | "ない";
export type AiCredential = "預かっている" | "いま入れた" | "要らない" | "ない" | "Azure 以外のエンドポイント" | "預けられない";

const USE_KEY = { Decisions: "decisions", Generation: "generation", Agent: "agent" } as const satisfies Record<AiProblem["use"], AiUse>;

/** 使い道を 1 つ設定する・選び直す・直す。3 つとも設定して確かめたら使える（認証が通らなかったものを直したときも） */
export const configure = Effect.fn("AiSettings.configure")(function* (
  settings: AiSettings,
  actor: AiSettingsActor,
  use: AiUse,
  choice: Choice,
  model: AiModel,
  credential: AiCredential,
  check: "通った" | "通らない",
) {
  const ensure = guard("configure");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(model !== "ない", "モデルを選んだか入れたときだけ（モデルを選ばない Agent は除く）");
  yield* ensure(credential !== "ない", "認証情報を預かっているか、いま入れたときだけ（認証情報の要らない AI は除く）");
  yield* ensure(credential !== "Azure 以外のエンドポイント", "エンドポイントが Azure のホストのときだけ（API キーを送る先なので、ほかのホストには送らない）");
  yield* ensure(credential !== "預けられない", "いま入れたキーを預けられるときだけ（キーチェーンが使えなければ、平文で保存せず使わない）");
  yield* ensure(check === "通った", "認証を確かめて通ったときだけ");
  const uses = { ...settings.uses, [use]: choice };
  const complete = uses.decisions !== null && uses.generation !== null && uses.agent !== null;
  if (!complete) return { ...settings, uses };
  // 通らなかった使い道が残っているのに使えるに戻すと、次に呼ぶまで黙って動いてしまう
  if (settings.status === "使えない" && settings.problem !== null && USE_KEY[settings.problem.use] !== use) return { ...settings, uses };
  return { ...settings, status: "使える" as const, uses, problem: null };
});

/** 認証が通らなかった（呼んだら断られた）。直すまで、アプリ全体を使えない */
export const reject = Effect.fn("AiSettings.reject")(function* (settings: AiSettings, actor: AiSettingsActor, problem: AiProblem) {
  const ensure = guard("reject");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(settings.status === "使える", "使えるときだけ");
  return { ...settings, status: "使えない" as const, problem };
});
