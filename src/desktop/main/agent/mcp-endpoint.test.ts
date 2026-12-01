import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { GitHubReader, GitHubReadError, handleMcp } from "./mcp-endpoint.js";

const readerTest = (overrides: Partial<GitHubReader["Service"]> = {}) => {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const layer = Layer.succeed(
    GitHubReader,
    GitHubReader.of({
      get: (...args) => (calls.push({ op: "get", args }), overrides.get?.(...args) ?? Effect.succeed('{"number":42}')),
      checkout: (...args) => (calls.push({ op: "checkout", args }), overrides.checkout?.(...args) ?? Effect.succeed({ path: "/w/t1/repos/acme/app", ref: "main", sha: "abc1234" })),
    }),
  );
  return { calls, layer };
};

const call = (name: string, args: unknown) => ({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });

describe("Claude Code に渡す MCP の受け口（ADR-0027）", () => {
  it.effect("つないだときに、道具を持つことを伝える", () =>
    Effect.gen(function* () {
      const { layer } = readerTest();
      const reply = yield* handleMcp("t1", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "1" } } }).pipe(Effect.provide(layer));
      assert.deepStrictEqual(reply, { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "live-todo", version: "1" } } });
    }),
  );

  it.effect("知らせ（id のない通知）には答えない", () =>
    Effect.gen(function* () {
      const { layer } = readerTest();
      assert.isNull(yield* handleMcp("t1", { jsonrpc: "2.0", method: "notifications/initialized" }).pipe(Effect.provide(layer)));
    }),
  );

  it.effect("道具は GitHub を読むことと、リポジトリを作業場所に取り出すことだけ（書き込む道具はない）", () =>
    Effect.gen(function* () {
      const { layer } = readerTest();
      const reply = (yield* handleMcp("t1", { jsonrpc: "2.0", id: 2, method: "tools/list" }).pipe(Effect.provide(layer))) as { result: { tools: Array<{ name: string }> } };
      assert.deepStrictEqual(reply.result.tools.map((tool) => tool.name), ["github_api_get", "checkout_repository"]);
    }),
  );

  it.effect("GitHub の API を、その Task のために GET で読む（受け方を指定しなければ JSON）", () =>
    Effect.gen(function* () {
      const { calls, layer } = readerTest();
      const reply = yield* handleMcp("t1", call("github_api_get", { path: "/repos/acme/app/pulls/42" })).pipe(Effect.provide(layer));
      assert.deepStrictEqual(calls, [{ op: "get", args: ["t1", "/repos/acme/app/pulls/42", "json"] }]);
      assert.deepStrictEqual(reply, { jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: '{"number":42}' }], isError: false } });
    }),
  );

  it.effect("api.github.com の外を指すパス・上の階層に戻るパスは読まない（トークンを別の宛先に送らせない）", () =>
    Effect.gen(function* () {
      const { calls, layer } = readerTest();
      for (const path of ["https://evil.example/x", "//evil.example/x", "repos/acme/app", "/repos/../user"]) {
        const reply = (yield* handleMcp("t1", call("github_api_get", { path })).pipe(Effect.provide(layer))) as { result: { isError: boolean } };
        assert.isTrue(reply.result.isError, path);
      }
      assert.deepStrictEqual(calls, []);
    }),
  );

  it.effect("リポジトリを、ブランチか PR を指定して作業場所に取り出し、取り出した場所を返す", () =>
    Effect.gen(function* () {
      const { calls, layer } = readerTest();
      const reply = (yield* handleMcp("t1", call("checkout_repository", { repository: "acme/app", pull_request: 42 })).pipe(Effect.provide(layer))) as { result: { content: Array<{ text: string }>; isError: boolean } };
      assert.deepStrictEqual(calls, [{ op: "checkout", args: ["t1", { repository: "acme/app", ref: null, pullRequest: 42 }] }]);
      assert.isFalse(reply.result.isError);
      assert.include(reply.result.content[0]!.text, "/w/t1/repos/acme/app");
    }),
  );

  it.effect("owner/repo の形でない名前・オプションに見えるブランチ名では取り出さない", () =>
    Effect.gen(function* () {
      const { calls, layer } = readerTest();
      for (const args of [{ repository: "acme" }, { repository: "acme/app;rm" }, { repository: "acme/app", ref: "--upload-pack=x" }, { repository: "acme/app", ref: "a..b" }]) {
        const reply = (yield* handleMcp("t1", call("checkout_repository", args)).pipe(Effect.provide(layer))) as { result: { isError: boolean } };
        assert.isTrue(reply.result.isError, JSON.stringify(args));
      }
      assert.deepStrictEqual(calls, []);
    }),
  );

  it.effect("読めなかったら、理由を道具のエラーとして返す（会話は続けられる）", () =>
    Effect.gen(function* () {
      const { layer } = readerTest({ get: () => Effect.fail(new GitHubReadError({ message: "GitHub が 404 を返しました" })) });
      const reply = yield* handleMcp("t1", call("github_api_get", { path: "/repos/acme/none" })).pipe(Effect.provide(layer));
      assert.deepStrictEqual(reply, { jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "GitHub が 404 を返しました" }], isError: true } });
    }),
  );

  it.effect("知らない道具・知らない呼び出しは断る", () =>
    Effect.gen(function* () {
      const { layer } = readerTest();
      const unknownTool = (yield* handleMcp("t1", call("github_api_post", { path: "/x" })).pipe(Effect.provide(layer))) as { result: { isError: boolean } };
      assert.isTrue(unknownTool.result.isError);
      const unknownMethod = yield* handleMcp("t1", { jsonrpc: "2.0", id: 9, method: "resources/list" }).pipe(Effect.provide(layer));
      assert.deepStrictEqual(unknownMethod, { jsonrpc: "2.0", id: 9, error: { code: -32601, message: "Method not found" } });
    }),
  );

  it.effect("形の合わない呼び出しは、JSON-RPC のエラーで返す", () =>
    Effect.gen(function* () {
      const { layer } = readerTest();
      assert.deepStrictEqual(yield* handleMcp("t1", "not json-rpc").pipe(Effect.provide(layer)), { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
    }),
  );
});
