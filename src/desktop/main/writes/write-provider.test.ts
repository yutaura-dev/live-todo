import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { GitHubRateLimitedError, GitHubRequestError } from "../../../sources/github/github-adapter.js";
import { mergeOutcomeOf, paramsOf, type WriteOutcome } from "./write-provider.js";

const kindOf = (outcome: WriteOutcome) => (outcome.ok ? null : outcome.kind);

describe("merge で起きたエラーの読み方", () => {
  it("GitHub が 4xx で断ったなら、書き込み先のエラーにする", () => {
    assert.deepStrictEqual([404, 405, 409, 422].map((status) => kindOf(mergeOutcomeOf(new GitHubRequestError({ message: "", status })))), ["書き込み先のエラー", "書き込み先のエラー", "書き込み先のエラー", "書き込み先のエラー"]);
  });

  it("401・403 で断ったなら、権限が足りないにする", () => {
    assert.deepStrictEqual([401, 403].map((status) => kindOf(mergeOutcomeOf(new GitHubRequestError({ message: "", status })))), ["権限が足りない", "権限が足りない"]);
  });

  it("レート制限で断られたなら、書き込み先のエラーにする（GitHub は merge していない）", () => {
    assert.strictEqual(kindOf(mergeOutcomeOf(new GitHubRateLimitedError({ resetAt: "2026-11-28T01:00:00Z" }))), "書き込み先のエラー");
  });

  it("応答を受け取れなかった・応答が読めなかったなら、書けたか分からないにする（merge できているかもしれない）", () => {
    const kinds = [new GitHubRequestError({ message: "接続できない" }), new GitHubRequestError({ message: "応答の形が想定と違う" }), new GitHubRequestError({ message: "502", status: 502 })].map((error) => kindOf(mergeOutcomeOf(error)));
    assert.deepStrictEqual(kinds, ["書けたか分からない", "書けたか分からない", "書けたか分からない"]);
  });
});

describe("操作ごとの中身の読み方", () => {
  it("merge の方法が squash・merge・rebase のどれかなら読める", () => {
    assert.deepStrictEqual(paramsOf("github.merge", { method: "rebase" }), Option.some({ method: "rebase" }));
  });

  it("merge の方法が想定外・ない・中身が読めないなら、読めない", () => {
    assert.deepStrictEqual([{ method: "fast-forward" }, {}, null].map((params) => Option.isNone(paramsOf("github.merge", params))), [true, true, true]);
  });

  it("知らない操作の中身は読めない", () => {
    assert.isTrue(Option.isNone(paramsOf("rm.rf", {})));
  });
});
