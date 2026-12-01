import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Redacted } from "effect";
import { SecretVault } from "../secrets/secret-vault.js";
import { SlackRateLimitedError, SlackRequestError } from "../../../sources/slack/slack-client.js";
import { GitHubRateLimitedError } from "../../../sources/github/github-adapter.js";
import { SourceGateway, slackLayer, storedSlackSession, toSlackFetchError, toSourceFetchError } from "./gateway.js";
import { SlackCursorUnreadableError } from "./slack.js";

const session = { token: Redacted.make("xoxc-test"), cookie: Redacted.make("xoxd-test") };
const scope = (userAgent: string) =>
  ({ kind: "slack", workspace: "acme.slack.com", userAgent, secret: "LIVE_TODO_SECRET_SLACK_ACME_TOKEN", cookieSecret: "LIVE_TODO_SECRET_SLACK_ACME_COOKIE" }) as const;

describe("Slack のセッションを送る前に確かめる（ADR-0010）", () => {
  it("User-Agent が空なら、セッションを送る口を作らない（違う User-Agent は全端末のログアウトを招くので fail closed）", () => {
    assert.deepStrictEqual([slackLayer(session, scope("")), slackLayer(session, scope("   "))], [null, null]);
  });

  it("User-Agent とセッションがそろっていれば、送る口を作る", () => {
    assert.isNotNull(slackLayer(session, scope("Mozilla/5.0")));
  });
});

describe("Slack のセッションは、預かったトークンと Cookie の両方から引く", () => {
  it.effect("両方を預かっていれば、そのセッションを返す", () =>
    Effect.gen(function* () {
      const found = yield* storedSlackSession(yield* SecretVault, scope("Mozilla/5.0"));
      assert.deepStrictEqual(Option.map(found, (s) => [Redacted.value(s.token), Redacted.value(s.cookie)]), Option.some(["xoxc-test", "xoxd-test"]));
    }).pipe(Effect.provide(SecretVault.memory({ LIVE_TODO_SECRET_SLACK_ACME_TOKEN: "xoxc-test", LIVE_TODO_SECRET_SLACK_ACME_COOKIE: "xoxd-test" }))));

  it.effect("Cookie を預かっていなければ none（片方だけでは送らない）", () =>
    Effect.gen(function* () {
      assert.isTrue(Option.isNone(yield* storedSlackSession(yield* SecretVault, scope("Mozilla/5.0"))));
    }).pipe(Effect.provide(SecretVault.memory({ LIVE_TODO_SECRET_SLACK_ACME_TOKEN: "xoxc-test" }))));
});

describe("取り込むときは、預かったトークンで問い合わせる", () => {
  const github = { id: "github-work", status: "つないでいる", origin: "github://me@github.com", label: "会社", scope: { kind: "github", secret: "LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", login: "me", teams: [] }, problem: null } as const;
  const slack = { id: "slack-acme", status: "つないでいる", origin: "slack://acme.slack.com", label: "会社の Slack", scope: scope("Mozilla/5.0"), problem: null } as const;

  it.effect("GitHub のトークンを預かっていなければ、問い合わせずにトークンが通らないにする", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip((yield* SourceGateway).fetch(github, null, { stream: "通知", others: new Map() }));
      assert.strictEqual(error.reason, "トークンが通らない");
    }).pipe(Effect.provide(SourceGateway.live), Effect.provide(SecretVault.memory())));

  it.effect("Slack のセッションを預かっていなければ、問い合わせずにトークンが通らないにする", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip((yield* SourceGateway).fetch(slack, null, { stream: "To-do・Saved", others: new Map() }));
      assert.strictEqual(error.reason, "トークンが通らない");
    }).pipe(Effect.provide(SourceGateway.live), Effect.provide(SecretVault.memory({ LIVE_TODO_SECRET_SLACK_ACME_TOKEN: "xoxc-test" }))));
});

describe("回数の上限は、Source が言った時刻を持ったまま取り込みに返す（その時刻まで待つため。sync.spec）", () => {
  it("GitHub のレート制限の解ける時刻を、やり直す時刻にする", () => {
    const error = toSourceFetchError(new GitHubRateLimitedError({ resetAt: "2026-11-28T00:15:00.000Z" }));
    assert.deepStrictEqual([error.reason, error.retryAt], ["回数の上限", "2026-11-28T00:15:00.000Z"]);
  });

  it("Slack の Retry-After から決めた時刻を、やり直す時刻にする", () => {
    const error = toSlackFetchError(new SlackRateLimitedError({ resetAt: "2026-11-28T00:05:00.000Z" }));
    assert.deepStrictEqual([error.reason, error.retryAt], ["回数の上限", "2026-11-28T00:05:00.000Z"]);
  });
});

describe("Slack の失敗を、取り込みの失敗の理由に振り分ける", () => {
  it("セッションが通らないという理由（account_inactive を含む）は、トークンが通らないにする", () => {
    const reasons = ["invalid_auth", "not_authed", "token_revoked", "account_inactive"].map((error) => toSlackFetchError(new SlackRequestError({ message: "x", error })).reason);
    assert.deepStrictEqual(reasons, ["トークンが通らない", "トークンが通らない", "トークンが通らない", "トークンが通らない"]);
  });

  it("接続できなければネットワーク、応答の形が違えば想定外の応答にする", () => {
    assert.deepStrictEqual(
      [toSlackFetchError(new SlackRequestError({ message: "x", kind: "接続" })).reason, toSlackFetchError(new SlackRequestError({ message: "x", kind: "応答の形" })).reason],
      ["ネットワーク", "想定外の応答"],
    );
  });

  it("保存したカーソルが読めなければ、カーソルが使えないにする（取り込みがカーソルを捨て、突き合わせからやり直す）", () => {
    assert.strictEqual(toSlackFetchError(new SlackCursorUnreadableError()).reason, "カーソルが使えない");
  });

  it("Source のエラーには、Slack が返した理由のコードを添える（直し方がコードで違うので、画面で追えるように）", () => {
    const error = toSlackFetchError(new SlackRequestError({ message: "x", error: "missing_argument" }));
    assert.deepStrictEqual([error.reason, error.code], ["Source のエラー", "missing_argument"]);
  });

  it("どのメソッドが断ったかが分かれば、コードの前に添える（取り込みが複数のメソッドを呼ぶので、どこで断られたかを追えるように）", () => {
    const error = toSlackFetchError(new SlackRequestError({ message: "x", error: "enterprise_is_restricted", method: "auth.teams.list" }));
    assert.strictEqual(error.code, "auth.teams.list:enterprise_is_restricted");
  });

  it("想定外の応答には、どのメソッドの、どの項目が想定と違ったかを添える", () => {
    const error = toSlackFetchError(new SlackRequestError({ message: "x", kind: "応答の形", method: "search.messages", path: "messages.matches.user" }));
    assert.deepStrictEqual([error.reason, error.code], ["想定外の応答", "search.messages:messages.matches.user"]);
  });

  it("コードらしくない文字列は添えない（Slack の応答の中身をそのまま画面や記録に出さない）", () => {
    const codes = ["missing argument: token=xoxc-1", "a".repeat(65), ""].map((error) => toSlackFetchError(new SlackRequestError({ message: "x", error })).code);
    assert.deepStrictEqual(codes, [undefined, undefined, undefined]);
  });

  it("Slack が返したそのほかの理由は Source のエラー、レート制限は回数の上限にする", () => {
    assert.deepStrictEqual(
      [toSlackFetchError(new SlackRequestError({ message: "x", error: "internal_error" })).reason, toSlackFetchError(new SlackRateLimitedError({ resetAt: "2026-11-28T00:00:00.000Z" })).reason],
      ["Source のエラー", "回数の上限"],
    );
  });
});
