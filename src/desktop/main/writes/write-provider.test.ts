import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import type { AgentRun } from "../../../domain/agent/agent-run.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { agentRuns } from "../agent/agent-runs.js";
import { FixWorkspace } from "../agent/fix-workspace.js";
import { accounts } from "../sources/account-service.js";
import { GitHubRateLimitedError, GitHubRequestError } from "../../../sources/github/github-adapter.js";
import { mergeOutcomeOf, paramsOf, WriteProvider, type WriteOutcome } from "./write-provider.js";
import { GitHubClient } from "../../../sources/github/github-adapter.js";
import { gitHubClientStub } from "../../../sources/github/test-client.js";
import { SecretVault } from "../secrets/secret-vault.js";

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

const PR = "github://me@github.com/acme/app/pull/42";
const FIX = { cwd: "/w/task-t1/fix-r1", repository: "acme/app", headRef: "fix-login", headSha: "head1", commitSha: "c1", diff: "diff --git a/src/a.ts b/src/a.ts", files: ["src/a.ts"] };
const doneRun = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: "r1",
  taskId: "t1",
  status: "終わった",
  kind: "PR を直す",
  tools: "直す",
  request: "型エラーを直す",
  actionItemId: null,
  sessionId: "s",
  trigger: "ユーザーが頼んだ",
  subjectFingerprint: "head1",
  notified: false,
  result: "直した",
  stopReason: null,
  progress: [],
  createdAt: "2026-11-28T00:00:00.000Z",
  finishedAt: "2026-11-28T00:01:00.000Z",
  subjectUri: PR,
  fix: FIX,
  ...overrides,
});

const pushWith = (run: AgentRun, version: string | null) => {
  const pushed: Array<{ commitSha: string; token: string }> = [];
  const workspace = Layer.succeed(
    FixWorkspace,
    FixWorkspace.of({
      prepare: () => Effect.die("呼ばない"),
      commit: () => Effect.die("呼ばない"),
      push: (fix, token) => Effect.sync(() => void pushed.push({ commitSha: fix.commitSha, token })),
    }),
  );
  const docs = DocumentStore.layer.pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const layer = WriteProvider.live().pipe(Layer.provide(SecretVault.memory({ LIVE_TODO_SECRET_GITHUB_WORK_TOKEN: "tok" })), Layer.provideMerge(Layer.mergeAll(docs, workspace)));
  return Effect.gen(function* () {
    yield* accounts.save({ id: "github-work", status: "つないでいる", origin: "github://me@github.com", label: "会社", scope: { kind: "github", secret: "LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", login: "me", teams: [] }, problem: null });
    yield* agentRuns.save(run);
    const outcome = yield* (yield* WriteProvider).execute(PR, "github.push", { runId: run.id }, version);
    return { outcome, pushed };
  }).pipe(Effect.provide(layer));
};

describe("直した内容の push を書き込む前の確かめ（承認したあとでも、条件が外れていれば push しない）", () => {
  it.effect("終わった作業・頼んだ PR を直したもの・直した結果がある・承認した版が直し始めたときの head と同じなら、承認した commit を 1 回だけ push する", () =>
    Effect.gen(function* () {
      const { outcome, pushed } = yield* pushWith(doneRun(), "head1");
      assert.deepStrictEqual([outcome, pushed], [{ ok: true }, [{ commitSha: "c1", token: "tok" }]]);
    }));

  it.effect("終わっていない作業の結果は push しない", () =>
    Effect.gen(function* () {
      const { outcome, pushed } = yield* pushWith(doneRun({ status: "やっている" }), "head1");
      assert.deepStrictEqual([outcome.ok, pushed], [false, []]);
    }));

  it.effect("ほかの PR を直した作業の結果は push しない", () =>
    Effect.gen(function* () {
      const { outcome, pushed } = yield* pushWith(doneRun({ subjectUri: "github://me@github.com/acme/other/pull/1" }), "head1");
      assert.deepStrictEqual([outcome.ok, pushed], [false, []]);
    }));

  it.effect("直した結果のない作業は push しない", () =>
    Effect.gen(function* () {
      const { outcome, pushed } = yield* pushWith(doneRun({ fix: undefined }), "head1");
      assert.deepStrictEqual([outcome.ok, pushed], [false, []]);
    }));

  it.effect("承認した版が、直し始めたときの head と違えば push しない（ほかの人の commit を上書きしない）", () =>
    Effect.gen(function* () {
      const { outcome, pushed } = yield* pushWith(doneRun(), "head2");
      assert.deepStrictEqual([outcome.ok, pushed], [false, []]);
    }));
});


const mergeWith = (status: number) => {
  const docs = DocumentStore.layer.pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const workspace = Layer.succeed(FixWorkspace, FixWorkspace.of({ prepare: () => Effect.die("呼ばない"), commit: () => Effect.die("呼ばない"), push: () => Effect.die("呼ばない") }));
  const client = () => Layer.succeed(GitHubClient, gitHubClientStub({ mergePullRequest: () => Effect.fail(new GitHubRequestError({ message: "断られた", status })) }));
  const layer = WriteProvider.live({ client }).pipe(Layer.provide(SecretVault.memory({ LIVE_TODO_SECRET_GITHUB_WORK_TOKEN: "tok" })), Layer.provideMerge(Layer.mergeAll(docs, workspace)));
  return Effect.gen(function* () {
    yield* accounts.save({ id: "github-work", status: "つないでいる", origin: "github://me@github.com", label: "会社", scope: { kind: "github", secret: "LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", login: "me", teams: [] }, problem: null });
    const outcome = yield* (yield* WriteProvider).execute(PR, "github.merge", { method: "squash" }, "head1");
    const account = Option.getOrThrow(yield* accounts.find("github-work"));
    return { kind: kindOf(outcome), account: { status: account.status, problem: account.problem } };
  }).pipe(Effect.provide(layer));
};

describe("merge でトークンが通らないと分かったら、アカウントをつなぎ直しが要るにする（account.spec の reject。気づいたのはアプリ）", () => {
  it.effect("GitHub が 401 で断ったら、merge は書き込めなかったにし、アカウントをトークンが切れたでつなぎ直しが要るにする", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* mergeWith(401), { kind: "権限が足りない", account: { status: "つなぎ直しが要る", problem: "トークンが切れた" } });
    }));

  it.effect("403 はトークンは通っていて権限が足りないだけなので、アカウントはつないでいるのまま", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* mergeWith(403), { kind: "権限が足りない", account: { status: "つないでいる", problem: null } });
    }));
});
