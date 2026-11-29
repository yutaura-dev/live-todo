import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { GitHubClientLive } from "../../../sources/github/github-client-live.js";
import { DocumentStore } from "../../../store/document-store.js";
import { accounts } from "./account-service.js";
import { GitHubScope } from "./gateway.js";

export type PullRequestLocation = { repository: string; number: number; apiUrl: string; token: string };

/** uri（github://login@github.com/owner/repo/pull/N）から、つないでいるアカウントのトークンと PR を引く（引けなければ null） */
export const locatePullRequest = (env: Readonly<Record<string, string | undefined>>, docs: DocumentStore["Service"]) => (uri: string) =>
  Effect.gen(function* () {
    const match = /^(github:\/\/[^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(uri);
    if (match === null) return null;
    const [, origin, owner, repo, number] = match as unknown as [string, string, string, string, string];
    const account = (yield* accounts.all().pipe(Effect.orElseSucceed(() => []))).find((a) => a.origin === origin && a.status === "つないでいる");
    if (account === undefined) return null;
    const scope = yield* Schema.decodeUnknownEffect(GitHubScope)(account.scope).pipe(Effect.option);
    const token = Option.isSome(scope) ? env[scope.value.secret] : undefined;
    if (token === undefined) return null;
    return { repository: `${owner}/${repo}`, number: Number(number), apiUrl: `https://api.github.com/repos/${owner}/${repo}/pulls/${number}`, token } satisfies PullRequestLocation as PullRequestLocation;
  }).pipe(Effect.provideService(DocumentStore, docs));

export const githubClient = (token: string) => GitHubClientLive({ token: Redacted.make(token) }).pipe(Layer.provide(FetchHttpClient.layer));
