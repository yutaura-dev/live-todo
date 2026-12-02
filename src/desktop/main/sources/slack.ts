import { DateTime, Effect, Option, Schema } from "effect";
import { SlackClient, type SlackCanvas, type SlackSearchMatch } from "../../../sources/slack/slack-client.js";
import { type InboxKind, inboxItemsFrom, type SlackInboxItem } from "../../../sources/slack/slack-inbox.js";
import { makeSlackSavedBinding, type SlackSavedCursor, type SlackSavedItem, SlackSavedCursorSchema } from "../../../sources/slack/slack-saved.js";
import { mentionedIds, mentionsGroup, readableSlackText, slackTitleLine } from "../../../sources/slack/slack-text.js";
import type { Observed, ObservedChange } from "../ingest/ingestor.js";

const STATES: Record<SlackSavedItem["todoState"], string> = { to_do: "To-do", saved: "Saved", completed: "完了にした" };

/**
 * 前後の会話を取れたか（ADR-0010）。取れたとき・取らないときも行を書く（取り込みは、新しい観測にない行を前の値のまま残すので、書かないと「取り直す」が消えない）
 */
export type SavedContextMark = "取れた" | "完了にしたので取らない" | "取り直す" | "取れなかった";

/** To-do・Saved の 1 件を、Source を知らない事実の形にする。自分で残したメッセージなので、そのことも行に書く（ADR-0010）。body は前後の会話（取れなければ空） */
export function slackSavedObserved(origin: string, item: SlackSavedItem, body = "", contextMark: SavedContextMark | null = null): Observed {
  return {
    externalId: item.externalId,
    uri: `${origin}/archives/${item.channel}/p${item.ts.replace(".", "")}`,
    url: item.url,
    stream: SLACK_SAVED_STREAM,
    snapshot: {
      title: item.title,
      author: null,
      fact: {
        trusted: [
          { key: "種類", value: "Slack のメッセージ" },
          { key: "状態", value: STATES[item.todoState] },
          { key: "あなたが残した", value: "あり" },
          { key: "期限", value: item.dueAt === undefined ? "なし" : DateTime.formatIso(DateTime.makeUnsafe(item.dueAt * 1000)) },
          ...(contextMark === null ? [] : [{ key: "前後の会話", value: contextMark }]),
        ],
        body,
      },
      // To-do を付けたメッセージの時刻。前後 1 時間に起きたほかの事実を、何のための To-do かの手がかりにする（routing.spec）
      sourceUpdatedAt: DateTime.formatIso(DateTime.makeUnsafe(Number(item.ts) * 1000)),
    },
  };
}

const TODO_MARK = "【To-do を付けたメッセージ】";
// スレッドの外では、直前のこれだけを前後の会話とみなす（チャンネルの古い話まで材料にしないため）
const BEFORE_MESSAGES = 10;

/**
 * To-do を付けたメッセージの前後の会話（スレッドの中ならそのスレッド、外ならそのメッセージまでの直前）を本文にする。
 * メッセージ 1 件では何のための To-do か分からないことが多いため（ADR-0010 の追記）。To-do を付けたメッセージから近い順に、上限まで入れる
 */
const savedContextOf = (item: SlackSavedItem) =>
  Effect.gen(function* () {
    const client = yield* SlackClient;
    const thread = yield* client.conversation(item.channel, { threadTs: item.ts });
    const messages = thread.length > 1 ? thread : (yield* client.conversation(item.channel, { latestTs: item.ts })).slice(-BEFORE_MESSAGES);
    const names = new Map<string, string>();
    for (const id of new Set(messages.flatMap((message) => [...(message.user === undefined ? [] : [message.user]), ...mentionedIds(message.text)]))) {
      const name = yield* client.userName(id);
      if (Option.isSome(name)) names.set(id, name.value);
    }
    const lineOf = (message: (typeof messages)[number]) =>
      `${message.ts === item.ts ? TODO_MARK : ""}${(message.user === undefined ? undefined : names.get(message.user)) ?? message.user ?? "不明"}: ${readableSlackText(message.text, { users: names })}`;
    const kept: Array<(typeof messages)[number]> = [];
    let length = 0;
    for (const message of messages.toSorted((a, b) => Math.abs(Number(a.ts) - Number(item.ts)) - Math.abs(Number(b.ts) - Number(item.ts)))) {
      length += lineOf(message).length + 5;
      if (length > BODY_CHARS && kept.length > 0) break;
      kept.push(message);
    }
    return Option.some(kept.toSorted(byTs).map(lineOf).join("\n---\n").slice(0, BODY_CHARS));
  }).pipe(
    // 会話が見られなくても To-do は届ける（本文なしで届け、取れなかったことは呼び出し側が事実に書く）
    Effect.catchTag("SlackRequestError", (error) =>
      Effect.logWarning("To-do の前後の会話を取れない").pipe(Effect.annotateLogs({ externalId: item.externalId, reason: error.error ?? "unknown" }), Effect.as(Option.none<string>())),
    ),
  );

// 取り直す回数の上限（ADR-0010）。失敗の理由で一時的か決めないので、回数で諦める
const CONTEXT_ATTEMPTS = 3;
// 覚えておく指紋をこの値にすると、次の同期で変わったとして届き、会話を取り直す（指紋を消すと、Slack から消えたことを取りこぼすため）
const RETRY_FINGERPRINT = "前後の会話を取り直す";

/** Slack の To-do・Saved を全件取り、前の回と比べて変化にする（古いアプリの取り込みを使う） */
export const fetchSlackSaved = (origin: string, workspace: string, cursor: SlackSavedCursor | null) =>
  Effect.gen(function* () {
    const binding = yield* makeSlackSavedBinding({ accountId: origin, workspace });
    const result = yield* binding.adapter.fetchChanges(cursor);
    // 会話を取るのは、変わって届くものだけ（変わらないものは前の本文のまま。毎回取り直すと、To-do の数だけリクエストが増える）
    const changes: ObservedChange[] = [];
    const fingerprints = { ...result.nextCursor.fingerprints };
    const retries: Record<string, number> = {};
    for (const [id, count] of Object.entries(cursor?.contextRetries ?? {})) if (id in fingerprints) retries[id] = count;
    for (const change of result.changes) {
      if (change.kind !== "upserted") {
        changes.push(change);
        continue;
      }
      const id = change.item.externalId;
      if (change.item.todoState === "completed") {
        delete retries[id];
        changes.push({ kind: "upserted", item: slackSavedObserved(origin, change.item, "", "完了にしたので取らない") });
        continue;
      }
      const context = yield* savedContextOf(change.item);
      if (Option.isSome(context)) {
        delete retries[id];
        changes.push({ kind: "upserted", item: slackSavedObserved(origin, change.item, context.value, "取れた") });
        continue;
      }
      const attempts = (retries[id] ?? 0) + 1;
      if (attempts >= CONTEXT_ATTEMPTS) {
        delete retries[id];
        changes.push({ kind: "upserted", item: slackSavedObserved(origin, change.item, "", "取れなかった") });
        continue;
      }
      retries[id] = attempts;
      fingerprints[id] = RETRY_FINGERPRINT;
      changes.push({ kind: "upserted", item: slackSavedObserved(origin, change.item, "", "取り直す") });
    }
    return { changes, nextCursor: { ...result.nextCursor, fingerprints, contextRetries: retries } };
  });

export const SLACK_SAVED_STREAM = "To-do・Saved";
export const SLACK_CANVAS_STREAM = "canvas";
export const SLACK_INBOX_STREAM = "メンション・DM・返信";
// 探す窓。これより前に動いた会話は検索に出ないので、カーソルからも外す（事実は消えたにせず残す。source-item.spec の remove）
const LOOKBACK_DAYS = 14;
// 最初の取り込みで届ける期間。それより前は見たことだけ覚える（ADR-0010）
const FIRST_RUN_DAYS = 3;
const MAX_PAGES = 3;
// 本文は判定と Task の材料に足りるだけ持つ（Gmail と同じ）
const BODY_CHARS = 2000;
const KIND_ORDER: ReadonlyArray<InboxKind> = ["mention", "group_mention", "dm", "thread_reply"];
// Slack の GitHub アプリ（GitHub.com 用・Enterprise Server 用）。表示名はだれでも変えられるので、アプリの ID で見分ける
const GITHUB_SLACK_APPS: ReadonlyArray<string> = ["A01BP7R4KNY", "A0F7YS2SX"];
const KIND_LABELS: Record<InboxKind, string> = {
  mention: "あなたへのメンション",
  group_mention: "あなたが入っているグループへのメンション",
  dm: "あなた宛ての DM",
  thread_reply: "あなたが書いたスレッドへの返信",
};

/** 会話の状態。アプリが検索の結果から決める（本文からは決めない） */
export type SlackConversationState = "返事を待っている" | "あなたが返した" | "To-do・Saved にした";

/** 会話 1 つ（スレッド、スレッドの外の DM はその DM）。届いたメッセージと、そこに自分が書いたメッセージ */
export type SlackConversation = {
  key: string;
  channel: string;
  channelName: string;
  isDirect: boolean;
  /** スレッドの親の時刻。スレッドの外の DM なら undefined */
  rootTs: string | undefined;
  kinds: ReadonlyArray<InboxKind>;
  messages: ReadonlyArray<{ ts: string; user: string | undefined; text: string; mine: boolean }>;
  state: SlackConversationState;
  /** 届いたメッセージが名指しした人（メンションの ID から決める。本文の書き方からは決めない） */
  addressed: SlackAddressed;
};

// 値だけで意味が分かる言い方にする（判定の問いの文面で読み方を足すと、ほかの入力の判定まで崩れたため。src/bench/README.md の記録）
export type SlackAddressed = "あなた" | "ほかの人だけ（あなたは名指しされていない）" | "グループ・チャンネル全員（あなたを名指ししていない）" | "なし";
const GROUP_MENTION = /<!(subteam\^[A-Z0-9]+|channel|here|everyone)[^>]*>/;
/** 届いたメッセージのメンションの ID から、名指しされた人を決める（自分 > グループ・全員 > ほかの人 の順に見る） */
const addressedOf = (me: string, incoming: ReadonlyArray<{ text: string }>): SlackAddressed => {
  const ids = incoming.flatMap((message) => mentionedIds(message.text));
  if (ids.includes(me)) return "あなた";
  if (incoming.some((message) => GROUP_MENTION.test(message.text))) return "グループ・チャンネル全員（あなたを名指ししていない）";
  return ids.length > 0 ? "ほかの人だけ（あなたは名指しされていない）" : "なし";
};

const InboxCursor = Schema.Struct({ conversations: Schema.Record(Schema.String, Schema.Struct({ fingerprint: Schema.String, lastTs: Schema.String })) });
type InboxCursor = typeof InboxCursor.Type;
/** 種類ごとに記録を分ける前は、2 つの種類のカーソルを 1 つにまとめて保存していた。その記録も、それぞれの種類の続きとして読む */
const CombinedCursor = Schema.Struct({ saved: Schema.NullOr(SlackSavedCursorSchema), inbox: Schema.NullOr(InboxCursor) });

/** 保存したカーソルが今の形で読めない。なかったものとして取り直すと、前の回にあったものが外れたことを取りこぼすので、取り込みにカーソルを捨てさせる */
export class SlackCursorUnreadableError extends Schema.TaggedError<SlackCursorUnreadableError>()("SlackCursorUnreadableError", {}) {}

const conversationKeyOf = (message: { channel: string; isDirect: boolean; ts: string; threadTs: string | undefined }) =>
  message.isDirect && message.threadTs === undefined ? message.channel : `${message.channel}:${message.threadTs ?? message.ts}`;
const byTs = (a: { ts: string }, b: { ts: string }) => Number(a.ts) - Number(b.ts);

export function conversationsFrom(me: string, sources: { mentions: ReadonlyArray<SlackSearchMatch>; groupMentions: ReadonlyArray<SlackSearchMatch>; dms: ReadonlyArray<SlackSearchMatch>; threads: ReadonlyArray<SlackSearchMatch>; mine: ReadonlyArray<SlackSearchMatch> }, savedKeys: ReadonlySet<string>): ReadonlyArray<SlackConversation> {
  const incoming = inboxItemsFrom(me, { ...sources, savedKeys: new Set() });
  const grouped = new Map<string, { first: Omit<SlackInboxItem, "title" | "url">; kinds: Set<InboxKind>; messages: Map<string, SlackConversation["messages"][number]> }>();
  for (const message of incoming.values()) {
    const key = conversationKeyOf(message);
    const entry = grouped.get(key) ?? { first: message, kinds: new Set<InboxKind>(), messages: new Map() };
    entry.kinds.add(message.kind);
    entry.messages.set(message.ts, { ts: message.ts, user: message.author, text: message.text, mine: false });
    grouped.set(key, entry);
  }
  for (const mine of sources.mine) grouped.get(conversationKeyOf(mine))?.messages.set(mine.ts, { ts: mine.ts, user: mine.user, text: mine.text, mine: true });

  return [...grouped].map(([key, entry]) => {
    const messages = [...entry.messages.values()].toSorted(byTs);
    const rootTs = entry.first.isDirect && entry.first.threadTs === undefined ? undefined : (entry.first.threadTs ?? entry.first.ts);
    const saved = messages.some((message) => !message.mine && savedKeys.has(`${entry.first.channel}:${message.ts}`)) || (rootTs !== undefined && savedKeys.has(`${entry.first.channel}:${rootTs}`));
    return {
      key,
      channel: entry.first.channel,
      channelName: entry.first.channelName,
      isDirect: entry.first.isDirect,
      rootTs,
      kinds: KIND_ORDER.filter((kind) => entry.kinds.has(kind)),
      messages,
      state: saved ? "To-do・Saved にした" : messages.at(-1)?.mine === true ? "あなたが返した" : "返事を待っている",
      addressed: addressedOf(me, messages.filter((message) => !message.mine)),
    } satisfies SlackConversation;
  });
}

const lastTsOf = (conversation: SlackConversation) => conversation.messages.at(-1)?.ts ?? "0";
const fingerprintOf = (conversation: SlackConversation) => JSON.stringify([conversation.state, conversation.kinds, conversation.messages.map((message) => [message.ts, message.mine])]);

/**
 * 会話 1 つを、Source を知らない事実の形にする。
 * アプリが書く行には、検索の結果からアプリが決めた値だけを置く。本文・送り主の名前・チャンネルの名前は外の人が書けるので、題名と本文の側にだけ置く
 */
export function slackConversationObserved(origin: string, workspace: string, conversation: SlackConversation, names: ReadonlyMap<string, string>): Observed {
  const incoming = conversation.messages.filter((message) => !message.mine);
  const first = incoming[0];
  const last = conversation.messages.at(-1);
  const nameOf = (message: SlackConversation["messages"][number]) => (message.mine ? "あなた" : (message.user === undefined ? undefined : names.get(message.user)) ?? message.user ?? "不明");
  const line = first === undefined ? "" : slackTitleLine(first.text, { users: names });
  const openAt = conversation.rootTs ?? incoming.at(-1)?.ts ?? lastTsOf(conversation);
  return {
    externalId: `inbox:${conversation.key}`,
    // To-do・Saved の事実（/archives/…）と同じ uri にしない。同じ uri だと 1 つの事実にまとまってしまう
    uri: `${origin}/conversations/${conversation.channel}${conversation.rootTs === undefined ? "" : `/${conversation.rootTs}`}`,
    url: `https://${workspace}/archives/${conversation.channel}/p${openAt.replace(".", "")}`,
    stream: SLACK_INBOX_STREAM,
    snapshot: {
      title: `${conversation.isDirect ? "DM" : `#${conversation.channelName}`}: ${line === "" ? "Slack のメッセージ" : line}`,
      author: first === undefined ? null : nameOf(first),
      fact: {
        trusted: [
          { key: "種類", value: "Slack の会話" },
          { key: "取り込んだわけ", value: conversation.kinds.map((kind) => KIND_LABELS[kind]).join("・") },
          { key: "名指し", value: conversation.addressed },
          { key: "場所", value: conversation.isDirect ? "DM" : "チャンネル" },
          { key: "状態", value: conversation.state },
          { key: "最後に書いたのは", value: last?.mine === true ? "あなた" : "ほかの人" },
          { key: "やりとり", value: `${conversation.messages.length} 件` },
        ],
        // 新しいメッセージほど今の状況を表すので、後ろから詰めて上限で切る
        body: conversation.messages
          .toReversed()
          .map((message) => `${nameOf(message)}: ${readableSlackText(message.text, { users: names })}`)
          .join("\n---\n")
          .slice(0, BODY_CHARS),
      },
      sourceUpdatedAt: last === undefined ? null : DateTime.formatIso(DateTime.makeUnsafe(Number(last.ts) * 1000)),
    },
  };
}

/** Slack のメンション・DM・自分が書いたスレッドへの返信を検索 API で探し、会話ごとに前の回と比べて変化にする（ADR-0010） */
export const fetchSlackInbox = (origin: string, workspace: string, cursor: InboxCursor | null, savedKeys: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const client = yield* SlackClient;
    const now = yield* DateTime.now;
    const seconds = (days: number) => DateTime.toEpochMillis(DateTime.subtract(now, { days })) / 1000;
    const searchAll = Effect.fnUntraced(function* (query: string) {
      const matches: SlackSearchMatch[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const result = yield* client.searchMessages(query, page);
        matches.push(...result.matches);
        if (page >= result.pages) break;
      }
      return matches;
    });
    const me = yield* client.authTest;
    // ユーザーグループは増えたり減ったりするので、取り込みのたびに取り直す（ADR-0010）
    const groups = yield* client.myUserGroups(me.userId);
    const since = DateTime.formatIso(DateTime.subtract(now, { days: LOOKBACK_DAYS })).slice(0, 10);
    const within = (query: string) => searchAll(`${query} after:${since}`);
    // 送り主が Slack の GitHub アプリのメンションは取り込まない。Pending review のリマインダーが自分をメンションし、チームへのレビュー依頼まで自分宛てになったため（GitHub の話は GitHub の取り込みで扱う。ADR-0010）
    const fromGitHubApp = Effect.fnUntraced(function* (match: SlackSearchMatch) {
      if (match.user === undefined) return false;
      const app = yield* client.userApp(match.user).pipe(Effect.catchTag("SlackRequestError", () => Effect.succeed(Option.none<string>())));
      return Option.isSome(app) && GITHUB_SLACK_APPS.includes(app.value);
    });
    const notFromGitHubApp = (matches: ReadonlyArray<SlackSearchMatch>) => Effect.filter(matches, (match) => Effect.map(fromGitHubApp(match), (github) => !github));
    const sources = {
      mentions: yield* notFromGitHubApp(yield* within(`<@${me.userId}>`)),
      // 検索の結果をそのまま使わない理由: <!subteam^ID> での検索は、そのグループへのメンションのない投稿まで返した（ADR-0010）
      groupMentions: yield* notFromGitHubApp((yield* Effect.forEach(groups, (group) => within(`<!subteam^${group.id}>`).pipe(Effect.map((matches) => matches.filter((match) => mentionsGroup(match.text, group.id)))))).flat()),
      dms: yield* within("to:me"),
      mine: yield* within("from:me"),
      threads: yield* within("is:thread"),
    };

    const previous = cursor?.conversations ?? {};
    const firstRunFrom = cursor === null ? seconds(FIRST_RUN_DAYS) : Number.NEGATIVE_INFINITY;
    const windowFrom = seconds(LOOKBACK_DAYS);
    const next: Record<string, { fingerprint: string; lastTs: string }> = {};
    // 検索のページの上限で今回出なかっただけの会話を、次の回に新しく届いたと取り違えないよう、窓の中のものは覚えたままにする
    for (const [id, entry] of Object.entries(previous)) if (Number(entry.lastTs) >= windowFrom) next[id] = entry;

    const names = new Map<string, string>();
    const lookUp = Effect.fnUntraced(function* (userId: string) {
      if (names.has(userId)) return;
      // 名前は見せ方だけに使うので、見られない人は ID のままにする（回数の上限は、取り込みの失敗として返す）
      const name = yield* client.userName(userId).pipe(Effect.catchTag("SlackRequestError", () => Effect.succeed(Option.none<string>())));
      if (Option.isSome(name)) names.set(userId, name.value);
    });

    const changes: ObservedChange[] = [];
    for (const conversation of conversationsFrom(me.userId, sources, savedKeys)) {
      const id = `inbox:${conversation.key}`;
      if (conversation.state === "To-do・Saved にした" && previous[id] === undefined) continue;
      const fingerprint = fingerprintOf(conversation);
      next[id] = { fingerprint, lastTs: lastTsOf(conversation) };
      if (previous[id]?.fingerprint === fingerprint || Number(lastTsOf(conversation)) < firstRunFrom) continue;
      for (const message of conversation.messages) {
        if (message.user !== undefined && !message.mine) yield* lookUp(message.user);
        for (const mentioned of mentionedIds(message.text)) yield* lookUp(mentioned);
      }
      changes.push({ kind: "upserted", item: slackConversationObserved(origin, workspace, conversation, names) });
    }
    return { changes, nextCursor: { conversations: next } satisfies InboxCursor };
  });

const CanvasCursor = Schema.Struct({ checkedAt: Schema.String, updated: Schema.Record(Schema.String, Schema.Number) });
type CanvasCursor = typeof CanvasCursor.Type;
// 一覧を見直す間隔。取り込みの間隔（1 分）ごとに数十ページを取り直すと、Slack の回数の上限を使い切るため
const CANVAS_CHECK_MINUTES = 60;
// 議事録は長いので、ほかの事実より多く持つ（To-do の手がかりにするのは、決めたこと・やることの段落のため）
const CANVAS_BODY_CHARS = 4000;
const CANVAS_MAX_PAGES = 10;
const isoOf = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000));

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
/** canvas の HTML を、行を保った文字にする（段落・見出し・項目・改行で行を分け、タグを外して文字参照を戻す） */
export const canvasText = (html: string) =>
  html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|h[1-6]|li|div|tr|blockquote|pre)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_match, name: string) => ENTITIES[name] ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");

/** canvas 1 つを、Source を知らない事実の形にする。種類と huddle の時刻は、API の項目からアプリが書く（題と本文は外の人が書いたもの） */
export function slackCanvasObserved(origin: string, canvas: SlackCanvas, body: string): Observed {
  return {
    externalId: `canvas:${canvas.id}`,
    uri: `${origin}/canvases/${canvas.id}`,
    url: canvas.permalink === "" ? null : canvas.permalink,
    stream: SLACK_CANVAS_STREAM,
    snapshot: {
      title: canvas.title === "" ? "Slack の canvas" : canvas.title,
      author: null,
      fact: {
        trusted: [
          { key: "種類", value: canvas.huddle === null ? "Slack の canvas" : "huddle の議事録" },
          ...(canvas.huddle === null ? [] : [{ key: "huddle の時刻", value: `${isoOf(canvas.huddle.start)} 〜 ${isoOf(canvas.huddle.end)}` }]),
        ],
        body: body.slice(0, CANVAS_BODY_CHARS),
      },
      sourceUpdatedAt: isoOf(canvas.updated),
    },
  };
}

/**
 * 自分が入っている会話に共有された canvas（huddle の議事録を含む）を取り、更新されたものを事実として届ける（ADR-0010 の追記）。
 * 一覧の見直しは 1 時間に 1 回。直近 14 日に作られたものを見て、最初の取り込みでは直近 3 日に更新されたものだけを届ける。窓から外れたものは消えたにしない
 */
export const fetchSlackCanvas = (origin: string, cursor: CanvasCursor | null) =>
  Effect.gen(function* () {
    const client = yield* SlackClient;
    const now = yield* DateTime.now;
    const nowSeconds = DateTime.toEpochMillis(now) / 1000;
    if (cursor !== null && nowSeconds - DateTime.toEpochMillis(DateTime.makeUnsafe(cursor.checkedAt)) / 1000 < CANVAS_CHECK_MINUTES * 60) {
      return { changes: [] as ObservedChange[], nextCursor: cursor };
    }
    const windowFrom = nowSeconds - LOOKBACK_DAYS * 86400;
    const firstRunFrom = cursor === null ? nowSeconds - FIRST_RUN_DAYS * 86400 : Number.NEGATIVE_INFINITY;
    const mine = yield* client.myConversationIds;
    // 共有チャンネルの canvas は、どのワークスペースから探しても出るので、ID で 1 つにまとめる
    const files = new Map<string, SlackCanvas>();
    for (const teamId of yield* client.canvasTeams) {
      for (let page = 1; page <= CANVAS_MAX_PAGES; page++) {
        const result = yield* client.canvases({ tsFrom: Math.floor(windowFrom), page, teamId });
        for (const file of result.files) if (!files.has(file.id)) files.set(file.id, file);
        if (page >= result.pages) break;
      }
    }
    const previous = cursor?.updated ?? {};
    const updated: Record<string, number> = {};
    // 窓から外れたものも覚えておく（また一覧に出たときに、新しく届いたと取り違えないため）
    for (const [id, at] of Object.entries(previous)) if (at >= windowFrom) updated[id] = at;
    const changes: ObservedChange[] = [];
    for (const canvas of files.values()) {
      if (!canvas.conversations.some((id) => mine.has(id))) continue;
      updated[canvas.id] = canvas.updated;
      if (previous[canvas.id] === canvas.updated || canvas.updated < firstRunFrom) continue;
      const html = canvas.downloadUrl === null ? Option.none<string>() : yield* client.canvasContent(canvas.downloadUrl);
      changes.push({ kind: "upserted", item: slackCanvasObserved(origin, canvas, Option.match(html, { onNone: () => "", onSome: canvasText })) });
    }
    return { changes, nextCursor: { checkedAt: DateTime.formatIso(now), updated } satisfies CanvasCursor };
  });

const decodeOption = <A>(schema: Schema.Codec<A, unknown>) => Schema.decodeUnknownOption(schema as Schema.Codec<A, unknown>);

/** To-do・Saved のカーソル（null: まだ一度も取り込んでいない・none: 読めない） */
const savedCursorOf = (cursor: unknown): Option.Option<SlackSavedCursor | null> => {
  if (cursor === null) return Option.some(null);
  const bare = decodeOption(SlackSavedCursorSchema)(cursor);
  return Option.isSome(bare) ? bare : Option.map(decodeOption(CombinedCursor)(cursor), (combined) => combined.saved);
};
const inboxCursorOf = (cursor: unknown): Option.Option<InboxCursor | null> => {
  if (cursor === null) return Option.some(null);
  const bare = decodeOption(InboxCursor)(cursor);
  return Option.isSome(bare) ? bare : Option.map(decodeOption(CombinedCursor)(cursor), (combined) => combined.inbox);
};

/**
 * Slack の 1 つの種類（To-do・Saved / メンション・DM・返信）を取る。種類ごとに別のカーソルで取るので、片方の失敗がもう片方を止めない（sync.spec: アカウント×種類ごとに 1 つ）。
 * others: 同じアカウントのほかの種類のカーソル。To-do・Saved にしたメッセージの会話は、To-do・Saved の側の最後に取り込めた状態で見分けて、メンション・DM・返信の事実と重ねない
 */
export const fetchSlack = (origin: string, workspace: string, stream: string, cursor: unknown, others: ReadonlyMap<string, unknown>) =>
  Effect.gen(function* () {
    if (stream === SLACK_CANVAS_STREAM) {
      const previous = cursor === null ? Option.some(null) : decodeOption(CanvasCursor)(cursor);
      if (Option.isNone(previous)) return yield* new SlackCursorUnreadableError();
      const canvases = yield* fetchSlackCanvas(origin, previous.value);
      return { changes: canvases.changes, nextCursor: canvases.nextCursor as unknown };
    }
    if (stream === SLACK_SAVED_STREAM) {
      const previous = savedCursorOf(cursor);
      if (Option.isNone(previous)) return yield* new SlackCursorUnreadableError();
      const saved = yield* fetchSlackSaved(origin, workspace, previous.value);
      return { changes: saved.changes, nextCursor: saved.nextCursor as unknown };
    }
    const previous = inboxCursorOf(cursor);
    if (stream !== SLACK_INBOX_STREAM || Option.isNone(previous)) return yield* new SlackCursorUnreadableError();
    // To-do・Saved がまだ一度も取り込めていなければ重ねる相手が分からないので、重ねないとはせずに届ける（To-do・Saved が取り込めたら、その会話の状態が「To-do・Saved にした」に変わる）
    const savedState = Option.getOrNull(Option.flatMap(Option.fromNullishOr(others.get(SLACK_SAVED_STREAM)), (other) => Option.flatMap(savedCursorOf(other), Option.fromNullishOr)));
    const inbox = yield* fetchSlackInbox(origin, workspace, previous.value, new Set(Object.keys(savedState?.fingerprints ?? {})));
    return { changes: inbox.changes, nextCursor: inbox.nextCursor as unknown };
  });
