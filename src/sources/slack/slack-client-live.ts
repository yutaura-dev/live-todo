import { DateTime, Effect, Layer, Option, Redacted, Ref, Schema, Semaphore } from "effect";
import { Headers, HttpClient, HttpClientRequest } from "effect/http";
import { SlackClient, type SlackClientError, SlackRateLimitedError, SlackRequestError } from "./slack-client.js";

export type SlackClientLiveOptions = {
  /** ワークスペースのドメイン（acme.slack.com） */
  workspace: string;
  /** xoxc- のトークン */
  token: Redacted.Redacted<string>;
  /** d の Cookie（xoxd-） */
  cookie: Redacted.Redacted<string>;
  /** セッションを取ったブラウザの User-Agent。違うと全端末のログアウトを招くことがある（ADR-0010） */
  userAgent: string;
  /** リクエストの間隔。公式の Tier 2（毎分 20 回程度）に収める */
  minIntervalMs?: number;
};

const DEFAULT_MIN_INTERVAL_MS = 3000;
const SAVED_PAGE_SIZE = "50";
// Web クライアントが全リクエストに付けている項目。必須かは分からないが、付けておく（仕様書）
const WEB_CLIENT_FIELDS = { _x_mode: "online", _x_sonic: "true", _x_app_name: "client" };
export const SLACK_SESSION_ERRORS: ReadonlySet<string> = new Set(["invalid_auth", "not_authed", "token_revoked", "account_inactive"]);

const Envelope = Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) });
const SavedListBody = Schema.Struct({
  saved_items: Schema.Array(Schema.Unknown),
  counts: Schema.optional(Schema.Struct({ total_count: Schema.optional(Schema.Number) })),
  response_metadata: Schema.optional(Schema.Struct({ next_cursor: Schema.optional(Schema.String) })),
});
/** 項目なしと null を同じに読む（Slack はボットのメッセージなどで user・text・name を null で返すことがある） */
const Nullable = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const MessagesBody = Schema.Struct({
  messages: Schema.optional(Schema.Array(Schema.Struct({ ts: Schema.String, text: Nullable(Schema.String), user: Nullable(Schema.String) }))),
});
const UserBody = Schema.Struct({
  user: Schema.Struct({
    name: Schema.String,
    real_name: Nullable(Schema.String),
    is_bot: Nullable(Schema.Boolean),
    profile: Nullable(Schema.Struct({ display_name: Nullable(Schema.String), api_app_id: Nullable(Schema.String) })),
  }),
});
const ChannelBody = Schema.Struct({
  channel: Schema.Struct({ name: Nullable(Schema.String), is_im: Nullable(Schema.Boolean), is_mpim: Nullable(Schema.Boolean) }),
});
// 見られないものは失敗ではなく「なし」として扱う
const NOT_VISIBLE = new Set(["channel_not_found", "user_not_found", "not_in_channel", "missing_scope"]);
const OkBody = Schema.Struct({ ok: Schema.Boolean });
const UserGroupsBody = Schema.Struct({
  usergroups: Schema.Array(Schema.Struct({ id: Schema.String, handle: Schema.String, users: Schema.optional(Schema.Array(Schema.String)) })),
});
const SearchBody = Schema.Struct({
  messages: Schema.Struct({
    total: Schema.Number,
    paging: Schema.optional(Schema.Struct({ pages: Schema.optional(Schema.Number) })),
    matches: Schema.Array(
      Schema.Struct({
        channel: Schema.Struct({ id: Schema.String, name: Nullable(Schema.String), is_im: Nullable(Schema.Boolean), is_mpim: Nullable(Schema.Boolean) }),
        ts: Schema.String,
        text: Nullable(Schema.String),
        user: Nullable(Schema.String),
        permalink: Nullable(Schema.String),
      }),
    ),
  }),
});
/**
 * Schema のエラーの文（Expected string | undefined at ["messages"]["matches"][0]["user"]）から、項目の道筋（messages.matches.user）だけを取り出す。
 * 値は入れない（応答の中身を記録や画面に出さないため）。配列の番号は落とす
 */
export const pathOf = (message: string): string | undefined => {
  const at = /at ((?:\[[^\]]*\])+)/.exec(message)?.[1];
  if (at === undefined) return undefined;
  const keys = [...at.matchAll(/\["([A-Za-z0-9_]+)"\]/g)].map((match) => match[1]);
  return keys.length === 0 ? undefined : keys.join(".");
};

// 検索の結果には thread_ts がないので、permalink の thread_ts から読む
const threadTsOf = (permalink: string | null | undefined) =>
  permalink != null && URL.canParse(permalink) ? (new URL(permalink).searchParams.get("thread_ts") ?? undefined) : undefined;
const AuthTestBody = Schema.Struct({ user_id: Schema.String, user: Schema.String, team: Schema.String });
const ConversationsBody = Schema.Struct({
  channels: Schema.Array(Schema.Struct({ id: Schema.String, context_team_id: Schema.optional(Schema.String) })),
  response_metadata: Schema.optional(Schema.Struct({ next_cursor: Schema.optional(Schema.String) })),
});
/** auth.teams.list を断られたときの理由（ブラウザのセッションでは使えない）。これらなら、入っている会話からワークスペースを集める */
const TEAMS_LIST_REFUSED = new Set(["enterprise_is_restricted", "not_allowed_token_type", "unknown_method", "missing_scope"]);
const TeamsBody = Schema.Struct({
  teams: Schema.Array(Schema.Struct({ id: Schema.String })),
  response_metadata: Schema.optional(Schema.Struct({ next_cursor: Schema.optional(Schema.String) })),
});
const FilesBody = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.optional(Schema.String),
      permalink: Schema.optional(Schema.String),
      created: Schema.optional(Schema.Number),
      updated: Schema.optional(Schema.Number),
      channels: Schema.optional(Schema.Array(Schema.String)),
      groups: Schema.optional(Schema.Array(Schema.String)),
      ims: Schema.optional(Schema.Array(Schema.String)),
      is_huddle_canvas: Schema.optional(Schema.Boolean),
      huddle_date_start: Schema.optional(Schema.Number),
      huddle_date_end: Schema.optional(Schema.Number),
      url_private_download: Schema.optional(Schema.String),
    }),
  ),
  paging: Schema.optional(Schema.Struct({ pages: Schema.optional(Schema.Number) })),
});
// 自分の会話を数えきるまでのページの上限（1 ページ 1000 件）。想定外に多いときに、回数の上限を使い切らないため
const MAX_CONVERSATION_PAGES = 10;
/** canvas の本文を取りに行ってよいホスト。外部のファイルはほかのホストを指すことがあり、そこへトークンと Cookie を送らないため */
const FILES_HOST = "files.slack.com";

export const isSlackWorkspace = (domain: string) => /^[a-z0-9][a-z0-9-]*(\.enterprise)?\.slack\.com$/.test(domain);

export const SlackClientLive = (options: SlackClientLiveOptions) =>
  Layer.effect(
    SlackClient,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const origin = `https://${options.workspace}`;
      // 1 本ずつ、間隔を空けて送る。非公開 API の制限は分からないので、公式の Tier 2 相当に抑える
      const queue = yield* Semaphore.make(1);
      const lastSentAt = yield* Ref.make(0);
      const minInterval = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;

      const call = <S extends Schema.Top>(method: string, params: Record<string, string>, schema: S, reason?: string) =>
        Semaphore.withPermits(
          queue,
          1,
          Effect.gen(function* () {
            if (!isSlackWorkspace(options.workspace)) {
              return yield* new SlackRequestError({ message: `Slack のワークスペースのドメインではない: ${options.workspace}` });
            }
            const wait = (yield* Ref.get(lastSentAt)) + minInterval - DateTime.toEpochMillis(yield* DateTime.now);
            if (wait > 0) yield* Effect.sleep(wait);
            yield* Ref.set(lastSentAt, DateTime.toEpochMillis(yield* DateTime.now));

            const body = new URLSearchParams({
              token: Redacted.value(options.token),
              ...WEB_CLIENT_FIELDS,
              ...(reason === undefined ? {} : { _x_reason: reason }),
              ...params,
            });
            const request = HttpClientRequest.post(`${origin}/api/${method}`).pipe(
              HttpClientRequest.setHeader("cookie", `d=${encodeURIComponent(Redacted.value(options.cookie))}`),
              HttpClientRequest.setHeader("origin", "https://app.slack.com"),
              HttpClientRequest.setHeader("user-agent", options.userAgent),
              HttpClientRequest.bodyText(body.toString(), "application/x-www-form-urlencoded"),
            );
            const response = yield* http.execute(request).pipe(
              // 元のエラーを入れない理由: 送ったリクエスト（トークンと Cookie）を持っていて、ログに出すと漏れるため
              Effect.mapError((error) => new SlackRequestError({ message: `Slack に接続できない（${error.reason._tag}）: ${method}`, kind: "接続" })),
            );
            const json = yield* response.json.pipe(Effect.orElseSucceed(() => ({}) as unknown));
            const envelope = Option.getOrUndefined(Schema.decodeUnknownOption(Envelope)(json));
            if (response.status === 429 || envelope?.error === "ratelimited") {
              const retryAfter = Number.parseInt(Option.getOrElse(Headers.get(response.headers, "retry-after"), () => "60"), 10) || 60;
              return yield* new SlackRateLimitedError({ resetAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: retryAfter })) });
            }
            if (envelope === undefined || !envelope.ok) {
              const code = envelope?.error ?? `HTTP ${response.status}`;
              const hint = SLACK_SESSION_ERRORS.has(code) ? "。Slack のセッションが切れたか、Cookie が合っていない。設定画面でトークンと Cookie を入れ直してください" : "";
              return yield* new SlackRequestError({ message: `Slack API（${method}）が失敗した: ${code}${hint}`, error: code, method });
            }
            return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
              Effect.mapError((error) => {
                const path = pathOf(error.message);
                return new SlackRequestError({ message: `Slack API（${method}）の応答の形が想定と違う: ${error.message}`, kind: "応答の形", method, ...(path === undefined ? {} : { path }) });
              }),
            );
          }),
        ) as Effect.Effect<S["Type"], SlackClientError>;

      const myConversations = Effect.gen(function* () {
        const channels: Array<typeof ConversationsBody.Type["channels"][number]> = [];
        let cursor = "";
        for (let page = 0; page < MAX_CONVERSATION_PAGES; page++) {
          const body = yield* call(
            "users.conversations",
            { types: "public_channel,private_channel,mpim,im", exclude_archived: "true", limit: "1000", ...(cursor === "" ? {} : { cursor }) },
            ConversationsBody,
          );
          channels.push(...body.channels);
          cursor = body.response_metadata?.next_cursor ?? "";
          if (cursor === "") break;
        }
        return channels;
      });

      const teamsListed = Effect.gen(function* () {
        const ids: string[] = [];
        let cursor = "";
        for (let page = 0; page < MAX_CONVERSATION_PAGES; page++) {
          const body = yield* call("auth.teams.list", { limit: "100", ...(cursor === "" ? {} : { cursor }) }, TeamsBody);
          ids.push(...body.teams.map((team) => team.id));
          cursor = body.response_metadata?.next_cursor ?? "";
          if (cursor === "") break;
        }
        return ids as ReadonlyArray<string | null>;
      });

      const message = Effect.fnUntraced(function* (channel: string, ts: string) {
        const history = yield* call(
          "conversations.history",
          { channel, latest: ts, oldest: ts, inclusive: "true", limit: "1" },
          MessagesBody,
        );
        const found = history.messages?.find((candidate) => candidate.ts === ts);
        // スレッドの返信は history に出ないので、replies で探す（仕様書）
        const reply = found ?? (yield* call("conversations.replies", { channel, ts, limit: "200" }, MessagesBody)).messages?.find((candidate) => candidate.ts === ts);
        return reply === undefined ? Option.none() : Option.some({ text: reply.text ?? "", user: reply.user ?? undefined });
      });

      const orNone = <A>(effect: Effect.Effect<A, SlackClientError>) =>
        effect.pipe(
          Effect.map(Option.some),
          Effect.catchTag("SlackRequestError", (error) => (error.error !== undefined && NOT_VISIBLE.has(error.error) ? Effect.succeed(Option.none<A>()) : Effect.fail(error))),
        );

      return SlackClient.of({
        // 仕様書のとおり、Web クライアントが実際に送っていた組み合わせだけを送る（ほかの組み合わせは動作が確かめられていない）
        completeSaved: (channel, ts) =>
          call(
            "saved.update",
            { item_type: "message", item_id: channel, ts, mark: "completed", todo_state: "completed", date_due: "0" },
            OkBody,
            "saved-api/updateSavedMessage",
          ).pipe(Effect.asVoid),
        removeSaved: (channel, ts) => call("saved.delete", { item_type: "message", item_id: channel, ts }, OkBody).pipe(Effect.asVoid),
        conversation: (channel, options) =>
          ("threadTs" in options
            ? call("conversations.replies", { channel, ts: options.threadTs, limit: "100" }, MessagesBody)
            : call("conversations.history", { channel, latest: options.latestTs, inclusive: "true", limit: "30" }, MessagesBody)
          ).pipe(
            Effect.map((body) =>
              (body.messages ?? [])
                .map((message) => ({ ts: message.ts, user: message.user ?? undefined, text: message.text ?? "" }))
                .toSorted((a, b) => Number(a.ts) - Number(b.ts)),
            ),
          ),
        myConversationIds: Effect.map(myConversations, (channels) => new Set(channels.map((channel) => channel.id)) as ReadonlySet<string>),
        canvasTeams: Effect.gen(function* () {
          // 組織（*.enterprise.slack.com）のセッションで files.list を呼ぶと team_id が要る（ないと missing_argument で断られる）
          if (!options.workspace.endsWith(".enterprise.slack.com")) return [null];
          const listed = yield* teamsListed.pipe(Effect.catchTag("SlackRequestError", (error) => (error.error !== undefined && TEAMS_LIST_REFUSED.has(error.error) ? Effect.succeed(null) : Effect.fail(error))));
          if (listed !== null) return listed;
          // auth.teams.list は組織にインストールしたアプリのためのもので、ブラウザのセッションでは断られる。入っている会話の持ち主のワークスペースから集める
          const teams = new Set((yield* myConversations).flatMap((channel) => (channel.context_team_id?.startsWith("T") === true ? [channel.context_team_id] : [])));
          return [...teams];
        }),
        canvases: ({ tsFrom, page, teamId }) =>
          call("files.list", { types: "canvas", ts_from: String(tsFrom), page: String(page), count: "100", ...(teamId == null ? {} : { team_id: teamId }) }, FilesBody).pipe(
            Effect.map((body) => ({
              pages: body.paging?.pages ?? 1,
              files: body.files.map((file) => ({
                id: file.id,
                title: file.title ?? "",
                permalink: file.permalink ?? "",
                created: file.created ?? 0,
                updated: file.updated ?? file.created ?? 0,
                conversations: [...(file.channels ?? []), ...(file.groups ?? []), ...(file.ims ?? [])],
                huddle: file.is_huddle_canvas === true && file.huddle_date_start !== undefined ? { start: file.huddle_date_start, end: file.huddle_date_end ?? file.huddle_date_start } : null,
                downloadUrl: file.url_private_download ?? null,
              })),
            })),
          ),
        canvasContent: (url) =>
          !URL.canParse(url) || new URL(url).protocol !== "https:" || new URL(url).host !== FILES_HOST
            ? Effect.succeed(Option.none<string>())
            : Semaphore.withPermits(
                queue,
                1,
                Effect.gen(function* () {
                  const wait = (yield* Ref.get(lastSentAt)) + minInterval - DateTime.toEpochMillis(yield* DateTime.now);
                  if (wait > 0) yield* Effect.sleep(wait);
                  yield* Ref.set(lastSentAt, DateTime.toEpochMillis(yield* DateTime.now));
                  const request = HttpClientRequest.get(url).pipe(
                    HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(options.token)}`),
                    HttpClientRequest.setHeader("cookie", `d=${encodeURIComponent(Redacted.value(options.cookie))}`),
                    HttpClientRequest.setHeader("user-agent", options.userAgent),
                  );
                  // 元のエラーを入れない理由: 送ったリクエスト（トークンと Cookie）を持っていて、ログに出すと漏れるため
                  const response = yield* http.execute(request).pipe(Effect.mapError((error) => new SlackRequestError({ message: `Slack に接続できない（${error.reason._tag}）: canvas の本文`, kind: "接続" })));
                  if (response.status === 429) {
                    const retryAfter = Number.parseInt(Option.getOrElse(Headers.get(response.headers, "retry-after"), () => "60"), 10) || 60;
                    return yield* new SlackRateLimitedError({ resetAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: retryAfter })) });
                  }
                  if (response.status !== 200) return Option.none<string>();
                  return Option.some(yield* response.text.pipe(Effect.mapError(() => new SlackRequestError({ message: "canvas の本文を読めない", kind: "応答の形" }))));
                }),
              ),
        searchMessages: (query, page = 1) =>
          call("search.messages", { query, sort: "timestamp", sort_dir: "desc", count: "100", page: String(page) }, SearchBody).pipe(
            Effect.map((body) => ({
              total: body.messages.total,
              pages: body.messages.paging?.pages ?? 1,
              matches: body.messages.matches.map((match) => ({
                channel: match.channel.id,
                channelName: match.channel.name ?? "",
                isDirect: match.channel.is_im === true || match.channel.is_mpim === true,
                ts: match.ts,
                threadTs: threadTsOf(match.permalink),
                user: match.user ?? undefined,
                text: match.text ?? "",
              })),
            })),
          ),
        myUserGroups: (userId) =>
          call("usergroups.list", { include_users: "true" }, UserGroupsBody).pipe(
            Effect.map((body) => body.usergroups.filter((group) => group.users?.includes(userId) === true).map((group) => ({ id: group.id, handle: group.handle }))),
          ),
        userName: (userId) =>
          orNone(call("users.info", { user: userId }, UserBody)).pipe(
            Effect.map(Option.map((body) => body.user.profile?.display_name || body.user.real_name || body.user.name)),
          ),
        userApp: (userId) =>
          orNone(call("users.info", { user: userId }, UserBody)).pipe(
            Effect.map(Option.flatMap((body) => (body.user.is_bot === true ? Option.fromNullishOr(body.user.profile?.api_app_id) : Option.none()))),
          ),
        channel: (channelId) =>
          orNone(call("conversations.info", { channel: channelId }, ChannelBody)).pipe(
            Effect.map(Option.map((body) => ({ name: body.channel.name ?? "", isDirect: body.channel.is_im === true || body.channel.is_mpim === true }))),
          ),
        savedList: ({ filter, cursor }) =>
          call(
            "saved.list",
            {
              limit: SAVED_PAGE_SIZE,
              include_tombstones: "true",
              ...(filter === undefined ? {} : { filter }),
              ...(cursor === undefined ? {} : { cursor }),
            },
            SavedListBody,
            "saved-api/savedList",
          ).pipe(
            Effect.map((body) => ({
              items: body.saved_items,
              nextCursor: body.response_metadata?.next_cursor ?? "",
              totalCount: body.counts?.total_count,
            })),
          ),
        message,
        authTest: call("auth.test", {}, AuthTestBody).pipe(Effect.map((body) => ({ userId: body.user_id, user: body.user, team: body.team }))),
      });
    }),
  );
