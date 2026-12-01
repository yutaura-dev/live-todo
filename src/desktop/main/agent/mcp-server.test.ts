import { assert, describe, it } from "@effect/vitest";
import { startMcpServer } from "./mcp-server.js";

const post = (url: string, body: unknown, key = "k1") =>
  fetch(url, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("MCP の HTTP の受け口（127.0.0.1 だけで受け、鍵のない呼び出しは断る。ADR-0027）", () => {
  it("鍵を持つ POST を、URL の Task の ID と一緒に受け口に渡し、答えを JSON で返す", async () => {
    const seen: Array<{ taskId: string; body: unknown }> = [];
    const server = await startMcpServer({ key: "k1", handle: async (taskId, body) => (seen.push({ taskId, body }), { jsonrpc: "2.0", id: 1, result: {} }) });
    try {
      const response = await post(`${server.urlOf("t1")}`, { jsonrpc: "2.0", id: 1, method: "ping" });
      assert.deepStrictEqual([response.status, await response.json()], [200, { jsonrpc: "2.0", id: 1, result: {} }]);
      assert.deepStrictEqual(seen, [{ taskId: "t1", body: { jsonrpc: "2.0", id: 1, method: "ping" } }]);
      assert.match(server.urlOf("t1"), /^http:\/\/127\.0\.0\.1:\d+\/mcp\/t1$/);
    } finally {
      await server.close();
    }
  });

  it("通知（答えのないもの）には 202 を返す", async () => {
    const server = await startMcpServer({ key: "k1", handle: async () => null });
    try {
      assert.strictEqual((await post(server.urlOf("t1"), { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    } finally {
      await server.close();
    }
  });

  it("鍵が違う・ない呼び出し、POST 以外、Task の ID に使えない文字があるパスは、受け口に渡さずに断る", async () => {
    const seen: string[] = [];
    const server = await startMcpServer({ key: "k1", handle: async (taskId) => (seen.push(taskId), null) });
    try {
      const base = server.urlOf("t1").replace(/\/mcp\/t1$/, "");
      const statuses = [
        (await post(server.urlOf("t1"), {}, "wrong")).status,
        (await fetch(server.urlOf("t1"), { method: "POST", body: "{}" })).status,
        (await fetch(server.urlOf("t1"), { headers: { authorization: "Bearer k1" } })).status,
        (await post(`${base}/mcp/..%2Fetc`, {})).status,
        (await post(`${base}/other`, {})).status,
      ];
      assert.deepStrictEqual(statuses, [401, 401, 405, 404, 404]);
      assert.deepStrictEqual(seen, []);
    } finally {
      await server.close();
    }
  });

  it("JSON として読めない本文は、JSON-RPC のパースエラーで返す", async () => {
    const server = await startMcpServer({ key: "k1", handle: async () => null });
    try {
      const response = await fetch(server.urlOf("t1"), { method: "POST", headers: { authorization: "Bearer k1" }, body: "{not json" });
      assert.deepStrictEqual(await response.json(), { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    } finally {
      await server.close();
    }
  });
});
