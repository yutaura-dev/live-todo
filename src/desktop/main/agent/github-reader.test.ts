import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { capture } from "../../../domain/source-item/source-item.js";
import { create } from "../../../domain/task/task.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { accounts } from "../sources/account-service.js";
import { type Checkout, FixWorkspace } from "./fix-workspace.js";
import { checkoutsOf, GitHubReaderLive } from "./github-reader.js";
import { GitHubReader } from "./mcp-endpoint.js";

const githubAccount = (key: string, login: string) =>
  accounts.save({
    id: `github-${key}`,
    status: "つないでいる",
    origin: `github://${login}@github.com`,
    label: `GitHub（${login}）`,
    scope: { kind: "github", secret: `LIVE_TODO_SECRET_GITHUB_${key.toUpperCase()}_TOKEN`, login, teams: [] },
    problem: null,
  } as never);

function setup(response: { status?: number; body?: string } = {}) {
  const sent: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      sent.push({ url: url.toString(), method: request.method, headers: { ...request.headers } });
      return HttpClientResponse.fromWeb(request, new Response(response.body ?? '{"number":42}', { status: response.status ?? 200 }));
    }),
  );
  const checkedOut: Array<{ taskId: string; target: unknown }> = [];
  const workspace = Layer.succeed(
    FixWorkspace,
    FixWorkspace.of({
      pathOf: (taskId) => `/w/${taskId}`,
      checkout: (taskId, target) =>
        Effect.sync(() => {
          checkedOut.push({ taskId, target });
          return { taskId, repository: target.repository, cwd: `/w/${taskId}/repos/${target.repository}`, ref: target.ref ?? "main", sha: `sha${checkedOut.length}`, pullRequest: target.pullRequest } satisfies Checkout;
        }),
      commit: () => Effect.die("使わない"),
      push: () => Effect.die("使わない"),
      openPullRequest: () => Effect.die("使わない"),
    }),
  );
  const stores = Layer.mergeAll(TaskStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const deps = Layer.mergeAll(workspace, SecretVault.memory({ LIVE_TODO_SECRET_GITHUB_WORK_TOKEN: "work-token", LIVE_TODO_SECRET_GITHUB_PERSONAL_TOKEN: "personal-token" }), Layer.succeed(HttpClient.HttpClient, http)).pipe(Layer.provideMerge(stores));
  return { sent, checkedOut, layer: GitHubReaderLive.pipe(Layer.provideMerge(deps)) };
}

const seed = Effect.gen(function* () {
  yield* githubAccount("personal", "me-private");
  yield* githubAccount("work", "me");
  const fact = yield* capture(
    { id: "s1", uri: "github://me@github.com/acme/app/pull/42", url: "https://github.com/acme/app/pull/42", stream: "通知", snapshot: { title: "Fix login", author: "me", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } },
    { kind: "sync" },
  );
  yield* (yield* SourceItemStore).save(fact, { accountId: "github-work", externalId: "pr42" });
  yield* (yield* TaskStore).save(yield* create({ id: "t1", title: "CI を直す", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s1"] }));
});

describe("Claude Code の代わりに GitHub を読む（ADR-0027）", () => {
  it.effect("api.github.com に GET で問い合わせ、Task の事実の GitHub アカウントのトークンを使う（トークンは main から出さない）", () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      yield* seed;
      const body = yield* (yield* GitHubReader).get("t1", "/repos/acme/app/pulls/42", "diff");
      assert.strictEqual(body, '{"number":42}');
      assert.deepStrictEqual(sent.map((s) => [s.method, s.url, s.headers["authorization"], s.headers["accept"]]), [["GET", "https://api.github.com/repos/acme/app/pulls/42", "Bearer work-token", "application/vnd.github.diff"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("GitHub が断ったら、状態の番号を添えて読めなかったとする", () => {
    const { layer } = setup({ status: 404, body: '{"message":"Not Found"}' });
    return Effect.gen(function* () {
      yield* seed;
      const error = yield* Effect.flip((yield* GitHubReader).get("t1", "/repos/acme/none", "json"));
      assert.include(error.message, "404");
    }).pipe(Effect.provide(layer));
  });

  it.effect("長すぎる応答は切り詰め、切り詰めたことを書き添える（会話に収まるように）", () => {
    const { layer } = setup({ body: "x".repeat(300_000) });
    return Effect.gen(function* () {
      yield* seed;
      const body = yield* (yield* GitHubReader).get("t1", "/repos/acme/app/actions/jobs/1/logs", "raw");
      assert.isBelow(body.length, 120_000);
      assert.include(body, "切り詰めました");
    }).pipe(Effect.provide(layer));
  });

  it.effect("知らない Task のためには読まない", () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      yield* seed;
      yield* Effect.flip((yield* GitHubReader).get("t9", "/user", "json"));
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("取り出したリポジトリを Task ごとに記録し、同じものを頼まれたら取り出し直さない（直している途中の変更を消さないように）", () => {
    const { checkedOut, layer } = setup();
    return Effect.gen(function* () {
      yield* seed;
      const reader = yield* GitHubReader;
      const first = yield* reader.checkout("t1", { repository: "acme/app", ref: null, pullRequest: null });
      const again = yield* reader.checkout("t1", { repository: "acme/app", ref: null, pullRequest: null });
      assert.deepStrictEqual([first, again], [{ path: "/w/t1/repos/acme/app", ref: "main", sha: "sha1" }, { path: "/w/t1/repos/acme/app", ref: "main", sha: "sha1" }]);
      assert.strictEqual(checkedOut.length, 1);
      assert.deepStrictEqual((yield* checkoutsOf("t1")).map((c) => [c.repository, c.ref, c.sha]), [["acme/app", "main", "sha1"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("別のブランチ・PR を頼まれたら、取り出し直して記録を置き換える", () => {
    const { checkedOut, layer } = setup();
    return Effect.gen(function* () {
      yield* seed;
      const reader = yield* GitHubReader;
      yield* reader.checkout("t1", { repository: "acme/app", ref: null, pullRequest: null });
      yield* reader.checkout("t1", { repository: "acme/app", ref: null, pullRequest: 42 });
      assert.strictEqual(checkedOut.length, 2);
      assert.deepStrictEqual((yield* checkoutsOf("t1")).map((c) => [c.repository, c.pullRequest, c.sha]), [["acme/app", 42, "sha2"]]);
    }).pipe(Effect.provide(layer));
  });
});
