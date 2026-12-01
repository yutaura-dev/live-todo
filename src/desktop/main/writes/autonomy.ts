import { Effect, Option, Schema } from "effect";
import { AutonomyPolicy, forgetAccount } from "../../../domain/autonomy/autonomy-policy.js";
import { documentsOf } from "../../../store/document-store.js";
import { makeKeyedLock } from "../../../store/keyed-lock.js";

// 操作の一覧（autonomy-operations.ts）と分けているのは、AccountService が外したときにここを使い、操作の一覧が読む write-provider は AccountService を読むので、まとめると読み込みが循環するため

// PC に 1 つなので、決まった ID で 1 件だけ持つ
export const policies = documentsOf("autonomy-policy", Schema.Struct({ id: Schema.String, policy: AutonomyPolicy }));
export const currentPolicy = Effect.map(policies.find("current"), (found): AutonomyPolicy => (Option.isSome(found) ? found.value.policy : { limits: [] }));

// 範囲を決める（WriteService）と、アカウントを外したときに上限を捨てる（AccountService）が同じ 1 件を読んで書き直すので、鍵を両方から取れるここに置く。
// 別々だと、外したアカウントの上限を、追い越した決め直しが書き戻す
export const lockPolicy = Effect.runSync(makeKeyedLock);

/** アカウントを外したので、そのアカウントの上限を捨てる（account.spec の remove → autonomy-policy の forgetAccount） */
export const forgetAccountLimits = (accountId: string) =>
  lockPolicy("current")(
    Effect.gen(function* () {
      const policy = yield* currentPolicy;
      const next = yield* Effect.orDie(forgetAccount(policy, { kind: "app" }, accountId));
      if (next.limits.length !== policy.limits.length) yield* policies.save({ id: "current", policy: next });
    }),
  );
