import { Context, Effect, Layer, Option, Schema } from "effect";
import { GitHubClient } from "../../../sources/github/github-adapter.js";
import { DocumentStore } from "../../../store/document-store.js";
import { githubClient, isTokenRejected, locatePullRequest, rejectTokenOf } from "../sources/pull-request.js";
import { SecretVault } from "../secrets/secret-vault.js";

const UNKNOWN: ConditionVerdict = { verdict: "分からない", fingerprint: null };
const Pull = Schema.Struct({ state: Schema.String, merged: Schema.optional(Schema.Boolean), head: Schema.Struct({ sha: Schema.String }) });

/** PR が merge されたか。問い合わせられなければ分からない（トークンが通らなかったなら、そうと分かるようにする） */
export const mergedVerdictOf = (apiUrl: string): Effect.Effect<ConditionVerdict, never, GitHubClient> =>
  Effect.gen(function* () {
    const raw = yield* (yield* GitHubClient).getPullRequest(apiUrl);
    // PR が消えたら、もう merge されようがない
    if (Option.isNone(raw)) return { verdict: "達成できない", fingerprint: "gone" } as ConditionVerdict;
    const pull = yield* Schema.decodeUnknownEffect(Pull)(raw.value);
    const fingerprint = `${pull.state}:${pull.merged === true}:${pull.head.sha}`;
    if (pull.merged === true) return { verdict: "成り立った", fingerprint } as ConditionVerdict;
    // 閉じた PR は開き直せるので、達成できないにしても、また開いたら待ち直す（resetCondition）
    return { verdict: pull.state === "closed" ? "達成できない" : "まだ", fingerprint } as ConditionVerdict;
  }).pipe(Effect.catch((error) => Effect.succeed(isTokenRejected(error) ? ({ ...UNKNOWN, tokenRejected: true } as const) : UNKNOWN)));

/**
 * 確かめた結果。分からない（問い合わせられない・アカウントがつながっていない）ときは、成り立たないとも決めない（fail closed）。
 * fingerprint は判定に効く値だけを並べたもの（変わらなければ、見張りの間隔を延ばす）
 */
export type ConditionVerdict = { readonly verdict: "成り立った" | "まだ" | "達成できない" | "分からない"; readonly fingerprint: string | null; readonly tokenRejected?: true };

/** 待つ条件の一覧（計画を書く Generation に渡す。ここにない条件は計画に書かせない）。一度起きたら取り消されない出来事だけを置く（condition.value.ts） */
export const CONDITIONS = [{ name: "github.merged", description: "PR が merge される。subjectUri は PR の uri" }] as const;

/** 待つ条件を確かめる口（Source ごとの provider。テストでは差し替える） */
export class ConditionChecker extends Context.Service<ConditionChecker, { check(subjectUri: string, name: string): Effect.Effect<ConditionVerdict> }>()("live-todo/desktop/ConditionChecker") {
  static readonly live =
    Layer.effect(
      ConditionChecker,
      Effect.gen(function* () {
        const docs = yield* DocumentStore;
        const locate = locatePullRequest(yield* SecretVault, docs);
        const rejectToken = rejectTokenOf(docs);

        const check = (subjectUri: string, name: string): Effect.Effect<ConditionVerdict> =>
          Effect.gen(function* () {
            if (name !== "github.merged") return UNKNOWN;
            const target = yield* locate(subjectUri);
            if (target === null) return UNKNOWN;
            const verdict = yield* mergedVerdictOf(target.apiUrl).pipe(Effect.provide(githubClient(target.token)));
            if (verdict.tokenRejected === true) yield* rejectToken(subjectUri);
            return verdict;
          });

        return ConditionChecker.of({ check });
      }),
    );
}
