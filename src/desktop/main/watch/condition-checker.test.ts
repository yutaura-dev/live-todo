import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { GitHubClient, GitHubRequestError } from "../../../sources/github/github-adapter.js";
import { gitHubClientStub } from "../../../sources/github/test-client.js";
import { mergedVerdictOf } from "./condition-checker.js";

const API = "https://api.github.com/repos/acme/app/pulls/42";
const withClient = (overrides: Partial<GitHubClient["Service"]>) => Effect.provideService(GitHubClient, gitHubClientStub(overrides));

describe("merge されたかを確かめる", () => {
  it.effect("merge されていたら成り立った、閉じていたら達成できない、消えていたら達成できないにする", () =>
    Effect.gen(function* () {
      const pull = (over: Record<string, unknown>) => withClient({ getPullRequest: () => Effect.succeed(Option.some({ state: "open", merged: false, head: { sha: "h1" }, ...over })) });
      const merged = yield* mergedVerdictOf(API).pipe(pull({ state: "closed", merged: true }));
      const closed = yield* mergedVerdictOf(API).pipe(pull({ state: "closed" }));
      const gone = yield* mergedVerdictOf(API).pipe(withClient({ getPullRequest: () => Effect.succeed(Option.none()) }));
      assert.deepStrictEqual([merged.verdict, closed.verdict, gone.verdict], ["成り立った", "達成できない", "達成できない"]);
    }));

  it.effect("トークンが通らなければ、分からないにして、トークンが通らないことを返す（アプリがアカウントをつなぎ直しが要るにするため）", () =>
    Effect.gen(function* () {
      const result = yield* mergedVerdictOf(API).pipe(withClient({ getPullRequest: () => Effect.fail(new GitHubRequestError({ message: "Bad credentials", status: 401 })) }));
      assert.deepStrictEqual(result, { verdict: "分からない", fingerprint: null, tokenRejected: true });
    }));

  it.effect("ほかの失敗は、分からないにするだけ", () =>
    Effect.gen(function* () {
      const result = yield* mergedVerdictOf(API).pipe(withClient({ getPullRequest: () => Effect.fail(new GitHubRequestError({ message: "boom", status: 500 })) }));
      assert.deepStrictEqual(result, { verdict: "分からない", fingerprint: null });
    }));
});
