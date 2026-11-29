import { assert, describe, it } from "@effect/vitest";
import { SlackRateLimitedError, SlackRequestError } from "../../../sources/slack/slack-client.js";
import { GitHubRateLimitedError } from "../../../sources/github/github-adapter.js";
import { slackLayer, toSlackFetchError, toSourceFetchError } from "./gateway.js";

const env = { LIVE_TODO_SECRET_SLACK_ACME_TOKEN: "xoxc-test", LIVE_TODO_SECRET_SLACK_ACME_COOKIE: "xoxd-test" };
const scope = (userAgent: string) =>
  ({ kind: "slack", workspace: "acme.slack.com", userAgent, secret: "LIVE_TODO_SECRET_SLACK_ACME_TOKEN", cookieSecret: "LIVE_TODO_SECRET_SLACK_ACME_COOKIE" }) as const;

describe("Slack のセッションを送る前に確かめる（ADR-0010）", () => {
  it("User-Agent が空なら、セッションを送る口を作らない（違う User-Agent は全端末のログアウトを招くので fail closed）", () => {
    assert.deepStrictEqual([slackLayer(env, scope("")), slackLayer(env, scope("   "))], [null, null]);
  });

  it("User-Agent とセッションがそろっていれば、送る口を作る", () => {
    assert.isNotNull(slackLayer(env, scope("Mozilla/5.0")));
  });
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

  it("Slack が返したそのほかの理由は Source のエラー、レート制限は回数の上限にする", () => {
    assert.deepStrictEqual(
      [toSlackFetchError(new SlackRequestError({ message: "x", error: "internal_error" })).reason, toSlackFetchError(new SlackRateLimitedError({ resetAt: "2026-11-28T00:00:00.000Z" })).reason],
      ["Source のエラー", "回数の上限"],
    );
  });
});
