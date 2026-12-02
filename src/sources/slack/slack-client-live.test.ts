import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { SlackClient } from "./slack-client.js";
import { SlackClientLive } from "./slack-client-live.js";

type Reply = { status?: number; body?: unknown; headers?: Record<string, string>; text?: string };

const TOKEN = "xoxc-test-token";
const COOKIE = "xoxd-test/cookie+value";
const USER_AGENT = "Mozilla/5.0 (Macintosh) TestBrowser/1.0";

/** 受け取ったリクエストを記録し、メソッドに応じた応答を返す偽の Slack */
function fakeSlack(route: (method: string, form: URLSearchParams) => Reply, workspace = "acme.slack.com") {
  const requests: { url: URL; headers: Record<string, string>; form: URLSearchParams }[] = [];
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const raw = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      const form = new URLSearchParams(raw);
      requests.push({ url, headers: { ...request.headers }, form });
      const reply = route(url.pathname.replace("/api/", ""), form);
      return HttpClientResponse.fromWeb(
        request,
        new Response(reply.text ?? JSON.stringify(reply.body ?? { ok: true }), {
          status: reply.status ?? 200,
          headers: { "content-type": reply.text === undefined ? "application/json" : "text/html", ...reply.headers },
        }),
      );
    }),
  );
  const layer = SlackClientLive({
    workspace,
    token: Redacted.make(TOKEN),
    cookie: Redacted.make(COOKIE),
    userAgent: USER_AGENT,
    minIntervalMs: 0,
  }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)));
  return { requests, layer };
}

const withClient = <A, E>(layer: Layer.Layer<SlackClient>, use: (client: SlackClient["Service"]) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    return yield* use(yield* SlackClient);
  }).pipe(Effect.provide(layer));

describe("SlackClientLive", () => {
  it.effect("ワークスペースのドメインに form で POST し、トークンは本文・セッションは Cookie・UA はブラウザのものを付ける", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ body: { ok: true, saved_items: [], response_metadata: { next_cursor: "" }, counts: { total_count: 0 } } }));

      yield* withClient(layer, (client) => client.savedList({}));

      const request = requests[0]!;
      assert.strictEqual(request.url.toString(), "https://acme.slack.com/api/saved.list");
      assert.strictEqual(request.headers["cookie"], `d=${encodeURIComponent(COOKIE)}`);
      assert.strictEqual(request.headers["user-agent"], USER_AGENT);
      assert.strictEqual(request.headers["origin"], "https://app.slack.com");
      assert.strictEqual(request.form.get("token"), TOKEN);
      assert.strictEqual(request.form.get("_x_reason"), "saved-api/savedList");
      assert.strictEqual(request.form.get("limit"), "50");
      assert.strictEqual(request.form.get("include_tombstones"), "true");
      assert.isUndefined(request.headers["authorization"]);
    }));

  it.effect("To-do・Saved の一覧を、次のページの cursor と全件数つきで返す（filter と cursor を渡せる）", () =>
    Effect.gen(function* () {
      const item = { item_id: "C1", item_type: "message", ts: "1764000000.123456", todo_state: "to_do", date_due: 1764064800 };
      const { requests, layer } = fakeSlack(() => ({
        body: { ok: true, saved_items: [item], counts: { total_count: 4 }, response_metadata: { next_cursor: "next" } },
      }));

      const page = yield* withClient(layer, (client) => client.savedList({ filter: "completed", cursor: "c1" }));

      assert.deepStrictEqual(page, { items: [item], nextCursor: "next", totalCount: 4 });
      assert.strictEqual(requests[0]?.form.get("filter"), "completed");
      assert.strictEqual(requests[0]?.form.get("cursor"), "c1");
    }));

  it.effect("ok: false は、Slack が返した理由つきの失敗にする（HTTP が 200 でも）", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({ body: { ok: false, error: "invalid_auth" } }));

      const error = yield* withClient(layer, (client) => client.savedList({})).pipe(Effect.flip);

      assert.strictEqual(error._tag, "SlackRequestError");
      assert.include(error.message, "invalid_auth");
      assert.include(error.message, "セッション");
      assert.notInclude(error.message, TOKEN);
    }));

  it.effect("レート制限（429・ratelimited）は、Retry-After の時刻まで休む失敗にする", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({ status: 429, body: { ok: false, error: "ratelimited" }, headers: { "retry-after": "30" } }));

      const error = yield* withClient(layer, (client) => client.savedList({})).pipe(Effect.flip);

      assert.strictEqual(error._tag, "SlackRateLimitedError");
    }));

  it.effect("メッセージの本文は conversations.history で取り、見つからなければスレッドの返信として conversations.replies で取る", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack((method) =>
        method === "conversations.history"
          ? { body: { ok: true, messages: [] } }
          : { body: { ok: true, messages: [{ ts: "1.0", text: "親" }, { ts: "2.0", text: "返信の本文", user: "U1" }] } },
      );

      const message = yield* withClient(layer, (client) => client.message("C1", "2.0"));

      assert.deepStrictEqual(message, Option.some({ text: "返信の本文", user: "U1" }));
      assert.deepStrictEqual(
        requests.map((request) => [request.url.pathname, request.form.get("channel"), request.form.get("latest") ?? request.form.get("ts")]),
        [
          ["/api/conversations.history", "C1", "2.0"],
          ["/api/conversations.replies", "C1", "2.0"],
        ],
      );
    }));

  it.effect("ユーザーの表示名を users.info で取る（表示名がなければ本名、それもなければユーザー名）", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ body: { ok: true, user: { name: "yutaura", real_name: "Yuta Ura", profile: { display_name: "" } } } }));

      assert.deepStrictEqual(yield* withClient(layer, (client) => client.userName("U1")), Option.some("Yuta Ura"));
      assert.strictEqual(requests[0]?.form.get("user"), "U1");
    }));

  it.effect("送り主が bot なら、どのアプリの bot かを users.info の api_app_id で取る。人なら none", () =>
    Effect.gen(function* () {
      const bot = fakeSlack(() => ({ body: { ok: true, user: { name: "github", real_name: "GitHub", is_bot: true, profile: { display_name: "", api_app_id: "A01BP7R4KNY" } } } }));
      const human = fakeSlack(() => ({ body: { ok: true, user: { name: "yutaura", real_name: "Yuta Ura", is_bot: false, profile: { display_name: "" } } } }));

      assert.deepStrictEqual(yield* withClient(bot.layer, (client) => client.userApp("B1")), Option.some("A01BP7R4KNY"));
      assert.strictEqual(bot.requests[0]?.form.get("user"), "B1");
      assert.deepStrictEqual(yield* withClient(human.layer, (client) => client.userApp("U1")), Option.none());
    }));

  it.effect("チャンネルの名前と、DM かどうかを conversations.info で取る。見られないチャンネルなら none", () =>
    Effect.gen(function* () {
      const found = fakeSlack(() => ({ body: { ok: true, channel: { id: "C1", name: "general", is_im: false } } }));
      const missing = fakeSlack(() => ({ body: { ok: false, error: "channel_not_found" } }));

      assert.deepStrictEqual(yield* withClient(found.layer, (client) => client.channel("C1")), Option.some({ name: "general", isDirect: false }));
      assert.deepStrictEqual(yield* withClient(missing.layer, (client) => client.channel("C1")), Option.none());
    }));

  it.effect("To-do を完了にするときは、Web クライアントと同じ組み合わせ（mark・todo_state・date_due）で saved.update を送る", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ body: { ok: true } }));

      yield* withClient(layer, (client) => client.completeSaved("C1", "1.0"));

      const form = requests[0]!.form;
      assert.strictEqual(requests[0]?.url.pathname, "/api/saved.update");
      assert.deepStrictEqual(
        ["item_type", "item_id", "ts", "mark", "todo_state", "date_due", "_x_reason"].map((key) => form.get(key)),
        ["message", "C1", "1.0", "completed", "completed", "0", "saved-api/updateSavedMessage"],
      );
    }));

  it.effect("To-do・Saved から外すときは、対象を必ず 3 つとも指定して saved.delete を送る（省くとリスト全体に効くおそれがあるため）", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ body: { ok: true } }));

      yield* withClient(layer, (client) => client.removeSaved("C1", "1.0"));

      assert.strictEqual(requests[0]?.url.pathname, "/api/saved.delete");
      assert.deepStrictEqual(["item_type", "item_id", "ts"].map((key) => requests[0]!.form.get(key)), ["message", "C1", "1.0"]);
    }));

  it.effect("メッセージを検索し、チャンネル・時刻・スレッド・送り主つきで、新しい順に返す", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({
        body: {
          ok: true,
          messages: {
            total: 1,
            paging: { page: 1, pages: 1 },
            matches: [{ channel: { id: "C1", name: "general", is_im: false }, ts: "2.0", text: "本文", user: "U2", permalink: "https://acme.slack.com/archives/C1/p20?thread_ts=1.0" }],
          },
        },
      }));

      const result = yield* withClient(layer, (client) => client.searchMessages("<@U1> after:2026-11-20"));

      assert.deepStrictEqual(result, {
        total: 1,
        pages: 1,
        matches: [{ channel: "C1", channelName: "general", isDirect: false, ts: "2.0", threadTs: "1.0", user: "U2", text: "本文" }],
      });
      assert.deepStrictEqual(
        ["query", "sort", "sort_dir", "count"].map((key) => requests[0]?.form.get(key)),
        ["<@U1> after:2026-11-20", "timestamp", "desc", "100"],
      );
    }));

  it.effect("ボットのメッセージのように user・text・チャンネル名が null の検索結果も、なしとして読む（null で取り込み全体を止めない）", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({
        body: { ok: true, messages: { total: 1, paging: { pages: 1 }, matches: [{ channel: { id: "C1", name: null, is_im: null, is_mpim: null }, ts: "2.0", text: null, user: null, permalink: null }] } },
      }));
      const result = yield* withClient(layer, (client) => client.searchMessages("q"));
      assert.deepStrictEqual(result.matches, [{ channel: "C1", channelName: "", isDirect: false, ts: "2.0", threadTs: undefined, user: undefined, text: "" }]);
    }));

  it.effect("会話のメッセージの user・text が null でも、なしとして読む", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({ body: { ok: true, messages: [{ ts: "1.0", text: null, user: null }] } }));
      const lines = yield* withClient(layer, (client) => client.conversation("C1", { latestTs: "1.0" }));
      assert.deepStrictEqual(lines, [{ ts: "1.0", user: undefined, text: "" }]);
    }));

  it.effect("自分が入っているユーザーグループを、ハンドルつきで返す", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({
        body: {
          ok: true,
          usergroups: [
            { id: "S1", handle: "dev", users: ["U1", "U2"] },
            { id: "S2", handle: "sales", users: ["U3"] },
          ],
        },
      }));

      assert.deepStrictEqual(yield* withClient(layer, (client) => client.myUserGroups("U1")), [{ id: "S1", handle: "dev" }]);
      assert.strictEqual(requests[0]?.form.get("include_users"), "true");
    }));

  it.effect("スレッドの会話は conversations.replies で、DM の会話は conversations.history でその時刻までの直近を、古い順に返す", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack((method) =>
        method === "conversations.replies"
          ? { body: { ok: true, messages: [{ ts: "1.0", text: "親", user: "U2" }, { ts: "2.0", text: "返信", user: "U1" }] } }
          : { body: { ok: true, messages: [{ ts: "9.0", text: "新しい", user: "U2" }, { ts: "8.0", text: "古い", user: "U1" }] } },
      );

      const thread = yield* withClient(layer, (client) => client.conversation("C1", { threadTs: "1.0" }));
      const dm = yield* withClient(layer, (client) => client.conversation("D1", { latestTs: "9.0" }));

      assert.deepStrictEqual(thread.map((message) => message.text), ["親", "返信"]);
      assert.deepStrictEqual(dm.map((message) => message.text), ["古い", "新しい"]);
      assert.deepStrictEqual(
        [requests[1]?.form.get("channel"), requests[1]?.form.get("latest"), requests[1]?.form.get("inclusive"), requests[1]?.form.get("limit")],
        ["D1", "9.0", "true", "30"],
      );
    }));

  it.effect("セッションの持ち主（自分）とワークスペースを auth.test で確かめる", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({ body: { ok: true, user_id: "U1", user: "me", team: "Acme", url: "https://acme.slack.com/" } }));

      assert.deepStrictEqual(yield* withClient(layer, (client) => client.authTest), { userId: "U1", user: "me", team: "Acme" });
    }));
});

describe("SlackClientLive の失敗の種類（取り込みの失敗を見分けられるように）", () => {
  it.effect("Slack が断ったら、理由のコードと、断ったメソッドを持つ", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({ body: { ok: false, error: "missing_argument" } }));
      const error = yield* withClient(layer, (client) => client.canvases({ tsFrom: 1, page: 1 })).pipe(Effect.flip);
      assert.deepStrictEqual(error._tag === "SlackRequestError" ? [error.error, error.method] : null, ["missing_argument", "files.list"]);
    }));

  it.effect("Slack に接続できなければ、接続の失敗にする（トークンも Cookie も文に入れない）", () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) => Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request }) })));
      const layer = SlackClientLive({ workspace: "acme.slack.com", token: Redacted.make(TOKEN), cookie: Redacted.make(COOKIE), userAgent: USER_AGENT, minIntervalMs: 0 }).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
      );

      const error = yield* withClient(layer, (client) => client.savedList({})).pipe(Effect.flip);

      assert.deepStrictEqual([error._tag, error._tag === "SlackRequestError" ? error.kind : null], ["SlackRequestError", "接続"]);
      assert.notInclude(error.message, TOKEN);
      assert.notInclude(error.message, COOKIE);
    }));

  it.effect("応答の形が想定と違えば、どのメソッドの、どの項目が違ったかを持つ（値は持たない）", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({ body: { ok: true, messages: { total: 1, matches: [{ ts: "2.0", text: "秘密の本文" }] } } }));
      const error = yield* withClient(layer, (client) => client.searchMessages("q")).pipe(Effect.flip);
      assert.deepStrictEqual(error._tag === "SlackRequestError" ? [error.kind, error.method, error.path] : null, ["応答の形", "search.messages", "messages.matches.channel"]);
    }));

  it.effect("応答の形が想定と違えば、応答の形の失敗にする", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(() => ({ body: { ok: true } }));

      const error = yield* withClient(layer, (client) => client.savedList({})).pipe(Effect.flip);

      assert.deepStrictEqual([error._tag, error._tag === "SlackRequestError" ? error.kind : null], ["SlackRequestError", "応答の形"]);
    }));
});

describe("SlackClientLive の canvas（ADR-0010 の追記）", () => {
  const canvasFile = {
    id: "F1",
    title: "週次の huddle",
    permalink: "https://acme.slack.com/docs/T1/F1",
    created: 1764000000,
    updated: 1764003600,
    channels: ["C1"],
    groups: ["G1"],
    ims: [],
    is_huddle_canvas: true,
    huddle_date_start: 1763996400,
    huddle_date_end: 1763998200,
    url_private_download: "https://files.slack.com/files-pri/T1-F1/download/canvas",
  };

  it.effect("canvas の一覧を files.list の types=canvas で取り、共有先・時刻・huddle の時刻を返す", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ body: { ok: true, files: [canvasFile, { id: "F2", title: "メモ", permalink: "p", created: 1, updated: 2 }], paging: { pages: 3 } } }));
      const page = yield* withClient(layer, (client) => client.canvases({ tsFrom: 1763000000, page: 2 }));
      assert.deepStrictEqual(
        [requests[0]!.url.pathname, requests[0]!.form.get("types"), requests[0]!.form.get("ts_from"), requests[0]!.form.get("page"), requests[0]!.form.get("count")],
        ["/api/files.list", "canvas", "1763000000", "2", "100"],
      );
      assert.deepStrictEqual(page, {
        pages: 3,
        files: [
          { id: "F1", title: "週次の huddle", permalink: "https://acme.slack.com/docs/T1/F1", created: 1764000000, updated: 1764003600, conversations: ["C1", "G1"], huddle: { start: 1763996400, end: 1763998200 }, downloadUrl: "https://files.slack.com/files-pri/T1-F1/download/canvas" },
          { id: "F2", title: "メモ", permalink: "p", created: 1, updated: 2, conversations: [], huddle: null, downloadUrl: null },
        ],
      });
    }));

  it.effect("ふつうのワークスペースでは、canvas を探すワークスペースを指さない（Slack に問い合わせない）", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ body: { ok: true } }));
      const teams = yield* withClient(layer, (client) => client.canvasTeams);
      assert.deepStrictEqual([teams, requests.length], [[null], 0]);
    }));

  it.effect("Enterprise Grid では、入っているワークスペースを auth.teams.list のページをたどって取る（組織のトークンの files.list は team_id が要るため）", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(
        (method, form) =>
          method !== "auth.teams.list"
            ? { body: { ok: false, error: "unknown_method" } }
            : form.get("cursor") === "next"
              ? { body: { ok: true, teams: [{ id: "T3", name: "c" }], response_metadata: { next_cursor: "" } } }
              : { body: { ok: true, teams: [{ id: "T1", name: "a" }, { id: "T2", name: "b" }], response_metadata: { next_cursor: "next" } } },
        "acme.enterprise.slack.com",
      );
      const teams = yield* withClient(layer, (client) => client.canvasTeams);
      assert.deepStrictEqual(teams, ["T1", "T2", "T3"]);
      assert.deepStrictEqual(requests.map((request) => request.url.pathname), ["/api/auth.teams.list", "/api/auth.teams.list"]);
    }));

  it.effect("auth.teams.list を断られたら（ブラウザのセッションでは enterprise_is_restricted）、入っている会話の context_team_id からワークスペースを集める", () =>
    Effect.gen(function* () {
      const { layer } = fakeSlack(
        (method, form) =>
          method === "auth.teams.list"
            ? { body: { ok: false, error: "enterprise_is_restricted" } }
            : form.get("cursor") === "next"
              ? { body: { ok: true, channels: [{ id: "C3", context_team_id: "T2" }, { id: "D1", context_team_id: "E1" }], response_metadata: { next_cursor: "" } } }
              : { body: { ok: true, channels: [{ id: "C1", context_team_id: "T1" }, { id: "C2", context_team_id: "T1" }, { id: "C4" }], response_metadata: { next_cursor: "next" } } },
        "acme.enterprise.slack.com",
      );
      const teams = yield* withClient(layer, (client) => client.canvasTeams);
      // E で始まるのは組織そのもの（組織で共有した会話・DM）で、files.list に渡すワークスペースではない
      assert.deepStrictEqual(teams, ["T1", "T2"]);
    }));

  it.effect("ワークスペースを指したときは、files.list に team_id を付ける", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ body: { ok: true, files: [] } }), "acme.enterprise.slack.com");
      yield* withClient(layer, (client) => Effect.all([client.canvases({ tsFrom: 1, page: 1, teamId: "T2" }), client.canvases({ tsFrom: 1, page: 1, teamId: null })]));
      assert.deepStrictEqual([requests[0]!.form.get("team_id"), requests[1]!.form.has("team_id")], ["T2", false]);
    }));

  it.effect("自分が入っている会話を、users.conversations のページをたどって取る", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack((_method, form) =>
        form.get("cursor") === "next"
          ? { body: { ok: true, channels: [{ id: "D1" }], response_metadata: { next_cursor: "" } } }
          : { body: { ok: true, channels: [{ id: "C1" }, { id: "G1" }], response_metadata: { next_cursor: "next" } } },
      );
      const ids = yield* withClient(layer, (client) => client.myConversationIds);
      assert.deepStrictEqual([...ids], ["C1", "G1", "D1"]);
      assert.strictEqual(requests[0]!.form.get("types"), "public_channel,private_channel,mpim,im");
    }));

  it.effect("canvas の本文は files.slack.com から、Cookie とトークンを付けて取る", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ text: "<h1>議事録</h1><p>請求書を送る</p>" }));
      const content = yield* withClient(layer, (client) => client.canvasContent("https://files.slack.com/files-pri/T1-F1/download/canvas"));
      assert.deepStrictEqual(content, Option.some("<h1>議事録</h1><p>請求書を送る</p>"));
      assert.strictEqual(requests[0]!.url.host, "files.slack.com");
      assert.strictEqual(requests[0]!.headers["cookie"], `d=${encodeURIComponent(COOKIE)}`);
      assert.strictEqual(requests[0]!.headers["authorization"], `Bearer ${TOKEN}`);
    }));

  it.effect("files.slack.com ではない URL には、認証情報を付けず、取りにも行かない（外部のファイルはほかのホストを指すことがあるため）", () =>
    Effect.gen(function* () {
      const { requests, layer } = fakeSlack(() => ({ text: "x" }));
      const content = yield* withClient(layer, (client) => client.canvasContent("https://evil.example.com/files-pri/T1-F1/download/canvas"));
      assert.deepStrictEqual([content, requests.length], [Option.none(), 0]);
    }));
});
