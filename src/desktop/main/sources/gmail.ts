import { Effect, Option, Schema } from "effect";
import { GmailClient, type GmailClientError, type GmailThreadMessage } from "../../../sources/gmail/gmail-client.js";
import { senderNameOf } from "../../../sources/gmail/gmail-mailbox.js";
import type { Observed, ObservedChange } from "../ingest/ingestor.js";

// 取り込む受信トレイのメールの数の上限（gws を呼ぶ回数と、1 回の取り込みにかかる時間を抑える）
const MAX_PAGES = 3;
// 本文は判定と Task の材料に足りるだけ持つ（長いメールの全文は持たない）
const BODY_CHARS = 2000;

/**
 * 前の回に受信トレイにあったメールと、そのスレッド（変わっていないスレッドを取り直さないため）と、そのときの履歴の位置。
 * メールの組だけで見比べない理由: 自分の返信（SENT だけで INBOX が付かない）や既読はメールの組を変えないので、履歴から拾う
 */
const Cursor = Schema.Struct({ messages: Schema.Record(Schema.String, Schema.String), historyId: Schema.optional(Schema.String) });

/** gws のログイン先が、アカウントのメールアドレスと違う（別の受信トレイを、このアカウントの事実として取り込まない） */
export class GmailAccountChangedError extends Schema.TaggedError<GmailAccountChangedError>()("GmailAccountChangedError", {}) {}

/** 保存したカーソルが今の形で読めない。なかったものとして取り直すと、前の回にあったスレッドが外れたことを取りこぼすので、取り込みにカーソルを捨てさせる */
export class GmailCursorUnreadableError extends Schema.TaggedError<GmailCursorUnreadableError>()("GmailCursorUnreadableError", {}) {}

/** スレッド 1 つを、Source を知らない事実の形にする */
export function gmailThreadObserved(origin: string, threadId: string, messages: ReadonlyArray<GmailThreadMessage>): Observed {
  const first = messages[0];
  const last = messages.at(-1);
  return {
    externalId: threadId,
    uri: `${origin}/thread/${threadId}`,
    url: `https://mail.google.com/mail/u/0/#inbox/${threadId}`,
    stream: "受信トレイ",
    snapshot: {
      title: first?.headers.subject ?? "（件名なし）",
      author: first === undefined ? null : senderNameOf(first.headers),
      fact: {
        trusted: [
          { key: "種類", value: "メールのスレッド" },
          { key: "状態", value: "受信トレイにある" },
          { key: "やりとり", value: `${messages.length} 通` },
          // 差出人の名前も From のアドレスも送り主が自由に書けるので、アプリが書く行には入れない（本文の側にだけ置く）。
          // 自分が書いたかは、Gmail が自分の送ったメールに付ける SENT のラベルで決める
          { key: "最後に書いたのは", value: last === undefined ? "なし" : last.labelIds.includes("SENT") ? "あなた" : "ほかの人" },
          { key: "未読", value: messages.some((m) => m.labelIds.includes("UNREAD")) ? "あり" : "なし" },
        ],
        // 新しいメールほど今の状況を表すので、後ろから詰めて上限で切る
        body: messages.map((m) => `${senderNameOf(m.headers)}: ${m.text}`).reverse().join("\n---\n").slice(0, BODY_CHARS),
      },
      sourceUpdatedAt: last === undefined ? null : new Date(last.receivedAt).toISOString(),
    },
  };
}

/** 受信トレイの今の姿を前の回と比べて、届いた・変わった・外れたスレッドを変化にする */
export const fetchGmail = (origin: string, email: string, cursor: unknown): Effect.Effect<{ changes: ReadonlyArray<ObservedChange>; nextCursor: unknown }, GmailClientError | GmailAccountChangedError | GmailCursorUnreadableError, GmailClient> =>
  Effect.gen(function* () {
    const client = yield* GmailClient;
    if ((yield* client.emailAddress).toLowerCase() !== email.toLowerCase()) return yield* new GmailAccountChangedError();
    const decoded = Schema.decodeUnknownOption(Cursor)(cursor);
    if (cursor !== null && Option.isNone(decoded)) return yield* new GmailCursorUnreadableError();
    const previous: Record<string, string> = Option.match(decoded, { onNone: () => ({}), onSome: (c) => c.messages });
    // 一覧より先に履歴の位置を読む（一覧を取っている間の変化を、次の回に拾うため）
    const historyId = yield* client.historyId;
    const threadOfMessage = new Map(Object.entries(previous));
    const threadOf = (id: string) =>
      Effect.gen(function* () {
        const known = threadOfMessage.get(id);
        if (known !== undefined) return Option.some(known);
        const message = yield* client.message(id);
        if (Option.isSome(message)) threadOfMessage.set(id, message.value.threadId);
        return Option.map(message, (m) => m.threadId);
      });
    // none なら、どのスレッドが変わったか分からないので、受信トレイのスレッドをすべて取り直す
    let touched = Option.none<Set<string>>();
    const since = Option.flatMap(decoded, (c) => Option.fromUndefinedOr(c.historyId));
    if (Option.isSome(since)) {
      const history = yield* client.history(since.value).pipe(
        Effect.map(Option.some),
        Effect.catchTag("GmailHistoryExpiredError", () => Effect.succeedNone),
      );
      if (Option.isSome(history)) {
        const threads = new Set<string>();
        for (const id of new Set([...history.value.added, ...history.value.labelsChanged, ...history.value.deleted])) {
          const threadId = yield* threadOf(id);
          if (Option.isSome(threadId)) threads.add(threadId.value);
        }
        touched = Option.some(threads);
      }
    }

    const ids: string[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const listed = yield* client.listMessages("in:inbox", pageToken);
      ids.push(...listed.ids);
      pageToken = listed.nextPageToken;
      if (pageToken === undefined) break;
    }
    // 上限で打ち切ったときは、窓の外のスレッドが受信トレイから外れたのか、押し出されただけなのかを見分けられない
    const truncated = pageToken !== undefined;
    const messages: Record<string, string> = {};
    for (const id of ids) {
      const threadId = yield* threadOf(id);
      if (Option.isSome(threadId)) messages[id] = threadId.value;
    }
    const threadsOf = (map: Record<string, string>) => {
      const byThread = new Map<string, string[]>();
      for (const [id, threadId] of Object.entries(map)) byThread.set(threadId, [...(byThread.get(threadId) ?? []), id].sort());
      return byThread;
    };
    const before = threadsOf(previous);
    const now = threadsOf(messages);
    const changes: ObservedChange[] = [];
    for (const [threadId, current] of now) {
      const prior = before.get(threadId);
      const sameMessages =
        prior !== undefined && (JSON.stringify(prior) === JSON.stringify(current) || (truncated && current.every((id) => prior.includes(id))));
      const untouched = Option.isSome(touched) && !touched.value.has(threadId);
      if (sameMessages && untouched) continue;
      changes.push({ kind: "upserted", item: gmailThreadObserved(origin, threadId, yield* client.thread(threadId)) });
    }
    for (const [threadId, prior] of before) {
      if (now.has(threadId)) continue;
      if (!truncated) {
        changes.push({ kind: "removed", externalId: threadId });
        continue;
      }
      // 窓の外に押し出されたスレッドは前の姿のまま持っておき、窓に収まる回に外れたかを確かめる
      for (const id of prior) messages[id] = threadId;
    }
    return { changes, nextCursor: { messages, historyId } as unknown };
  });
