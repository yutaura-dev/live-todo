import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Duration, Effect, Layer, Option, Schema } from "effect";
import { GmailClientLive, Gws } from "../../../sources/gmail/gmail-client-live.js";
import { fetchGmail } from "./gmail.js";
import { FetchHttpClient } from "effect/http";
import { Redacted } from "effect";
import { SecretVault } from "../secrets/secret-vault.js";
import { SlackClient, type SlackClientError } from "../../../sources/slack/slack-client.js";
import { SLACK_SESSION_ERRORS, SlackClientLive } from "../../../sources/slack/slack-client-live.js";
import { fetchSlack, type SlackCursorUnreadableError } from "./slack.js";
import { makeSlackNameCache, withCachedNames } from "./slack-name-cache.js";
import type { Account } from "../../../domain/account/account.js";
import type { GitHubRateLimitedError, GitHubRequestError, GitHubResponseError } from "../../../sources/github/github-adapter.js";
import type { ObservedChange } from "../ingest/ingestor.js";
import { fetchGitHub, type GitHubViewer, githubRepositories, githubViewer } from "./github.js";

export class SourceFetchError extends Schema.TaggedError<SourceFetchError>()("SourceFetchError", {
  reason: Schema.Literals(["トークンが通らない", "回数の上限", "ネットワーク", "Source のエラー", "想定外の応答", "カーソルが使えない"]),
  /** 回数の上限のとき、Source が言ったやり直してよい時刻（ISO 8601） */
  retryAt: Schema.optional(Schema.String),
  /** Source が言った理由のコード（Slack の missing_argument など。記録して画面に出すので、コードの形をしたものだけ） */
  code: Schema.optional(Schema.String),
}) {}

// 応答の文をそのまま通さず、コードの形のものだけを残す（記録と画面に、Source の応答の中身を出さないため）
const ERROR_CODE = /^[A-Za-z0-9_.]{1,64}$/;
const codeOf = (error: string | undefined) => (error !== undefined && ERROR_CODE.test(error) ? error : undefined);

export const toSourceFetchError = (error: GitHubRequestError | GitHubRateLimitedError | GitHubResponseError) => {
  if (error._tag === "GitHubRateLimitedError") return new SourceFetchError({ reason: "回数の上限", retryAt: error.resetAt });
  if (error._tag === "GitHubResponseError") return new SourceFetchError({ reason: "想定外の応答" });
  return new SourceFetchError({ reason: error.status === 401 ? "トークンが通らない" : error.status === undefined ? "ネットワーク" : "Source のエラー" });
};

/** アカウントが持つ、つなぐのに要る情報（トークンそのものは持たず、SecretVault に預けた名前だけ） */
export const GitHubScope = Schema.Struct({
  kind: Schema.Literal("github"),
  secret: Schema.String,
  login: Schema.String,
  teams: Schema.Array(Schema.String),
  /** 取り込むリポジトリの形（owner/repo・owner/*）。なければ、自分が関わるものすべて */
  repositories: Schema.optional(Schema.Array(Schema.String)),
});
export type GitHubScope = typeof GitHubScope.Type;
/** Gmail の認証は gws が持つ（アプリはトークンを持たない）。どのメールアドレスかだけを持つ */
export const GmailScope = Schema.Struct({ kind: Schema.Literal("gmail"), email: Schema.String });

/** Slack はブラウザのセッション（xoxc- のトークンと d の Cookie）で読む（ADR-0010）。秘密は SecretVault に預けた名前だけを持つ。User-Agent はセッションを取ったブラウザのもの */
export const SlackScope = Schema.Struct({
  kind: Schema.Literal("slack"),
  workspace: Schema.String,
  userAgent: Schema.String,
  secret: Schema.String,
  cookieSecret: Schema.String,
  userId: Schema.optional(Schema.String),
  team: Schema.optional(Schema.String),
  /** 自分の表示名（メンションで見える名前。AI に、事実の中の誰が自分かを渡すため）。持つ前に足したアカウントは、起動したときに取る */
  name: Schema.optional(Schema.String),
  /** canvas を取り込むか（account.spec の changeScope）。持つ前に足したアカウントは取り込む */
  canvas: Schema.optional(Schema.Boolean),
});
export type SlackScope = typeof SlackScope.Type;

/** セッションを送る口。セッションか User-Agent が欠けていれば作らない（違う User-Agent で送ると全端末のログアウトを招くことがあるので、空のまま送らない。ADR-0010） */
export type SlackSession = { readonly token: Redacted.Redacted<string>; readonly cookie: Redacted.Redacted<string> };
const isBlank = (value: Redacted.Redacted<string>) => Redacted.value(value).trim() === "";

export const slackLayer = (session: SlackSession, scope: SlackScope) => {
  if (isBlank(session.token) || isBlank(session.cookie) || scope.userAgent.trim() === "") return null;
  return SlackClientLive({ workspace: scope.workspace, token: session.token, cookie: session.cookie, userAgent: scope.userAgent }).pipe(Layer.provide(FetchHttpClient.layer));
};

/** 預かっている Slack のセッション（トークンと Cookie の片方でも欠けていれば none） */
export const storedSlackSession = (vault: SecretVault["Service"], scope: SlackScope) =>
  Effect.gen(function* () {
    const token = yield* vault.get(scope.secret);
    const cookie = yield* vault.get(scope.cookieSecret);
    return Option.isSome(token) && Option.isSome(cookie) ? Option.some<SlackSession>({ token: token.value, cookie: cookie.value }) : Option.none<SlackSession>();
  });

export const toSlackFetchError = (error: SlackClientError | SlackCursorUnreadableError) => {
  if (error._tag === "SlackCursorUnreadableError") return new SourceFetchError({ reason: "カーソルが使えない" });
  if (error._tag === "SlackRateLimitedError") return new SourceFetchError({ reason: "回数の上限", retryAt: error.resetAt });
  if (error.error !== undefined && SLACK_SESSION_ERRORS.has(error.error)) return new SourceFetchError({ reason: "トークンが通らない" });
  if (error.kind === "接続") return new SourceFetchError({ reason: "ネットワーク" });
  if (error.kind === "応答の形") {
    const method = codeOf(error.method);
    const path = codeOf(error.path);
    return new SourceFetchError(method === undefined ? { reason: "想定外の応答" } : { reason: "想定外の応答", code: path === undefined ? method : `${method}:${path}` });
  }
  const code = codeOf(error.error);
  const method = codeOf(error.method);
  if (code === undefined) return new SourceFetchError({ reason: "Source のエラー" });
  return new SourceFetchError({ reason: "Source のエラー", code: method === undefined ? code : `${method}:${code}` });
};

const gwsLayer = Gws.layer.pipe(Layer.provide(NodeServices.layer));
const Profile = Schema.Struct({ emailAddress: Schema.String });

/** 外の Source を呼ぶ口（テストでは差し替える） */
export class SourceGateway extends Context.Service<
  SourceGateway,
  {
    /** 渡したトークンの持ち主（足す・つなぎ直すときに、預ける前のトークンで確かめるため、名前ではなく値を受け取る） */
    githubViewer(token: Redacted.Redacted<string>): Effect.Effect<Option.Option<GitHubViewer>, SourceFetchError>;
    /** トークンで見えるリポジトリの名前（範囲を決めるときに当てはまる数を見せるため。取れなければ none） */
    githubRepositories(token: Redacted.Redacted<string>): Effect.Effect<Option.Option<ReadonlyArray<string>>>;
    /** gws でログインしている Gmail のメールアドレス（読めなければ none） */
    gmailEmail(): Effect.Effect<Option.Option<string>, SourceFetchError>;
    /** gws auth login でブラウザの Google のサインインを開き、済むまで待つ（済んだら true） */
    gmailSignIn(): Effect.Effect<boolean>;
    /** Slack のセッションの持ち主（通らなければ none） */
    /** name は自分の表示名（取れなければなし） */
    slackUser(scope: SlackScope, session: SlackSession): Effect.Effect<Option.Option<{ userId: string; team: string; name?: string }>, SourceFetchError>;
    /** stream: 取り込む種類。others: 同じアカウントのほかの種類のカーソル（Slack のメンション・DM・返信が、To-do・Saved と重ねないために読む） */
    fetch(account: Account, cursor: unknown, context: { stream: string; others: ReadonlyMap<string, unknown> }): Effect.Effect<{ changes: ReadonlyArray<ObservedChange>; nextCursor: unknown }, SourceFetchError>;
  }
>()("live-todo/desktop/SourceGateway") {
  static readonly live = Layer.effect(
    SourceGateway,
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      const names = makeSlackNameCache();
      return SourceGateway.of({
        githubViewer: (token) => {
          if (isBlank(token)) return Effect.fail(new SourceFetchError({ reason: "トークンが通らない" }));
          return githubViewer(Redacted.value(token)).pipe(Effect.mapError(toSourceFetchError));
        },
        githubRepositories: (token) => (isBlank(token) ? Effect.succeed(Option.none()) : githubRepositories(Redacted.value(token))),
        gmailSignIn: () =>
          Effect.gen(function* () {
            return (yield* (yield* Gws).run(["auth", "login"])).exitCode === 0;
          }).pipe(Effect.provide(gwsLayer), Effect.timeoutOption(Duration.minutes(10)), Effect.map(Option.getOrElse(() => false)), Effect.orElseSucceed(() => false)),
        gmailEmail: () =>
          Effect.gen(function* () {
            const result = yield* (yield* Gws).run(["gmail", "users", "getProfile", "--params", JSON.stringify({ userId: "me" })]);
            if (result.exitCode !== 0) return Option.none<string>();
            return Option.map(Schema.decodeUnknownOption(Schema.fromJsonString(Profile))(result.stdout), (profile) => profile.emailAddress);
          }).pipe(Effect.provide(gwsLayer), Effect.orElseSucceed(() => Option.none<string>())),
        slackUser: (scope, session) => {
          const layer = slackLayer(session, scope);
          if (layer === null) return Effect.succeed(Option.none());
          return Effect.gen(function* () {
            const client = yield* SlackClient;
            const me = yield* client.authTest;
            // 表示名は手がかりなので、取れなくてもつなぐのは止めない
            const name = Option.getOrUndefined(yield* client.userName(me.userId).pipe(Effect.orElseSucceed(() => Option.none<string>())));
            return Option.some({ userId: me.userId, team: me.team, ...(name === undefined ? {} : { name }) });
          }).pipe(Effect.provide(layer), Effect.orElseSucceed(() => Option.none()));
        },
        fetch: (account, cursor, context) =>
          Effect.gen(function* () {
            const slack = Schema.decodeUnknownOption(SlackScope)(account.scope);
            if (Option.isSome(slack)) {
              const session = yield* storedSlackSession(vault, slack.value);
              const layer = Option.isNone(session) ? null : slackLayer(session.value, slack.value);
              if (layer === null) return yield* new SourceFetchError({ reason: "トークンが通らない" });
              return yield* fetchSlack(account.origin, slack.value.workspace, context.stream, cursor, context.others).pipe(
                Effect.provide(withCachedNames(names, slack.value.workspace, layer)),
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
            const stored = yield* vault.get(scope.secret);
            if (Option.isNone(stored) || isBlank(stored.value)) return yield* new SourceFetchError({ reason: "トークンが通らない" });
            return yield* fetchGitHub({ token: Redacted.value(stored.value), origin: account.origin, viewer: { login: scope.login, teams: scope.teams }, cursor, repositories: scope.repositories }).pipe(
              Effect.catchTags({
                GitHubRateLimitedError: (error) => Effect.fail(toSourceFetchError(error)),
                GitHubResponseError: (error) => Effect.fail(toSourceFetchError(error)),
                GitHubRequestError: (error) => Effect.fail(toSourceFetchError(error)),
                InvalidRepositoryPatternError: () => Effect.fail(new SourceFetchError({ reason: "想定外の応答" })),
              }),
            );
          }),
      });
    }),
  );
}
