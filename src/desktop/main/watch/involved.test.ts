import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { GitHubClient, GitHubRequestError } from "../../../sources/github/github-adapter.js";
import { gitHubClientStub } from "../../../sources/github/test-client.js";
import { inspectPullRequest, listInvolved } from "./involved.js";

const ORIGIN = "github://me@github.com";
const URI = `${ORIGIN}/acme/app/pull/42`;
const pull = (over: Record<string, unknown> = {}) => ({
  number: 42,
  title: "axios を上げる",
  html_url: "https://github.com/acme/app/pull/42",
  state: "open",
  merged: false,
  mergeable: true,
  user: { login: "me" },
  head: { sha: "h1" },
  base: { repo: { full_name: "acme/app" } },
  ...over,
});
const withClient = (overrides: Partial<GitHubClient["Service"]>) => Effect.provideService(GitHubClient, gitHubClientStub(overrides));
const rowsOf = (inspection: Effect.Success<ReturnType<typeof inspectPullRequest>>): Record<string, string> =>
  inspection.kind === "確かめた" ? Object.fromEntries(inspection.observed.snapshot.fact.trusted.map((l) => [l.key, l.value])) : { kind: inspection.kind };

describe("自分が関わっている PR の一覧", () => {
  it.effect("自分が作った PR とレビュー依頼が来ている PR を、重ねずに uri と更新時刻で返す", () =>
    Effect.gen(function* () {
      const item = (path: string, updated: string) => ({ html_url: `https://github.com${path}`, updated_at: updated });
      const result = yield* listInvolved(ORIGIN).pipe(
        withClient({
          searchMyOpenPullRequests: Effect.succeed({ items: [item("/acme/app/pull/42", "t1")] }),
          searchReviewRequestedPullRequests: Effect.succeed({ items: [item("/acme/app/pull/42", "t1"), item("/acme/web/pull/7", "t2")] }),
        }),
      );
      assert.deepStrictEqual(result, Option.some([{ uri: URI, revision: "t1" }, { uri: `${ORIGIN}/acme/web/pull/7`, revision: "t2" }]));
    }));

  it.effect("一覧が取れなかったら、分からないにする（一覧から外れたとは決めない）", () =>
    Effect.gen(function* () {
      const result = yield* listInvolved(ORIGIN).pipe(withClient({ searchReviewRequestedPullRequests: Effect.succeed({ unexpected: true }) }));
      assert.deepStrictEqual(result, Option.none());
    }));
});

describe("PR を確かめて、一覧からは分からない状態を事実の行にする", () => {
  it.effect("トークンが通らなければ、分からないにして、トークンが通らないことを返す（アプリがアカウントをつなぎ直しが要るにするため）", () =>
    Effect.gen(function* () {
      const result = yield* inspectPullRequest(URI).pipe(withClient({ getPullRequest: () => Effect.fail(new GitHubRequestError({ message: "Bad credentials", status: 401 })) }));
      assert.deepStrictEqual(result, { kind: "分からない", tokenRejected: true });
    }));

  it.effect("conflict・CI の結果・変更の依頼を、値がなくても「なし」と書く", () =>
    Effect.gen(function* () {
      const result = yield* inspectPullRequest(URI).pipe(withClient({ getPullRequest: () => Effect.succeed(Option.some(pull())) }));
      assert.deepStrictEqual(rowsOf(result), { 種類: "PullRequest", 状態: "開いている", リポジトリ: "acme/app", conflict: "なし", "CI の結果": "なし", 変更の依頼: "なし" });
    }));

  it.effect("conflict している・CI が落ちた・head への変更の依頼があることを書く", () =>
    Effect.gen(function* () {
      const result = yield* inspectPullRequest(URI).pipe(
        withClient({
          getPullRequest: () => Effect.succeed(Option.some(pull({ mergeable: false }))),
          listCheckRuns: () => Effect.succeed({ check_runs: [{ status: "completed", conclusion: "failure" }] }),
          listReviews: () => Effect.succeed([{ user: { login: "rev" }, state: "CHANGES_REQUESTED", commit_id: "h1", submitted_at: "2026-11-28T00:00:00Z" }]),
        }),
      );
      assert.deepStrictEqual(rowsOf(result), { 種類: "PullRequest", 状態: "開いている", リポジトリ: "acme/app", conflict: "あり", "CI の結果": "失敗した", 変更の依頼: "あり" });
    }));

  it.effect("CI が動いている間は「実行中」、全部通ったら「通った」と書く", () =>
    Effect.gen(function* () {
      const runs = (status: string, conclusion: string | null) => withClient({ getPullRequest: () => Effect.succeed(Option.some(pull())), listCheckRuns: () => Effect.succeed({ check_runs: [{ status, conclusion }] }) });
      assert.strictEqual(rowsOf(yield* inspectPullRequest(URI).pipe(runs("in_progress", null)))["CI の結果"], "実行中");
      assert.strictEqual(rowsOf(yield* inspectPullRequest(URI).pipe(runs("completed", "success")))["CI の結果"], "通った");
    }));

  it.effect("GitHub が conflict を計算している間は、fingerprint を分からないにする（前の行を引き継ぐため）", () =>
    Effect.gen(function* () {
      const result = yield* inspectPullRequest(URI).pipe(withClient({ getPullRequest: () => Effect.succeed(Option.some(pull({ mergeable: null }))) }));
      assert.strictEqual(result.kind === "確かめた" ? result.fingerprint : "?", null);
    }));

  it.effect("merge された PR は、conflict を計算しなくても「マージ済み」と確かめられる", () =>
    Effect.gen(function* () {
      const result = yield* inspectPullRequest(URI).pipe(withClient({ getPullRequest: () => Effect.succeed(Option.some(pull({ state: "closed", merged: true, mergeable: null }))) }));
      assert.deepStrictEqual([rowsOf(result).状態, rowsOf(result).conflict, result.kind === "確かめた" && result.fingerprint !== null], ["マージ済み", "なし", true]);
    }));

  it.effect("判定に効く値が変わったときだけ fingerprint が変わる", () =>
    Effect.gen(function* () {
      const fp = (over: Record<string, unknown>) =>
        inspectPullRequest(URI).pipe(withClient({ getPullRequest: () => Effect.succeed(Option.some(pull(over))) }), Effect.map((r) => (r.kind === "確かめた" ? r.fingerprint : null)));
      assert.strictEqual(yield* fp({ title: "別の題名" }), yield* fp({}));
      assert.notStrictEqual(yield* fp({ mergeable: false }), yield* fp({}));
    }));

  it.effect("PR が消えたら消えた、問い合わせに失敗したら分からないにする", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* inspectPullRequest(URI).pipe(withClient({}))).kind, "消えた");
      assert.strictEqual((yield* inspectPullRequest(URI).pipe(withClient({ getPullRequest: () => Effect.succeed(Option.some({ broken: true })) }))).kind, "分からない");
      assert.strictEqual((yield* inspectPullRequest("github://me@github.com/acme/app/issues/1").pipe(withClient({}))).kind, "分からない");
    }));
});
