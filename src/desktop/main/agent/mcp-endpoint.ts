import { Context, Effect, Option, Schema } from "effect";
import { isSafeRef } from "../../../core/agent/conflict-resolution.js";

// Claude Code に渡す MCP サーバーの中身（ADR-0027）。GitHub を読むことと、リポジトリを作業場所に取り出すことだけをアプリが代わりに行う。
// Bash には認証情報を渡さないので、private のリポジトリや API は、ここを通してしか読めない。書き込む道具は持たない

export class GitHubReadError extends Schema.TaggedError<GitHubReadError>()("GitHubReadError", { message: Schema.String }) {}

export type Accept = "json" | "diff" | "raw";
export type CheckoutTarget = { readonly repository: string; readonly ref: string | null; readonly pullRequest: number | null };
export type CheckedOut = { readonly path: string; readonly ref: string; readonly sha: string };

/** Task のために GitHub を読む口（トークンは main から出さない） */
export class GitHubReader extends Context.Service<
  GitHubReader,
  {
    /** GitHub の REST API を GET で読む。path は api.github.com からのパス */
    get(taskId: string, path: string, accept: Accept): Effect.Effect<string, GitHubReadError>;
    /** リポジトリを Task の作業場所に取り出す（ref も PR も指定しなければデフォルトブランチ） */
    checkout(taskId: string, target: CheckoutTarget): Effect.Effect<CheckedOut, GitHubReadError>;
  }
>()("live-todo/desktop/GitHubReader") {}

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// api.github.com の中のパスだけ（スキームやホストを書かせて、トークンを別の宛先に送らせない）
const isApiPath = (path: string) => path.startsWith("/") && !path.startsWith("//") && !path.includes("://") && !path.split(/[/?#]/).includes("..");

const GetArgs = Schema.Struct({ path: Schema.String, accept: Schema.optional(Schema.Literals(["json", "diff", "raw"])) });
const CheckoutArgs = Schema.Struct({ repository: Schema.String, ref: Schema.optional(Schema.String), pull_request: Schema.optional(Schema.Int) });

export const MCP_TOOLS = [
  {
    name: "github_api_get",
    description:
      "GitHub の REST API を GET で読む（書き込みはできない）。path は api.github.com からのパス（例: /repos/owner/repo/pulls/42、/repos/owner/repo/contents/README.md?ref=main、/search/code?q=...）。accept は json（既定）・diff（PR の差分）・raw（ファイルの中身）",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, accept: { type: "string", enum: ["json", "diff", "raw"] } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "checkout_repository",
    description:
      "GitHub のリポジトリを、この Task の作業場所（repos/owner/repo）に取り出す。ref でブランチ・タグを、pull_request で PR のブランチを指定できる（どちらもなければデフォルトブランチ）。取り出したファイルは読む・直す・テストを動かすのに使える。直した内容は、作業が終わるとアプリが commit し、ユーザーの承認を経て push・PR にする",
    inputSchema: {
      type: "object",
      properties: { repository: { type: "string", description: "owner/repo" }, ref: { type: "string" }, pull_request: { type: "integer" } },
      required: ["repository"],
      additionalProperties: false,
    },
  },
] as const;

const JsonRpcMessage = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
});
const InitializeParams = Schema.Struct({ protocolVersion: Schema.String });
const CallParams = Schema.Struct({ name: Schema.String, arguments: Schema.optional(Schema.Unknown) });

type Id = string | number | null;
export type McpReply = { jsonrpc: "2.0"; id: Id; result: unknown } | { jsonrpc: "2.0"; id: Id; error: { code: number; message: string } };

const result = (id: Id, value: unknown): McpReply => ({ jsonrpc: "2.0", id, result: value });
const failure = (id: Id, code: number, message: string): McpReply => ({ jsonrpc: "2.0", id, error: { code, message } });
const toolText = (text: string, isError: boolean) => ({ content: [{ type: "text", text }], isError });

const callTool = (taskId: string, name: string, args: unknown) =>
  Effect.gen(function* () {
    const reader = yield* GitHubReader;
    if (name === "github_api_get") {
      const decoded = Schema.decodeUnknownOption(GetArgs)(args ?? {});
      if (Option.isNone(decoded)) return toolText("path（文字列）が要ります", true);
      if (!isApiPath(decoded.value.path)) return toolText("path は api.github.com の中のパス（/ で始まる）にしてください", true);
      return toolText(yield* reader.get(taskId, decoded.value.path, decoded.value.accept ?? "json"), false);
    }
    if (name === "checkout_repository") {
      const decoded = Schema.decodeUnknownOption(CheckoutArgs)(args ?? {});
      if (Option.isNone(decoded) || !REPOSITORY.test(decoded.value.repository) || decoded.value.repository.includes("..")) return toolText("repository は owner/repo の形にしてください", true);
      const ref = decoded.value.ref ?? null;
      if (ref !== null && !isSafeRef(ref)) return toolText("ref に使えない文字があります", true);
      const out = yield* reader.checkout(taskId, { repository: decoded.value.repository, ref, pullRequest: decoded.value.pull_request ?? null });
      return toolText(`${out.path} に取り出しました（${out.ref} の ${out.sha}）`, false);
    }
    return toolText(`${name} という道具はありません`, true);
  }).pipe(Effect.catchTag("GitHubReadError", (error) => Effect.succeed(toolText(error.message, true))));

/** JSON-RPC の 1 通を受けて答える（通知には null） */
export const handleMcp = (taskId: string, raw: unknown): Effect.Effect<McpReply | null, never, GitHubReader> =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(JsonRpcMessage)(raw);
    if (Option.isNone(decoded)) return failure(null, -32600, "Invalid Request");
    const message = decoded.value;
    if (message.id === undefined) return null;
    const id = message.id;
    switch (message.method) {
      case "initialize": {
        const params = Schema.decodeUnknownOption(InitializeParams)(message.params);
        // クライアントの版をそのまま返す（使う機能は tools だけで、版ごとの違いに当たらないため）
        return result(id, { protocolVersion: Option.isSome(params) ? params.value.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "live-todo", version: "1" } });
      }
      case "ping":
        return result(id, {});
      case "tools/list":
        return result(id, { tools: MCP_TOOLS });
      case "tools/call": {
        const params = Schema.decodeUnknownOption(CallParams)(message.params);
        if (Option.isNone(params)) return failure(id, -32602, "Invalid params");
        return result(id, yield* callTool(taskId, params.value.name, params.value.arguments));
      }
      default:
        return failure(id, -32601, "Method not found");
    }
  });
