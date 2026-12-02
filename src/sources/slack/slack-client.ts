import { Context, type Effect, type Option, Schema } from "effect";

export class SlackRequestError extends Schema.TaggedError<SlackRequestError>()("SlackRequestError", {
  message: Schema.String,
  /** Slack が返した理由（invalid_auth など） */
  error: Schema.optional(Schema.String),
  /** 断ったメソッド（files.list など。取り込みは複数のメソッドを呼ぶので、どこで断られたかを追えるように） */
  method: Schema.optional(Schema.String),
  /** 応答の形が違ったとき、どの項目か（messages.matches.user のように。値は持たない） */
  path: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["接続", "応答の形"])),
}) {}

export class SlackRateLimitedError extends Schema.TaggedError<SlackRateLimitedError>()("SlackRateLimitedError", {
  resetAt: Schema.String,
}) {}

export type SlackClientError = SlackRequestError | SlackRateLimitedError;

export type SlackSearchMatch = {
  channel: string;
  channelName: string;
  isDirect: boolean;
  ts: string;
  threadTs: string | undefined;
  user: string | undefined;
  text: string;
};

/** canvas 1 つ（files.list の types=canvas）。時刻は Unix 秒。conversations は共有先の会話（チャンネル・DM）の ID */
export type SlackCanvas = {
  id: string;
  title: string;
  permalink: string;
  created: number;
  updated: number;
  conversations: ReadonlyArray<string>;
  /** huddle の議事録なら、その huddle の時刻 */
  huddle: { start: number; end: number } | null;
  downloadUrl: string | null;
};

export type SavedListPage = { items: ReadonlyArray<unknown>; nextCursor: string; totalCount: number | undefined };

/** Slack の Web クライアントの API（ブラウザのセッションで使う。ADR-0010） */
export class SlackClient extends Context.Service<SlackClient, {
  /** To-do・Saved の 1 ページ。filter を省くと未完了、completed で完了済み */
  savedList(params: { filter?: "completed"; cursor?: string }): Effect.Effect<SavedListPage, SlackClientError>;
  /** メッセージ 1 件の本文。見られない・消えたなら none */
  message(channel: string, ts: string): Effect.Effect<Option.Option<{ text: string; user: string | undefined }>, SlackClientError>;
  /** ユーザーの表示名。分からなければ none */
  userName(userId: string): Effect.Effect<Option.Option<string>, SlackClientError>;
  /** 送り主が bot なら、その bot のアプリの ID（users.info の profile.api_app_id）。人・分からなければ none */
  userApp(userId: string): Effect.Effect<Option.Option<string>, SlackClientError>;
  /** チャンネルの名前と DM かどうか。見られないチャンネル（退出・アーカイブ・共有など）なら none */
  channel(channelId: string): Effect.Effect<Option.Option<{ name: string; isDirect: boolean }>, SlackClientError>;
  /** To-do を完了にする（外部への書き込み。ユーザーの承認を経てからだけ呼ぶ） */
  completeSaved(channel: string, ts: string): Effect.Effect<void, SlackClientError>;
  /** To-do・Saved から外す。メッセージは消えない（外部への書き込み。ユーザーの承認を経てからだけ呼ぶ） */
  removeSaved(channel: string, ts: string): Effect.Effect<void, SlackClientError>;
  /** メッセージを検索する（新しい順、1 ページ 100 件まで）。threadTs はスレッドの中のメッセージなら親の時刻 */
  searchMessages(query: string, page?: number): Effect.Effect<{ total: number; pages: number; matches: ReadonlyArray<SlackSearchMatch> }, SlackClientError>;
  /** 自分が入っているユーザーグループ（グループへのメンションを探すため） */
  myUserGroups(userId: string): Effect.Effect<ReadonlyArray<{ id: string; handle: string }>, SlackClientError>;
  /** 会話のメッセージ（古い順）。threadTs ならそのスレッド、latestTs なら DM などのその時刻までの直近 */
  conversation(
    channel: string,
    options: { threadTs: string } | { latestTs: string },
  ): Effect.Effect<ReadonlyArray<{ ts: string; user: string | undefined; text: string }>, SlackClientError>;
  /** 自分が入っている会話（チャンネル・DM）の ID */
  readonly myConversationIds: Effect.Effect<ReadonlySet<string>, SlackClientError>;
  /** canvas を探すワークスペース。ふつうのワークスペースは指さない（[null]）。Enterprise Grid の組織のセッションは、入っているワークスペースごとに指す */
  readonly canvasTeams: Effect.Effect<ReadonlyArray<string | null>, SlackClientError>;
  /** canvas の一覧（tsFrom より後に作られたもの。新しい順、1 ページ 100 件）。teamId を指せば、そのワークスペースのもの */
  canvases(params: { tsFrom: number; page: number; teamId?: string | null }): Effect.Effect<{ pages: number; files: ReadonlyArray<SlackCanvas> }, SlackClientError>;
  /** canvas の本文（HTML）。files.slack.com 以外の URL には認証情報を付けずに none を返す */
  canvasContent(url: string): Effect.Effect<Option.Option<string>, SlackClientError>;
  /** セッションの持ち主（自分）とワークスペース */
  readonly authTest: Effect.Effect<{ userId: string; user: string; team: string }, SlackClientError>;
}>()("live-todo/sources/slack/SlackClient") {}
