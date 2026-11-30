import { Predicate, Schema } from "effect";
import { AiRole } from "./record.js";

/**
 * AI に届かなかった（認証・上限・通信・provider の不調）。答えの中身とは関係がないので、Task も振り分けも変えず、次の同期でやり直す。
 * 答えなかった（断られた・形に合わない）はエラーにせず、Answer の値で返す（呼ぶ側に、ユーザーに回す扱いを必ず書かせるため）。
 */
export class AiUnreachableError extends Schema.TaggedError<AiUnreachableError>()("AiUnreachableError", {
  role: AiRole,
  purpose: Schema.String,
  reason: Schema.Literals(["Authentication", "Permission", "RateLimit", "Quota", "Network", "Provider", "InvalidResponse", "Request", "Unknown"]),
  /** provider が返した理由（Unsupported parameter・DeploymentNotFound など）。分類だけでは何を直せばよいか分からないので、設定画面で見せる */
  detail: Schema.optional(Schema.String),
}) {}

const MAX_DETAIL = 300;

/** provider が返した理由を、AiUnreachableError に残せる形にする（1 行にそろえ、長すぎるものは切り詰める） */
export const detailOf = (error: { readonly reason: object }): { detail?: string } => {
  const raw = Predicate.hasProperty(error.reason, "description") && Predicate.isString(error.reason.description) ? error.reason.description : undefined;
  const description = raw?.replace(/\s+/g, " ").trim();
  return description === undefined || description === "" ? {} : { detail: description.slice(0, MAX_DETAIL) };
};
