import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { GitHubClient } from "../../../sources/github/github-adapter.js";
import { gitHubClientStub } from "../../../sources/github/test-client.js";
import { inspectPush, pushInspection } from "./push-fix.js";

const fix = { cwd: "/w/task-t1/fix", repository: "acme/app", headRef: "fix-login", headSha: "head1", commitSha: "c0ffee12", diff: "", files: ["src/a.ts", "pnpm-lock.yaml"] };
const pull = (head: string, open = true) => ({ title: "Fix login", number: 42, head, open });

describe("直した内容を push する前の確かめ", () => {
  it("直し始めたときの head のままの開いた PR なら、何を push するかを見せて書き込める", () => {
    assert.deepStrictEqual(pushInspection(fix, pull("head1")), {
      ready: "書き込める",
      version: "head1",
      summary: "「Fix login」（acme/app#42）の fix-login に、直した commit c0ffee1 を push する（src/a.ts, pnpm-lock.yaml）",
      reason: null,
      detail: "",
    });
  });

  it("直し始めたあとに PR のブランチが進んでいたら、書き込めない（上書きしない）", () => {
    assert.deepStrictEqual(pushInspection(fix, pull("head2")).reason, "直し始めたあとに PR のブランチが進みました。もう一度直してください");
  });

  it.effect("GitHub に PR の今の head を問い合わせて確かめる。問い合わせられなければ書き込めない", () =>
    Effect.gen(function* () {
      const live = { state: "open", title: "Fix login", number: 42, head: { sha: "head1" } };
      const ok = yield* inspectPush(fix, "https://api.github.com/repos/acme/app/pulls/42").pipe(Effect.provideService(GitHubClient, gitHubClientStub({ getPullRequest: () => Effect.succeed(Option.some(live)) })));
      const gone = yield* inspectPush(fix, "https://api.github.com/repos/acme/app/pulls/42").pipe(Effect.provideService(GitHubClient, gitHubClientStub({})));
      assert.deepStrictEqual([ok.ready, gone.ready], ["書き込める", "書き込めない"]);
    }));

  it("承認の画面で読めるよう、push する commit の差分を見せる", () => {
    const withDiff = { ...fix, diff: "diff --git a/src/a.ts b/src/a.ts\n+fixed" };
    assert.deepStrictEqual([pushInspection(withDiff, pull("head1")).detail, pushInspection(withDiff, pull("head2")).detail], [withDiff.diff, withDiff.diff]);
  });

  it("閉じた PR には push しない", () => {
    assert.strictEqual(pushInspection(fix, pull("head1", false)).ready, "書き込めない");
  });
});
