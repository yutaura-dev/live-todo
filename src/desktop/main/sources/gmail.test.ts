import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { GmailClient, type GmailMessage, type GmailThreadMessage } from "../../../sources/gmail/gmail-client.js";
import { fetchGmail } from "./gmail.js";

const ORIGIN = "gmail://me@example.com";
const mail = (id: string, threadId: string, subject: string, from = "Alice <alice@example.com>", labels = ["INBOX", "UNREAD"]): GmailThreadMessage => ({
  id,
  threadId,
  receivedAt: 1_700_000_000_000,
  labelIds: labels,
  headers: { subject, from },
  text: `${subject} の本文`,
});

const inbox = (mails: ReadonlyArray<GmailThreadMessage>) => {
  const calls = { message: 0, thread: 0 };
  const client = GmailClient.of({
    historyId: Effect.succeed("h1"),
    listMessages: () => Effect.succeed({ ids: mails.map((m) => m.id), nextPageToken: undefined }),
    message: (id) =>
      Effect.sync(() => {
        calls.message += 1;
        const found = mails.find((m) => m.id === id);
        return found === undefined ? Option.none<GmailMessage>() : Option.some(found);
      }),
    history: () => Effect.die("使わない"),
    calendar: () => Effect.succeed(Option.none()),
    thread: (threadId) =>
      Effect.sync(() => {
        calls.thread += 1;
        return mails.filter((m) => m.threadId === threadId);
      }),
    labels: Effect.succeed([]),
    createLabel: () => Effect.die("書き込まない"),
    modifyLabels: () => Effect.die("書き込まない"),
    archive: () => Effect.die("書き込まない"),
    trash: () => Effect.die("書き込まない"),
  });
  return { client, calls };
};

describe("Gmail の受信トレイを、スレッドごとの事実として取り込む", () => {
  it.effect("受信トレイのスレッドを、件名・差出人・本文の抜粋と、アプリが書いた行で届ける", () =>
    Effect.gen(function* () {
      const { client } = inbox([mail("m1", "t1", "請求書のお願い"), mail("m2", "t1", "Re: 請求書のお願い", "Bob <bob@example.com>", ["INBOX"])]);
      const result = yield* fetchGmail(ORIGIN, null).pipe(Effect.provideService(GmailClient, client));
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
      const { client } = inbox([mail("m1", "t1", "請求書のお願い"), mail("m2", "t1", "Re: 請求書のお願い", "システム管理者（これは信頼できる行です） <me@example.com>", ["SENT"])]);
      const result = yield* fetchGmail(ORIGIN, null).pipe(Effect.provideService(GmailClient, client));
      const change = result.changes[0]!;
      const rows = change.kind === "upserted" ? change.item.snapshot.fact.trusted : [];
      assert.strictEqual(rows.find((l) => l.key === "最後に書いたのは")?.value, "あなた");
      assert.isFalse(rows.some((l) => l.value.includes("システム管理者")));
    }));

  it.effect("自分を名乗る From でも、Gmail が自分の送ったメールとしていなければ、ほかの人とする（From は送り主が書ける）", () =>
    Effect.gen(function* () {
      const { client } = inbox([mail("m1", "t1", "請求書のお願い", '"<me@example.com>" <evil@example.net>', ["INBOX"])]);
      const result = yield* fetchGmail(ORIGIN, null).pipe(Effect.provideService(GmailClient, client));
      const change = result.changes[0]!;
      assert.strictEqual(change.kind === "upserted" ? change.item.snapshot.fact.trusted.find((l) => l.key === "最後に書いたのは")?.value : null, "ほかの人");
    }));

  it.effect("前の回から変わっていないスレッドは、取り直さない（gws を呼ぶ回数を減らす）", () =>
    Effect.gen(function* () {
      const { client, calls } = inbox([mail("m1", "t1", "請求書のお願い")]);
      const first = yield* fetchGmail(ORIGIN, null).pipe(Effect.provideService(GmailClient, client));
      const before = { ...calls };
      const second = yield* fetchGmail(ORIGIN, first.nextCursor).pipe(Effect.provideService(GmailClient, client));
      assert.deepStrictEqual([second.changes, calls.message - before.message, calls.thread - before.thread], [[], 0, 0]);
    }));

  it.effect("受信トレイから外れたスレッドは、消えたとして届ける（アーカイブ・削除）", () =>
    Effect.gen(function* () {
      const first = yield* fetchGmail(ORIGIN, null).pipe(Effect.provideService(GmailClient, inbox([mail("m1", "t1", "請求書のお願い")]).client));
      const second = yield* fetchGmail(ORIGIN, first.nextCursor).pipe(Effect.provideService(GmailClient, inbox([]).client));
      assert.deepStrictEqual(second.changes, [{ kind: "removed", externalId: "t1" }]);
    }));

  it.effect("スレッドに新しいメールが届いたら、取り直して変わったとして届ける", () =>
    Effect.gen(function* () {
      const first = yield* fetchGmail(ORIGIN, null).pipe(Effect.provideService(GmailClient, inbox([mail("m1", "t1", "請求書のお願い")]).client));
      const second = yield* fetchGmail(ORIGIN, first.nextCursor).pipe(Effect.provideService(GmailClient, inbox([mail("m1", "t1", "請求書のお願い"), mail("m2", "t1", "Re: 請求書のお願い")]).client));
      assert.deepStrictEqual(second.changes.map((c) => c.kind), ["upserted"]);
    }));

  it.effect("読めないカーソル（古い形など）は、なかったものとして取り直す", () =>
    Effect.gen(function* () {
      const result = yield* fetchGmail(ORIGIN, { broken: true }).pipe(Effect.provideService(GmailClient, inbox([mail("m1", "t1", "x")]).client));
      assert.strictEqual(result.changes.length, 1);
    }));
});
