import { Effect, Option, Schema } from "effect";
import { GmailClient, type GmailThreadMessage } from "../../../sources/gmail/gmail-client.js";
import { senderNameOf } from "../../../sources/gmail/gmail-mailbox.js";
import type { Observed, ObservedChange } from "../ingest/ingestor.js";

// 取り込む受信トレイのメールの数の上限（gws を呼ぶ回数と、1 回の取り込みにかかる時間を抑える）
const MAX_PAGES = 3;
// 本文は判定と Task の材料に足りるだけ持つ（長いメールの全文は持たない）
const BODY_CHARS = 2000;

/** 前の回に受信トレイにあったメールと、そのスレッド（変わっていないスレッドを取り直さないため） */
const Cursor = Schema.Struct({ messages: Schema.Record(Schema.String, Schema.String) });

const addressOf = (from: string | undefined) => (/<([^>]+)>/.exec(from ?? "")?.[1] ?? from ?? "").trim().toLowerCase();

/** スレッド 1 つを、Source を知らない事実の形にする */
export function gmailThreadObserved(origin: string, threadId: string, messages: ReadonlyArray<GmailThreadMessage>): Observed {
  const first = messages[0];
  const last = messages.at(-1);
  const self = origin.replace(/^gmail:\/\//, "").toLowerCase();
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
          // 差出人の名前は外の人が自由に書けるので、アプリが書く行には入れない（本文の側にだけ置く）。行には、アドレスと比べてアプリが決めた値だけを書く
          { key: "最後に書いたのは", value: last === undefined ? "なし" : addressOf(last.headers.from) === self ? "あなた" : "ほかの人" },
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
export const fetchGmail = (origin: string, cursor: unknown) =>
  Effect.gen(function* () {
    const client = yield* GmailClient;
    const previous = Option.match(Schema.decodeUnknownOption(Cursor)(cursor), { onNone: () => ({}) as Record<string, string>, onSome: (c) => c.messages });
    const ids: string[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const listed = yield* client.listMessages("in:inbox", pageToken);
      ids.push(...listed.ids);
      pageToken = listed.nextPageToken;
      if (pageToken === undefined) break;
    }
    const messages: Record<string, string> = {};
    for (const id of ids) {
      const known = previous[id];
      if (known !== undefined) {
        messages[id] = known;
        continue;
      }
      const message = yield* client.message(id);
      if (Option.isSome(message)) messages[id] = message.value.threadId;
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
      if (JSON.stringify(before.get(threadId)) === JSON.stringify(current)) continue;
      changes.push({ kind: "upserted", item: gmailThreadObserved(origin, threadId, yield* client.thread(threadId)) });
    }
    for (const threadId of before.keys()) if (!now.has(threadId)) changes.push({ kind: "removed", externalId: threadId });
    return { changes, nextCursor: { messages } as unknown };
  });
