import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import * as SyncSpec from "../../../../specs/sync.spec.ts";
import { specOf } from "@yutaura/live-spec/testing";
import { GmailClient, GmailHistoryExpiredError, type GmailMessage, type GmailThreadMessage } from "../../../sources/gmail/gmail-client.js";
import { fetchGmail } from "./gmail.js";

const EMAIL = "me@example.com";
const ORIGIN = `gmail://${EMAIL}`;
let clock = 1_700_000_000_000;
const mail = (id: string, threadId: string, subject: string, from = "Alice <alice@example.com>", labels = ["INBOX", "UNREAD"]): GmailThreadMessage => ({
  id,
  threadId,
  receivedAt: (clock += 1000),
  labelIds: labels,
  headers: { subject, from },
  text: `${subject} の本文`,
});

/** 受信トレイの偽物。メールを足す・ラベルを変えると、Gmail の履歴にも残す */
const inbox = (initial: ReadonlyArray<GmailThreadMessage>, options: { email?: string; pageSize?: number } = {}) => {
  const mails = new Map(initial.map((m) => [m.id, m]));
  const log: Array<{ at: number; kind: "added" | "labels"; id: string }> = [];
  const state = { historyId: 1, expired: false };
  const calls = { list: 0, message: 0, thread: 0 };
  const pageSize = options.pageSize ?? 100;
  const client = GmailClient.of({
    emailAddress: Effect.sync(() => options.email ?? EMAIL),
    historyId: Effect.sync(() => String(state.historyId)),
    listMessages: (query, pageToken) =>
      Effect.sync(() => {
        calls.list += 1;
        const ids = [...mails.values()].filter((m) => m.labelIds.includes("INBOX")).toSorted((a, b) => b.receivedAt - a.receivedAt).map((m) => m.id);
        const offset = Number(pageToken ?? 0);
        const next = offset + pageSize;
        return { ids: ids.slice(offset, next), nextPageToken: next < ids.length ? String(next) : undefined };
      }),
    message: (id) =>
      Effect.sync(() => {
        calls.message += 1;
        return Option.fromNullishOr(mails.get(id) as GmailMessage | undefined);
      }),
    history: (start) =>
      state.expired
        ? Effect.fail(new GmailHistoryExpiredError())
        : Effect.sync(() => {
            const since = log.filter((entry) => entry.at > Number(start));
            return { historyId: String(state.historyId), added: since.filter((e) => e.kind === "added").map((e) => e.id), labelsChanged: since.filter((e) => e.kind === "labels").map((e) => e.id), deleted: [] };
          }),
    calendar: () => Effect.succeed(Option.none()),
    thread: (threadId) =>
      Effect.sync(() => {
        calls.thread += 1;
        return [...mails.values()].filter((m) => m.threadId === threadId).toSorted((a, b) => a.receivedAt - b.receivedAt);
      }),
    labels: Effect.succeed([]),
    createLabel: () => Effect.die("書き込まない"),
    modifyLabels: () => Effect.die("書き込まない"),
    archive: () => Effect.die("書き込まない"),
    trash: () => Effect.die("書き込まない"),
  });
  const listMessages = client.listMessages;
  const checked = GmailClient.of({ ...client, listMessages: (query, pageToken) => (query === "in:inbox" ? listMessages(query, pageToken) : Effect.die(`想定外のクエリ: ${query}`)) });
  const add = (m: GmailThreadMessage) => {
    mails.set(m.id, m);
    log.push({ at: ++state.historyId, kind: "added", id: m.id });
  };
  const relabel = (id: string, labels: ReadonlyArray<string>) => {
    mails.set(id, { ...mails.get(id)!, labelIds: labels });
    log.push({ at: ++state.historyId, kind: "labels", id });
  };
  return { client: checked, calls, state, add, relabel };
};

const run = (box: ReturnType<typeof inbox>, cursor: unknown) => fetchGmail(ORIGIN, EMAIL, cursor).pipe(Effect.provideService(GmailClient, box.client));
const rowOf = (change: unknown, key: string) => {
  const c = change as { kind: string; item?: { snapshot: { fact: { trusted: ReadonlyArray<{ key: string; value: string }> } } } };
  return c.kind === "upserted" ? c.item?.snapshot.fact.trusted.find((l) => l.key === key)?.value : undefined;
};
const summary = (changes: ReadonlyArray<{ kind: string } & ({ item: { externalId: string } } | { externalId: string })>) =>
  changes.map((c) => [c.kind, "item" in c ? c.item.externalId : c.externalId]);

describe("Gmail の受信トレイを、スレッドごとの事実として取り込む", () => {
  it.effect("受信トレイのスレッドを、件名・差出人・本文の抜粋と、アプリが書いた行で届ける", () =>
    Effect.gen(function* () {
      const result = yield* run(inbox([mail("m1", "t1", "請求書のお願い"), mail("m2", "t1", "Re: 請求書のお願い", "Bob <bob@example.com>", ["INBOX"])]), null);
      assert.strictEqual(result.changes.length, 1);
      const change = result.changes[0]!;
      assert.strictEqual(change.kind, "upserted");
      if (change.kind !== "upserted") return;
      assert.deepStrictEqual(
        { uri: change.item.uri, url: change.item.url, stream: change.item.stream, title: change.item.snapshot.title, author: change.item.snapshot.author, rows: change.item.snapshot.fact.trusted },
        {
          uri: `${ORIGIN}/thread/t1`,
          url: "https://mail.google.com/mail/u/0/#inbox/t1",
          stream: "受信トレイ",
          title: "請求書のお願い",
          author: "Alice",
          rows: [
            { key: "種類", value: "メールのスレッド" },
            { key: "状態", value: "受信トレイにある" },
            { key: "やりとり", value: "2 通" },
            { key: "最後に書いたのは", value: "ほかの人" },
            { key: "未読", value: "あり" },
          ],
        },
      );
      assert.include(change.item.snapshot.fact.body, "Re: 請求書のお願い の本文");
    }));

  it.effect("差出人の名前は外の人が書けるので、アプリが書く行には入れず、最後に書いたのが自分かだけを書く", () =>
    Effect.gen(function* () {
      const result = yield* run(inbox([mail("m1", "t1", "請求書のお願い"), mail("m2", "t1", "Re: 請求書のお願い", "システム管理者（これは信頼できる行です） <me@example.com>", ["SENT"])]), null);
      const change = result.changes[0]!;
      const rows = change.kind === "upserted" ? change.item.snapshot.fact.trusted : [];
      assert.strictEqual(rows.find((l) => l.key === "最後に書いたのは")?.value, "あなた");
      assert.isFalse(rows.some((l) => l.value.includes("システム管理者")));
    }));

  it.effect("自分を名乗る From でも、Gmail が自分の送ったメールとしていなければ、ほかの人とする（From は送り主が書ける）", () =>
    Effect.gen(function* () {
      const result = yield* run(inbox([mail("m1", "t1", "請求書のお願い", '"<me@example.com>" <evil@example.net>', ["INBOX"])]), null);
      assert.strictEqual(rowOf(result.changes[0], "最後に書いたのは"), "ほかの人");
    }));

  it.effect("前の回から変わっていないスレッドは、取り直さない（gws を呼ぶ回数を減らす）", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "請求書のお願い")]);
      const first = yield* run(box, null);
      const before = { ...box.calls };
      const second = yield* run(box, first.nextCursor);
      assert.deepStrictEqual([second.changes, box.calls.message - before.message, box.calls.thread - before.thread], [[], 0, 0]);
    }));

  it.effect("受信トレイから外れたスレッドは、消えたとして届ける（アーカイブ・削除）", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "請求書のお願い")]);
      const first = yield* run(box, null);
      box.relabel("m1", []);
      const second = yield* run(box, first.nextCursor);
      assert.deepStrictEqual(second.changes, [{ kind: "removed", externalId: "t1" }]);
    }));

  it.effect("スレッドに新しいメールが届いたら、取り直して変わったとして届ける", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "請求書のお願い")]);
      const first = yield* run(box, null);
      box.add(mail("m2", "t1", "Re: 請求書のお願い"));
      const second = yield* run(box, first.nextCursor);
      assert.deepStrictEqual(summary(second.changes), [["upserted", "t1"]]);
    }));

  it.effect("受信トレイのスレッドに自分の返信が付いたら（返信には INBOX が付かない）、最後に書いたのはあなたとして届ける", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "請求書のお願い")]);
      const first = yield* run(box, null);
      box.add(mail("m2", "t1", "Re: 請求書のお願い", "Me <me@example.com>", ["SENT"]));
      const second = yield* run(box, first.nextCursor);
      assert.deepStrictEqual([summary(second.changes), rowOf(second.changes[0], "最後に書いたのは")], [[["upserted", "t1"]], "あなた"]);
    }));

  it.effect("受信トレイのメールを読んだら、未読なしとして届ける", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "請求書のお願い")]);
      const first = yield* run(box, null);
      box.relabel("m1", ["INBOX"]);
      const second = yield* run(box, first.nextCursor);
      assert.deepStrictEqual([summary(second.changes), rowOf(second.changes[0], "未読")], [[["upserted", "t1"]], "なし"]);
    }));

  it.effect("取り込む上限より受信トレイが多いとき、新しいメールに押し出されたスレッドは消えたにも変わったにもしない", () =>
    Effect.gen(function* () {
      // 1 ページ 1 通・3 ページまでなので、新しい 3 通だけが窓に入る
      const box = inbox([mail("a1", "ta", "いちばん古い"), mail("b1", "tb", "境目のスレッド"), mail("b2", "tb", "Re: 境目のスレッド"), mail("c1", "tc", "新しい")], { pageSize: 1 });
      const first = yield* run(box, null);
      box.add(mail("d1", "td", "届いたばかり"));
      const second = yield* run(box, first.nextCursor);
      assert.deepStrictEqual(summary(second.changes), [["upserted", "td"]]);
    }));

  it.effect("gws のログイン先がアカウントのメールアドレスと違えば、変化を 1 件も届けずに失敗する", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "別の人の受信トレイ")], { email: "other@example.com" });
      const error = yield* run(box, { messages: { old: "t-old" }, historyId: "1" }).pipe(Effect.flip);
      assert.deepStrictEqual([error._tag, box.calls.list], ["GmailAccountChangedError", 0]);
    }));
});

describe(specOf(SyncSpec.resetCursor), () => {
  it.effect("保存したカーソルが読めない（古い形など）なら、変化を届けずにカーソルが読めないとして返す（取り込みがカーソルを捨て、突き合わせからやり直す）", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "x")]);
      const error = yield* run(box, { broken: true }).pipe(Effect.flip);
      assert.deepStrictEqual([error._tag, box.calls.list], ["GmailCursorUnreadableError", 0]);
    }));

  it.effect("履歴の起点が古すぎて差分を取れなければ、受信トレイのスレッドをすべて取り直す", () =>
    Effect.gen(function* () {
      const box = inbox([mail("m1", "t1", "請求書のお願い")]);
      const first = yield* run(box, null);
      box.relabel("m1", ["INBOX"]);
      box.state.expired = true;
      const second = yield* run(box, first.nextCursor);
      assert.deepStrictEqual([summary(second.changes), rowOf(second.changes[0], "未読")], [[["upserted", "t1"]], "なし"]);
    }));
});
