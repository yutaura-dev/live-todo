import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { GmailClientLive, Gws } from "../../../sources/gmail/gmail-client-live.js";
import { fetchGmail } from "./gmail.js";
import { FetchHttpClient } from "effect/http";
import { Redacted } from "effect";
import { SlackClient, type SlackClientError } from "../../../sources/slack/slack-client.js";
import { SLACK_SESSION_ERRORS, SlackClientLive } from "../../../sources/slack/slack-client-live.js";
import { fetchSlackSaved } from "./slack.js";
import type { Account } from "../../../domain/account/account.js";
import type { GitHubRateLimitedError, GitHubRequestError, GitHubResponseError } from "../../../sources/github/github-adapter.js";
import type { ObservedChange } from "../ingest/ingestor.js";
import { fetchGitHub, type GitHubViewer, githubViewer } from "./github.js";

export class SourceFetchError extends Schema.TaggedError<SourceFetchError>()("SourceFetchError", {
  reason: Schema.Literals(["トークンが通らない", "回数の上限", "ネットワーク", "Source のエラー", "想定外の応答", "カーソルが使えない"]),
  /** 回数の上限のとき、Source が言ったやり直してよい時刻（ISO 8601） */
  retryAt: Schema.optional(Schema.String),
}) {}

export const toSourceFetchError = (error: GitHubRequestError | GitHubRateLimitedError | GitHubResponseError) => {
  if (error._tag === "GitHubRateLimitedError") return new SourceFetchError({ reason: "回数の上限", retryAt: error.resetAt });
  if (error._tag === "GitHubResponseError") return new SourceFetchError({ reason: "想定外の応答" });
  return new SourceFetchError({ reason: error.status === 401 ? "トークンが通らない" : error.status === undefined ? "ネットワーク" : "Source のエラー" });
};

/** アカウントが持つ、つなぐのに要る情報（トークンそのものは持たず、.env.local のどの名前かだけ） */
export const GitHubScope = Schema.Struct({ kind: Schema.Literal("github"), secret: Schema.String, login: Schema.String, teams: Schema.Array(Schema.String) });
export type GitHubScope = typeof GitHubScope.Type;
/** Gmail の認証は gws が持つ（アプリはトークンを持たない）。どのメールアドレスかだけを持つ */
export const GmailScope = Schema.Struct({ kind: Schema.Literal("gmail"), email: Schema.String });

/** Slack はブラウザのセッション（xoxc- のトークンと d の Cookie）で読む（ADR-0010）。秘密は .env.local の名前だけを持つ。User-Agent はセッションを取ったブラウザのもの */
export const SlackScope = Schema.Struct({ kind: Schema.Literal("slack"), workspace: Schema.String, userAgent: Schema.String, secret: Schema.String, cookieSecret: Schema.String, userId: Schema.optional(Schema.String), team: Schema.optional(Schema.String) });
export type SlackScope = typeof SlackScope.Type;

/** セッションを送る口。セッションか User-Agent が欠けていれば作らない（違う User-Agent で送ると全端末のログアウトを招くことがあるので、空のまま送らない。ADR-0010） */
export const slackLayer = (env: Readonly<Record<string, string | undefined>>, scope: SlackScope) => {
  const token = env[scope.secret];
  const cookie = env[scope.cookieSecret];
  if (token === undefined || token.trim() === "" || cookie === undefined || cookie.trim() === "" || scope.userAgent.trim() === "") return null;
  return SlackClientLive({ workspace: scope.workspace, token: Redacted.make(token), cookie: Redacted.make(cookie), userAgent: scope.userAgent }).pipe(Layer.provide(FetchHttpClient.layer));
};

export const toSlackFetchError = (error: SlackClientError) => {
  if (error._tag === "SlackRateLimitedError") return new SourceFetchError({ reason: "回数の上限", retryAt: error.resetAt });
  if (error.error !== undefined && SLACK_SESSION_ERRORS.has(error.error)) return new SourceFetchError({ reason: "トークンが通らない" });
  if (error.kind === "接続") return new SourceFetchError({ reason: "ネットワーク" });
  if (error.kind === "応答の形") return new SourceFetchError({ reason: "想定外の応答" });
  return new SourceFetchError({ reason: "Source のエラー" });
};

const gwsLayer = Gws.layer.pipe(Layer.provide(NodeServices.layer));
const Profile = Schema.Struct({ emailAddress: Schema.String });

/** 外の Source を呼ぶ口（テストでは差し替える） */
export class SourceGateway extends Context.Service<
  SourceGateway,
  {
    githubViewer(secret: string): Effect.Effect<Option.Option<GitHubViewer>, SourceFetchError>;
    /** gws でログインしている Gmail のメールアドレス（読めなければ none） */
    gmailEmail(): Effect.Effect<Option.Option<string>, SourceFetchError>;
    /** Slack のセッションの持ち主（通らなければ none） */
    slackUser(scope: SlackScope): Effect.Effect<Option.Option<{ userId: string; team: string }>, SourceFetchError>;
    fetch(account: Account, cursor: unknown): Effect.Effect<{ changes: ReadonlyArray<ObservedChange>; nextCursor: unknown }, SourceFetchError>;
  }
>()("live-todo/desktop/SourceGateway") {
  static readonly live = (env: Readonly<Record<string, string | undefined>>) =>
    Layer.succeed(
      SourceGateway,
      SourceGateway.of({
        githubViewer: (secret) => {
          const token = env[secret];
          if (token === undefined || token.trim() === "") return Effect.fail(new SourceFetchError({ reason: "トークンが通らない" }));
          return githubViewer(token).pipe(Effect.mapError(toSourceFetchError));
        },
        gmailEmail: () =>
          Effect.gen(function* () {
            const result = yield* (yield* Gws).run(["gmail", "users", "getProfile", "--params", JSON.stringify({ userId: "me" })]);
            if (result.exitCode !== 0) return Option.none<string>();
            return Option.map(Schema.decodeUnknownOption(Schema.fromJsonString(Profile))(result.stdout), (profile) => profile.emailAddress);
          }).pipe(Effect.provide(gwsLayer), Effect.orElseSucceed(() => Option.none<string>())),
        slackUser: (scope) => {
          const layer = slackLayer(env, scope);
          if (layer === null) return Effect.succeed(Option.none());
          return Effect.gen(function* () {
            const me = yield* (yield* SlackClient).authTest;
            return Option.some({ userId: me.userId, team: me.team });
          }).pipe(Effect.provide(layer), Effect.orElseSucceed(() => Option.none()));
        },
        fetch: (account, cursor) =>
          Effect.gen(function* () {
            const slack = Schema.decodeUnknownOption(SlackScope)(account.scope);
            if (Option.isSome(slack)) {
              const layer = slackLayer(env, slack.value);
              if (layer === null) return yield* new SourceFetchError({ reason: "トークンが通らない" });
              return yield* fetchSlackSaved(account.origin, slack.value.workspace, cursor).pipe(
                Effect.provide(layer),
                Effect.mapError(toSlackFetchError),
              );
            }
            const gmail = Schema.decodeUnknownOption(GmailScope)(account.scope);
            if (Option.isSome(gmail)) {
              return yield* fetchGmail(account.origin, gmail.value.email, cursor).pipe(
                Effect.provide(GmailClientLive.pipe(Layer.provide(gwsLayer))),
                Effect.mapError((error) =>
                  error._tag === "GmailCursorUnreadableError"
                    ? new SourceFetchError({ reason: "カーソルが使えない" })
                    : new SourceFetchError({
                      // ログイン先が変わったのも、つなぎ直しが要る（取り込みを止め、アカウントをつなぎ直しが要るにする）
                      reason: error._tag === "GmailAccountChangedError" || ("status" in error && (error.status === 401 || error.status === 403)) ? "トークンが通らない" : "Source のエラー",
                    }),
                ),
              );
            }
            const scope = yield* Schema.decodeUnknownEffect(GitHubScope)(account.scope).pipe(Effect.mapError(() => new SourceFetchError({ reason: "想定外の応答" })));
            const token = env[scope.secret];
            if (token === undefined || token.trim() === "") return yield* new SourceFetchError({ reason: "トークンが通らない" });
            return yield* fetchGitHub({ token, origin: account.origin, viewer: { login: scope.login, teams: scope.teams }, cursor }).pipe(
              Effect.catchTags({
                GitHubRateLimitedError: (error) => Effect.fail(toSourceFetchError(error)),
                GitHubResponseError: (error) => Effect.fail(toSourceFetchError(error)),
                GitHubRequestError: (error) => Effect.fail(toSourceFetchError(error)),
                InvalidRepositoryPatternError: () => Effect.fail(new SourceFetchError({ reason: "想定外の応答" })),
              }),
            );
          }),
      }),
    );
}
