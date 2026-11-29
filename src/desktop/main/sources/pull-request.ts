import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { GitHubClientLive } from "../../../sources/github/github-client-live.js";
import { DocumentStore } from "../../../store/document-store.js";
import { reject as rejectAccount } from "../../../domain/account/account.js";
import { accounts } from "./account-service.js";
import { GitHubScope } from "./gateway.js";
import type { SecretVault } from "../secrets/secret-vault.js";

export type PullRequestLocation = { repository: string; number: number; apiUrl: string; token: Redacted.Redacted<string> };

/** uri（github://login@github.com/owner/repo/pull/N）から、つないでいるアカウントのトークンと PR を引く（引けなければ null） */
export const locatePullRequest = (vault: SecretVault["Service"], docs: DocumentStore["Service"]) => (uri: string) =>
  Effect.gen(function* () {
    const match = /^(github:\/\/[^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(uri);
    if (match === null) return null;
    const [, origin, owner, repo, number] = match as unknown as [string, string, string, string, string];
    const account = (yield* accounts.all().pipe(Effect.orElseSucceed(() => []))).find((a) => a.origin === origin && a.status === "つないでいる");
    if (account === undefined) return null;
    const scope = yield* Schema.decodeUnknownEffect(GitHubScope)(account.scope).pipe(Effect.option);
    const token = Option.isSome(scope) ? yield* vault.get(scope.value.secret) : Option.none<Redacted.Redacted<string>>();
    if (Option.isNone(token)) return null;
    return { repository: `${owner}/${repo}`, number: Number(number), apiUrl: `https://api.github.com/repos/${owner}/${repo}/pulls/${number}`, token: token.value } satisfies PullRequestLocation as PullRequestLocation;
  }).pipe(Effect.provideService(DocumentStore, docs));

/** GitHub が 401 で答えた（トークンが切れた・取り消された）。403 は権限が足りないだけでトークンは通っているので含めない */
export const isTokenRejected = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error && error._tag === "GitHubRequestError" && "status" in error && error.status === 401;

/**
 * 書き込み・見張りで、対象のアカウントのトークンが通らないと分かった（account.spec の reject。気づいたのはアプリ）。
 * つないでいるアカウントだけをつなぎ直しが要るにする（取り込みと同じく、通らないトークンで問い合わせ続けないため）
 */
export const rejectTokenOf = (docs: DocumentStore["Service"]) => (uri: string) =>
  Effect.gen(function* () {
    const origin = /^(github:\/\/[^/]+)\//.exec(uri)?.[1];
    if (origin === undefined) return;
    const account = (yield* accounts.all().pipe(Effect.orElseSucceed(() => []))).find((a) => a.origin === origin && a.status === "つないでいる");
    if (account === undefined) return;
    const rejected = yield* rejectAccount(account, { kind: "app" }, "トークンが切れた").pipe(Effect.option);
    if (Option.isSome(rejected)) yield* accounts.save(rejected.value);
  }).pipe(Effect.provideService(DocumentStore, docs));

export const githubClient = (token: Redacted.Redacted<string>) => GitHubClientLive({ token }).pipe(Layer.provide(FetchHttpClient.layer));
