import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isSafeTaskId } from "./fix-workspace.js";

/**
 * Claude Code に渡す MCP サーバーの HTTP の受け口（ADR-0027）。127.0.0.1 だけで受け、鍵（起動ごとに作る）を持つ POST だけを受け口（handle）に渡す。
 * effect の McpServer・HttpServer を使わない理由: 使う機能が tools だけで、JSON-RPC を 1 通ずつ返せば足りる。セッション・購読・SSE の配線を持ち込むと、
 * Electron の main に HTTP の層を丸ごと足すことになるため
 */
export const startMcpServer = (options: { key: string; handle: (taskId: string, body: unknown) => Promise<unknown | null> }) =>
  new Promise<{ urlOf: (taskId: string) => string; close: () => Promise<void> }>((resolve, reject) => {
    const expected = Buffer.from(`Bearer ${options.key}`);
    const authorized = (header: string | undefined) => {
      const given = Buffer.from(header ?? "");
      return given.length === expected.length && timingSafeEqual(given, expected);
    };
    const server = createServer((request, response) => {
      const taskId = /^\/mcp\/([^/?]+)$/.exec(request.url ?? "")?.[1];
      if (taskId === undefined || !isSafeTaskId(taskId)) return void response.writeHead(404).end();
      if (!authorized(request.headers.authorization)) return void response.writeHead(401).end();
      if (request.method !== "POST") return void response.writeHead(405, { allow: "POST" }).end();
      let raw = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => (raw += chunk));
      request.on("end", () => {
        const send = (body: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        }
        options.handle(taskId, body).then(
          (reply) => (reply === null ? response.writeHead(202).end() : send(reply)),
          () => send({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } }),
        );
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        urlOf: (taskId) => `http://127.0.0.1:${port}/mcp/${taskId}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
