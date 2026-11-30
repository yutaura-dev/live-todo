import { Effect, Schema } from "effect";
import { guard } from "../denied.js";

// specs/autonomy-policy.spec.ts。AI が頼まれず・承認されずに、どこまで自動でやってよいかをユーザーが決める（ADR-0023）

export const Level = Schema.Literals(["調べる", "ローカルの書き込み", "外への書き込み（下書き）", "外への書き込み（本番）"]);
export type Level = typeof Level.Type;
const ORDER: ReadonlyArray<Level> = ["調べる", "ローカルの書き込み", "外への書き込み（下書き）", "外への書き込み（本番）"];
/** 上限を決めていない操作は、ローカルの書き込みまで（新しく足された操作が、知らないうちに外へ書き込まないように） */
const UNSET_LIMIT: Level = "ローカルの書き込み";

/**
 * account はアカウントの ID。アカウントに属さない操作（Claude Code の作業）は持たない。
 * null ではなく「持たない」にするのは、アカウントごとに持つ前に保存した行（account がない）を、そのまま読めるようにするため
 */
const Limit = Schema.Struct({ account: Schema.optionalKey(Schema.String), operation: Schema.String, limit: Level });
export const AutonomyPolicy = Schema.Struct({ limits: Schema.Array(Limit) });
export type AutonomyPolicy = typeof AutonomyPolicy.Type;
export type PolicyActor = { readonly kind: "user" } | { readonly kind: "app" };
export type LimitKey = { readonly account: string | null; readonly operation: string };
export type AccountState = "つないでいる" | "つなぎ直しが要る" | "つないでいない" | "外した" | "アカウントに属さない操作";
export type AccountFound = "特定できた" | "特定できない" | "アカウントに属さない操作";

const isKey = (key: LimitKey) => (entry: AutonomyPolicy["limits"][number]) => (entry.account ?? null) === key.account && entry.operation === key.operation;

export const initialPolicy = Effect.fn("AutonomyPolicy.initial")(function* (actor: PolicyActor) {
  yield* guard("autonomy-policy", "initial")(actor.kind === "app", "アプリだけ");
  return { limits: [] } as AutonomyPolicy;
});

/** 同じアカウント×操作の上限は置き換える（同じアカウント×操作の上限は 1 つだけ） */
export const setOperationLimit = Effect.fn("AutonomyPolicy.setOperationLimit")(function* (
  policy: AutonomyPolicy,
  actor: PolicyActor,
  key: LimitKey,
  limit: Level,
  account: AccountState,
  operation: "その Source が持つ操作" | "その Source が持たない操作",
) {
  const check = guard("autonomy-policy", "setOperationLimit");
  yield* check(actor.kind === "user", "ユーザーだけ");
  yield* check(account !== "つないでいない" && account !== "外した", "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ");
  yield* check(operation === "その Source が持つ操作", "そのアカウントの Source が持つ操作だけ");
  const entry = key.account === null ? { operation: key.operation, limit } : { account: key.account, operation: key.operation, limit };
  return { limits: [...policy.limits.filter((e) => !isKey(key)(e)), entry] } as AutonomyPolicy;
});

export const clearOperationLimit = Effect.fn("AutonomyPolicy.clearOperationLimit")(function* (policy: AutonomyPolicy, actor: PolicyActor, key: LimitKey) {
  yield* guard("autonomy-policy", "clearOperationLimit")(actor.kind === "user", "ユーザーだけ");
  return { limits: policy.limits.filter((e) => !isKey(key)(e)) } as AutonomyPolicy;
});

/** アカウントを外したので、そのアカウントの上限を捨てる（同じ ID で足し直しても、決めていないから始まるように） */
export const forgetAccount = Effect.fn("AutonomyPolicy.forgetAccount")(function* (policy: AutonomyPolicy, actor: PolicyActor, accountId: string) {
  yield* guard("autonomy-policy", "forgetAccount")(actor.kind === "app", "アプリだけ（アカウントを外したとき）");
  return { limits: policy.limits.filter((e) => e.account !== accountId) } as AutonomyPolicy;
});

export type Target = "外に書き込まない" | "その Task の事実そのもの" | "ほかの対象（同じアカウントでも）" | "元の事実と違う場所に作る";

/** 判断表「自動でやってよいか」 */
export function allowed(level: Level, account: AccountFound, limit: Level | "決めていない", target: Target): "自動でやる" | "ユーザーが頼む・承認する" {
  const ceiling = limit === "決めていない" || account === "特定できない" ? UNSET_LIMIT : limit;
  if (ORDER.indexOf(level) > ORDER.indexOf(ceiling)) return "ユーザーが頼む・承認する";
  if (target === "ほかの対象（同じアカウントでも）" || target === "元の事実と違う場所に作る") return "ユーザーが頼む・承認する";
  return "自動でやる";
}

/** 前に操作ごとに保存した（account を持たない）行は、account: null で引いたときだけ当たる。アカウントへの書き込みはアカウントの ID で引くので、どのアカウントにも当たらない */
export const limitOf = (policy: AutonomyPolicy, account: string | null, operation: string): Level | "決めていない" =>
  policy.limits.find(isKey({ account, operation }))?.limit ?? "決めていない";
