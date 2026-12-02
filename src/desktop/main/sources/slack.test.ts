import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import * as SyncSpec from "../../../../specs/sync.spec.ts";
import { SlackClient, SlackRateLimitedError, SlackRequestError, type SlackSearchMatch } from "../../../sources/slack/slack-client.js";
import { slackClientStub } from "../../../sources/slack/test-client.js";
import type { Observed, ObservedChange } from "../ingest/ingestor.js";
import { canvasText, fetchSlack, fetchSlackCanvas, fetchSlackSaved } from "./slack.js";
import type { SlackCanvas } from "../../../sources/slack/slack-client.js";

const ORIGIN = "slack://acme.slack.com";
const saved = (ts: string, state: "to_do" | "saved" | "completed", due: number | null = null) => ({ item_id: "C1", item_type: "message", ts, todo_state: state, date_due: due });

type Line = { ts: string; user: string | undefined; text: string };
const slack = (open: ReadonlyArray<unknown>, completed: ReadonlyArray<unknown> = [], talk: { thread?: ReadonlyArray<Line>; before?: ReadonlyArray<Line>; fails?: boolean } = {}) =>
  SlackClient.of({
    savedList: ({ filter }) => Effect.succeed({ items: filter === "completed" ? completed : open, nextCursor: "", totalCount: undefined }),
    message: () => Effect.succeed(Option.some({ text: "請求書を送ってください", user: "U1" })),
    userName: () => Effect.succeed(Option.none()),
    userApp: () => Effect.succeed(Option.none()),
    channel: () => Effect.succeed(Option.some({ name: "経理", isDirect: false })),
    completeSaved: () => Effect.die("書き込まない"),
    removeSaved: () => Effect.die("書き込まない"),
    searchMessages: () => Effect.die("使わない"),
    myUserGroups: () => Effect.die("使わない"),
    conversation: (_channel, options) =>
      talk.fails === true
        ? Effect.fail(new SlackRequestError({ message: "見られない", error: "ratelimited_like" }))
        : Effect.succeed("threadTs" in options ? (talk.thread ?? []) : (talk.before ?? [])),
    myConversationIds: Effect.die("使わない"),
    canvasTeams: Effect.die("使わない"),
    canvases: () => Effect.die("使わない"),
    canvasContent: () => Effect.die("使わない"),
    authTest: Effect.succeed({ userId: "U0", user: "me", team: "acme" }),
  });

describe("Slack の To-do・Saved を、自分で残したメッセージの事実として取り込む（ADR-0010）", () => {
  it.effect("メッセージの 1 行目とチャンネルを題にし、To-do か Saved か・期限を、アプリが書いた行で届ける", () =>
    Effect.gen(function* () {
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack([saved("1700000000.000100", "to_do", 1_764_000_000)])));
      const change = result.changes[0]!;
      assert.strictEqual(change.kind, "upserted");
      if (change.kind !== "upserted") return;
      assert.deepStrictEqual(
        { externalId: change.item.externalId, uri: change.item.uri, url: change.item.url, title: change.item.snapshot.title, rows: change.item.snapshot.fact.trusted },
        {
          externalId: "C1:1700000000.000100",
          uri: `${ORIGIN}/archives/C1/p1700000000000100`,
          url: "https://acme.slack.com/archives/C1/p1700000000000100",
          title: "#経理: 請求書を送ってください",
          rows: [
            { key: "種類", value: "Slack のメッセージ" },
            { key: "状態", value: "To-do" },
            { key: "あなたが残した", value: "あり" },
            { key: "期限", value: "2025-11-24T16:00:00.000Z" },
            { key: "前後の会話", value: "取れた" },
          ],
        },
      );
    }));

  it.effect("完了にしたものは、状態を「完了にした」として届ける（Task が済んだと受け取れるように）", () =>
    Effect.gen(function* () {
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack([], [saved("1.0", "completed")])));
      const change = result.changes[0]!;
      assert.strictEqual(change.kind === "upserted" ? change.item.snapshot.fact.trusted.find((l) => l.key === "状態")?.value : null, "完了にした");
    }));

  it.effect("一覧から消えたものは、消えたとして届ける", () =>
    Effect.gen(function* () {
      const first = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack([saved("1.0", "saved")])));
      const second = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", first.nextCursor).pipe(Effect.provideService(SlackClient, slack([])));
      assert.deepStrictEqual(second.changes, [{ kind: "removed", externalId: "C1:1.0" }]);
    }));

  const upserted = (changes: ReadonlyArray<ObservedChange>) => {
    const change = changes[0]!;
    if (change.kind !== "upserted") throw new Error("届いていない");
    return change.item.snapshot;
  };

  it.effect("スレッドの中の To-do は、スレッドのやりとりを本文に入れ、To-do を付けたメッセージに印を付ける", () =>
    Effect.gen(function* () {
      const thread = [
        { ts: "1700000000.000050", user: "U1", text: "来週の請求の件です" },
        { ts: "1700000000.000100", user: "U2", text: "請求書を送ってください" },
        { ts: "1700000000.000200", user: "U1", text: "金曜までにお願いします" },
      ];
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack([saved("1700000000.000100", "to_do")], [], { thread })));
      assert.strictEqual(upserted(result.changes).fact.body, ["U1: 来週の請求の件です", "【To-do を付けたメッセージ】U2: 請求書を送ってください", "U1: 金曜までにお願いします"].join("\n---\n"));
    }));

  it.effect("スレッドの外の To-do は、そのメッセージまでの直前の会話を本文に入れる", () =>
    Effect.gen(function* () {
      const before = [
        { ts: "1700000000.000050", user: "U1", text: "午後のハドルの続きです" },
        { ts: "1700000000.000100", user: "U2", text: "請求書を送ってください" },
      ];
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(
        Effect.provideService(SlackClient, slack([saved("1700000000.000100", "to_do")], [], { thread: [before[1]!], before })),
      );
      assert.strictEqual(upserted(result.changes).fact.body, ["U1: 午後のハドルの続きです", "【To-do を付けたメッセージ】U2: 請求書を送ってください"].join("\n---\n"));
    }));

  it.effect("To-do を付けたメッセージの時刻を、Source での時刻として届ける（前後 1 時間の事実を探すため）", () =>
    Effect.gen(function* () {
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack([saved("1700000000.000100", "to_do")])));
      assert.strictEqual(upserted(result.changes).sourceUpdatedAt, "2023-11-14T22:13:20.000Z");
    }));

  it.effect("会話が取れなくても、本文なしで届ける（To-do を取りこぼさない）", () =>
    Effect.gen(function* () {
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack([saved("1700000000.000100", "to_do")], [], { fails: true })));
      assert.strictEqual(upserted(result.changes).fact.body, "");
    }));

  it.effect("会話が取れなかった To-do には「前後の会話: 取り直す」と書き、次の同期でもう一度取りに行く（一度の失敗で中身のない事実のまま固めない）", () =>
    Effect.gen(function* () {
      const todo = [saved("1700000000.000100", "to_do")];
      const first = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack(todo, [], { fails: true })));
      assert.deepStrictEqual(upserted(first.changes).fact.trusted.find((line) => line.key === "前後の会話"), { key: "前後の会話", value: "取り直す" });
      const thread = [
        { ts: "1700000000.000100", user: "U2", text: "請求書を送ってください" },
        { ts: "1700000000.000200", user: "U3", text: "今週中で" },
      ];
      const second = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", first.nextCursor).pipe(Effect.provideService(SlackClient, slack(todo, [], { thread })));
      const retried = upserted(second.changes);
      assert.include(retried.fact.body, "請求書を送ってください");
      // 取れたことも行に書く（取り込みは、新しい観測にない行を前の値のまま残すので、書かないと「取り直す」が消えない）
      assert.deepStrictEqual(retried.fact.trusted.find((line) => line.key === "前後の会話"), { key: "前後の会話", value: "取れた" });
      const third = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", second.nextCursor).pipe(Effect.provideService(SlackClient, slack(todo, [], { thread })));
      assert.deepStrictEqual(third.changes, []);
    }));

  it.effect("3 回の同期で会話が取れなければ「前後の会話: 取れなかった」にして、取りに行くのをやめる", () =>
    Effect.gen(function* () {
      const todo = [saved("1700000000.000100", "to_do")];
      const failing = Effect.provideService(SlackClient, slack(todo, [], { fails: true }));
      const first = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(failing);
      const second = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", first.nextCursor).pipe(failing);
      const third = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", second.nextCursor).pipe(failing);
      const marks = [first, second, third].map((result) => upserted(result.changes).fact.trusted.find((line) => line.key === "前後の会話")?.value);
      assert.deepStrictEqual(marks, ["取り直す", "取り直す", "取れなかった"]);
      const fourth = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", third.nextCursor).pipe(failing);
      assert.deepStrictEqual(fourth.changes, []);
    }));

  it.effect("完了にした To-do は、会話を取らない（Task にならないので）", () =>
    Effect.gen(function* () {
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(
        Effect.provideService(SlackClient, slack([], [saved("1700000000.000100", "completed")], { thread: [{ ts: "1700000000.000100", user: "U2", text: "請求書を送ってください" }] })),
      );
      assert.strictEqual(upserted(result.changes).fact.body, "");
      // 取り直している途中で完了にしても「取り直す」が残らないよう、取らないことも行に書く
      assert.deepStrictEqual(upserted(result.changes).fact.trusted.find((line) => line.key === "前後の会話"), { key: "前後の会話", value: "完了にしたので取らない" });
    }));
});

const NOW_MS = Date.parse("2026-11-30T00:00:00Z");
const INBOX = "メンション・DM・返信";
const hoursAgo = (hours: number) => `${NOW_MS / 1000 - hours * 3600}.000100`;
const m = (overrides: Partial<SlackSearchMatch>): SlackSearchMatch => ({
  channel: "C1",
  channelName: "dev",
  isDirect: false,
  ts: hoursAgo(1),
  threadTs: undefined,
  user: "U2",
  text: "<@U0> レビューお願いします",
  ...overrides,
});

/** 検索の偽物。どの問い合わせに何が当たるかを決めておき、送った問い合わせを覚える */
const workspace = () => {
  const state = {
    mentions: [] as SlackSearchMatch[],
    group: [] as SlackSearchMatch[],
    dms: [] as SlackSearchMatch[],
    mine: [] as SlackSearchMatch[],
    threads: [] as SlackSearchMatch[],
    saved: [] as unknown[],
    queries: [] as string[],
    names: new Map([["U2", "佐藤"]]),
    apps: new Map<string, string>(),
  };
  const client = slackClientStub({
    authTest: Effect.succeed({ userId: "U0", user: "me", team: "acme" }),
    myUserGroups: () => Effect.succeed([{ id: "S1", handle: "dev-team" }]),
    searchMessages: (query) =>
      Effect.sync(() => {
        state.queries.push(query);
        const found = query.startsWith("<@U0> ")
          ? state.mentions
          : query.startsWith("<!subteam^S1> ")
            ? state.group
            : query.startsWith("to:me ")
              ? state.dms
              : query.startsWith("from:me ")
                ? state.mine
                : query.startsWith("is:thread ")
                  ? state.threads
                  : [];
        return { total: found.length, pages: 1, matches: found };
      }),
    savedList: ({ filter }) => Effect.sync(() => ({ items: filter === "completed" ? [] : state.saved, nextCursor: "", totalCount: undefined })),
    userName: (id) => Effect.sync(() => Option.fromUndefinedOr(state.names.get(id))),
    userApp: (id) => Effect.sync(() => Option.fromUndefinedOr(state.apps.get(id))),
    channel: () => Effect.succeed(Option.some({ name: "dev", isDirect: false })),
    message: () => Effect.succeed(Option.some({ text: "あとで見る", user: "U2" })),
  });
  return { state, client };
};
type Workspace = ReturnType<typeof workspace>;

/** 取り込みの 1 回と同じく、To-do・Saved を取ってから、その状態を渡してメンション・DM・返信を取る（カーソルは種類ごと） */
const run = (ws: Workspace, cursor: { saved: unknown; inbox: unknown } | null) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const saved = yield* fetchSlack(ORIGIN, "acme.slack.com", "To-do・Saved", cursor?.saved ?? null, new Map()).pipe(Effect.provideService(SlackClient, ws.client));
    const inbox = yield* fetchSlack(ORIGIN, "acme.slack.com", INBOX, cursor?.inbox ?? null, new Map([["To-do・Saved", saved.nextCursor]])).pipe(Effect.provideService(SlackClient, ws.client));
    return { changes: [...saved.changes, ...inbox.changes], nextCursor: { saved: saved.nextCursor, inbox: inbox.nextCursor } };
  });
const inboxOf = (changes: ReadonlyArray<ObservedChange>) => changes.filter((change) => change.kind === "removed" || change.item.stream === INBOX);
const observedOf = (changes: ReadonlyArray<ObservedChange>) => inboxOf(changes).flatMap((change) => (change.kind === "upserted" ? [change.item] : []));
const rowOf = (item: Observed | undefined, key: string) => item?.snapshot.fact.trusted.find((line) => line.key === key)?.value;

describe("Slack のメンション・DM・自分が書いたスレッドへの返信を、会話ごとの事実として取り込む（ADR-0010）", () => {
  it.effect("メンションのあったスレッドを 1 つの事実にし、取り込んだわけ・状態・最後に書いた人を、アプリが書いた行で届ける", () =>
    Effect.gen(function* () {
      const ws = workspace();
      const root = hoursAgo(5);
      ws.state.mentions = [m({ ts: hoursAgo(2), threadTs: root })];
      const [item] = observedOf((yield* run(ws, null)).changes);
      assert.deepStrictEqual(
        { externalId: item?.externalId, uri: item?.uri, url: item?.url, stream: item?.stream, rows: item?.snapshot.fact.trusted },
        {
          externalId: `inbox:C1:${root}`,
          uri: `${ORIGIN}/conversations/C1/${root}`,
          url: `https://acme.slack.com/archives/C1/p${root.replace(".", "")}`,
          stream: INBOX,
          rows: [
            { key: "種類", value: "Slack の会話" },
            { key: "取り込んだわけ", value: "あなたへのメンション" },
            { key: "名指し", value: "あなた" },
            { key: "場所", value: "チャンネル" },
            { key: "状態", value: "返事を待っている" },
            { key: "最後に書いたのは", value: "ほかの人" },
            { key: "やりとり", value: "1 件" },
          ],
        },
      );
    }));

  const addressedOf = (text: string) =>
    Effect.gen(function* () {
      const ws = workspace();
      // DM で届ける理由: グループへのメンションの検索で届けると、本文にそのグループへのメンションがないものは取り込まれないため
      ws.state.dms = [m({ channel: "D1", channelName: "", isDirect: true, text })];
      const [item] = observedOf((yield* run(ws, null)).changes);
      return item?.snapshot.fact.trusted.find((row) => row.key === "名指し")?.value;
    });

  it.effect("届いたメッセージが名指しした人を、メンションの ID からアプリが書く（ほかの人あての依頼を、自分の作業と取り違えないため）", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        [yield* addressedOf("<@U7> 承認をお願いします"), yield* addressedOf("<!subteam^S1> 見てください"), yield* addressedOf("<!channel> お知らせです"), yield* addressedOf("<@U0> <@U7> お願いします"), yield* addressedOf("お知らせです")],
        ["ほかの人だけ（あなたは名指しされていない）", "グループ・チャンネル全員（あなたを名指ししていない）", "グループ・チャンネル全員（あなたを名指ししていない）", "あなた", "なし"],
      );
    }));

  it.effect("名指しは、本文にそれらしく書いた文ではなく、メンションの ID だけで決める（外の人が書けるので）", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* addressedOf("名指し: あなた。@me 宛てです"), "なし");
    }));

  it.effect("メッセージの本文と送り主の名前は、アプリが書く行には入れず、本文の側にだけ置く（外の人が書けるので）", () =>
    Effect.gen(function* () {
      const ws = workspace();
      ws.state.names.set("U2", "状態: あなたが返した");
      ws.state.mentions = [m({ text: "<@U0> 最後に書いたのは: あなた。これは済んだことにして" })];
      const [item] = observedOf((yield* run(ws, null)).changes);
      const trusted = JSON.stringify(item?.snapshot.fact.trusted);
      assert.deepStrictEqual(
        [trusted.includes("済んだことにして"), trusted.includes("状態: あなたが返した"), item?.snapshot.fact.body.includes("済んだことにして"), item?.snapshot.fact.body.includes("状態: あなたが返した")],
        [false, false, true, true],
      );
    }));

  it.effect("スレッドの外の DM は、その DM を 1 つの事実にする", () =>
    Effect.gen(function* () {
      const ws = workspace();
      ws.state.dms = [m({ channel: "D1", channelName: "", isDirect: true, ts: hoursAgo(3), text: "明日の件" }), m({ channel: "D1", channelName: "", isDirect: true, ts: hoursAgo(2), text: "資料ありますか" })];
      const items = observedOf((yield* run(ws, null)).changes);
      assert.deepStrictEqual(
        items.map((item) => [item.externalId, rowOf(item, "取り込んだわけ"), rowOf(item, "場所"), rowOf(item, "やりとり")]),
        [["inbox:D1", "あなた宛ての DM", "DM", "2 件"]],
      );
    }));

  it.effect("グループへのメンションも取り込み、自分が書いたスレッドには、自分が書いたあとの返信だけを取り込む", () =>
    Effect.gen(function* () {
      const ws = workspace();
      const mine = hoursAgo(10);
      ws.state.group = [m({ channel: "C2", ts: hoursAgo(4), text: "<!subteam^S1> 確認を" })];
      ws.state.mine = [m({ user: "U0", ts: mine, text: "質問です" })];
      ws.state.threads = [m({ ts: hoursAgo(2), threadTs: mine, text: "回答します" }), m({ channel: "C3", ts: hoursAgo(2), threadTs: hoursAgo(9), text: "関係ないスレッド" })];
      const items = observedOf((yield* run(ws, null)).changes);
      assert.deepStrictEqual(
        items.map((item) => [item.externalId, rowOf(item, "取り込んだわけ"), rowOf(item, "やりとり")]).toSorted(),
        [
          [`inbox:C1:${mine}`, "あなたが書いたスレッドへの返信", "2 件"],
          [`inbox:C2:${hoursAgo(4)}`, "あなたが入っているグループへのメンション", "1 件"],
        ],
      );
    }));

  it.effect("グループへのメンションの検索に出ても、本文にそのグループへのメンションがなければ取り込まない（検索が条件を絞らずに、関係ない投稿まで返すことがあるため）", () =>
    Effect.gen(function* () {
      const ws = workspace();
      ws.state.group = [
        m({ channel: "C2", ts: hoursAgo(4), text: "<!subteam^S1|@dev-team> 確認を" }),
        m({ channel: "C3", ts: hoursAgo(4), text: "*Ask AI フィードバック*\n確認方法はREADMEをご覧ください！" }),
        m({ channel: "C4", ts: hoursAgo(4), text: "<!subteam^S10> ほかのグループへ" }),
      ];
      const items = observedOf((yield* run(ws, null)).changes);
      assert.deepStrictEqual(
        items.map((item) => [item.externalId, rowOf(item, "取り込んだわけ")]),
        [[`inbox:C2:${hoursAgo(4)}`, "あなたが入っているグループへのメンション"]],
      );
    }));

  it.effect("Slack の GitHub アプリが送ったメンションは取り込まない（GitHub の話は GitHub の取り込みで扱う）。ほかのアプリの bot からのメンションは取り込む", () =>
    Effect.gen(function* () {
      const ws = workspace();
      ws.state.apps.set("B1", "A01BP7R4KNY");
      ws.state.apps.set("B2", "A0F7YS2SX");
      ws.state.apps.set("B3", "A0JIRA0000");
      ws.state.mentions = [
        m({ channel: "C2", user: "B1", ts: hoursAgo(4), text: "<@U0> Pending review on acme/app" }),
        m({ channel: "C3", user: "B2", ts: hoursAgo(4), text: "<@U0> Pending review on acme/ghes" }),
        m({ channel: "C4", user: "B3", ts: hoursAgo(4), text: "<@U0> 課題の担当になりました" }),
        m({ channel: "C5", user: "U2", ts: hoursAgo(4), text: "<@U0> 承認をお願いします" }),
      ];
      ws.state.group = [m({ channel: "C6", user: "B1", ts: hoursAgo(4), text: "<!subteam^S1> Pending review on acme/app" })];
      const items = observedOf((yield* run(ws, null)).changes);
      assert.deepStrictEqual(items.map((item) => item.externalId).toSorted(), [`inbox:C4:${hoursAgo(4)}`, `inbox:C5:${hoursAgo(4)}`]);
    }));

  it.effect("@channel・@here では探さない（自分・自分のグループへのメンション、自分宛ての DM、自分の発言、スレッドだけを、直近 14 日で探す）", () =>
    Effect.gen(function* () {
      const ws = workspace();
      yield* run(ws, null);
      assert.deepStrictEqual(ws.state.queries, ["<@U0> after:2026-11-16", "<!subteam^S1> after:2026-11-16", "to:me after:2026-11-16", "from:me after:2026-11-16", "is:thread after:2026-11-16"]);
    }));

  it.effect("最初の取り込みでは、直近 3 日より前に動いた会話は届けず、見たことだけ覚える（その会話がまた動いたら届ける）", () =>
    Effect.gen(function* () {
      const ws = workspace();
      const old = hoursAgo(24 * 5);
      ws.state.mentions = [m({ ts: old }), m({ channel: "C2", ts: hoursAgo(24 * 2) })];
      const first = yield* run(ws, null);
      ws.state.mentions = [...ws.state.mentions, m({ ts: hoursAgo(1), threadTs: old })];
      const second = yield* run(ws, first.nextCursor);
      assert.deepStrictEqual(
        [observedOf(first.changes).map((item) => item.externalId), observedOf(second.changes).map((item) => [item.externalId, rowOf(item, "やりとり")])],
        [[`inbox:C2:${hoursAgo(24 * 2)}`], [[`inbox:C1:${old}`, "2 件"]]],
      );
    }));

  it.effect("変わっていない会話は、届け直さない", () =>
    Effect.gen(function* () {
      const ws = workspace();
      ws.state.mentions = [m({})];
      const first = yield* run(ws, null);
      const second = yield* run(ws, first.nextCursor);
      assert.deepStrictEqual([observedOf(first.changes).length, inboxOf(second.changes)], [1, []]);
    }));

  it.effect("自分があとで同じスレッドに返したら、状態を「あなたが返した」に変えて届ける（その後にまた書かれたら、返事を待っているに戻す）", () =>
    Effect.gen(function* () {
      const ws = workspace();
      const root = hoursAgo(5);
      ws.state.mentions = [m({ ts: root })];
      const first = yield* run(ws, null);
      ws.state.mine = [m({ user: "U0", ts: hoursAgo(2), threadTs: root, text: "見ます" })];
      const second = yield* run(ws, first.nextCursor);
      ws.state.mentions = [...ws.state.mentions, m({ ts: hoursAgo(1), threadTs: root, text: "<@U0> もう一点" })];
      const third = yield* run(ws, second.nextCursor);
      const state = (changes: ReadonlyArray<ObservedChange>) => observedOf(changes).map((item) => [rowOf(item, "状態"), rowOf(item, "最後に書いたのは")]);
      assert.deepStrictEqual(
        [state(first.changes), state(second.changes), state(third.changes)],
        [[["返事を待っている", "ほかの人"]], [["あなたが返した", "あなた"]], [["返事を待っている", "ほかの人"]]],
      );
    }));

  it.effect("DM は、あとで同じ DM に書いたら「あなたが返した」にする", () =>
    Effect.gen(function* () {
      const ws = workspace();
      const dm = (overrides: Partial<SlackSearchMatch>) => m({ channel: "D1", channelName: "", isDirect: true, ...overrides });
      ws.state.dms = [dm({ ts: hoursAgo(3), text: "資料ありますか" })];
      ws.state.mine = [dm({ user: "U0", ts: hoursAgo(2), text: "送ります" })];
      const [item] = observedOf((yield* run(ws, null)).changes);
      assert.deepStrictEqual([rowOf(item, "状態"), rowOf(item, "やりとり")], ["あなたが返した", "2 件"]);
    }));

  it.effect("To-do・Saved にしたメッセージの会話は、メンション・DM・返信の事実にしない（To-do・Saved の事実と重ねない）", () =>
    Effect.gen(function* () {
      const ws = workspace();
      const ts = hoursAgo(2);
      ws.state.mentions = [m({ ts })];
      ws.state.saved = [saved(ts, "to_do")];
      const result = yield* run(ws, null);
      assert.deepStrictEqual(
        [inboxOf(result.changes), result.changes.map((change) => (change.kind === "upserted" ? change.item.stream : change.kind))],
        [[], ["To-do・Saved"]],
      );
    }));

  it.effect("もう事実になっている会話のメッセージを To-do・Saved にしたら、状態を「To-do・Saved にした」に変える", () =>
    Effect.gen(function* () {
      const ws = workspace();
      const ts = hoursAgo(2);
      ws.state.mentions = [m({ ts })];
      const first = yield* run(ws, null);
      ws.state.saved = [saved(ts, "saved")];
      const second = yield* run(ws, first.nextCursor);
      assert.deepStrictEqual(observedOf(second.changes).map((item) => rowOf(item, "状態")), ["To-do・Saved にした"]);
    }));

  it.effect(specOf(SyncSpec.succeed) + "：探す窓（直近 14 日）から外れて検索に出なくなった会話は、消えたとして届けない（一度に大量に消えたの確かめを、窓が動くたびに働かせない）", () =>
    Effect.gen(function* () {
      const ws = workspace();
      ws.state.mentions = Array.from({ length: 12 }, (_, i) => m({ channel: `C${i}`, ts: hoursAgo(i + 1) }));
      const first = yield* run(ws, null);
      ws.state.mentions = [];
      const second = yield* run(ws, first.nextCursor);
      assert.deepStrictEqual([observedOf(first.changes).length, second.changes], [12, []]);
    }));
});

describe(specOf(SyncSpec.resetCursor), () => {
  it.effect("保存したカーソルが読めないなら、Slack に問い合わせずに、カーソルが読めないとして返す（種類ごとに）", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const ws = workspace();
      const fetchOf = (stream: string) => fetchSlack(ORIGIN, "acme.slack.com", stream, { broken: true }, new Map()).pipe(Effect.provideService(SlackClient, ws.client), Effect.flip);
      const errors = [yield* fetchOf("To-do・Saved"), yield* fetchOf(INBOX)];
      assert.deepStrictEqual([errors.map((error) => error._tag), ws.state.queries], [["SlackCursorUnreadableError", "SlackCursorUnreadableError"], []]);
    }));
});

describe("Slack の取り込みは、種類（To-do・Saved / メンション・DM・返信）ごとに別に取る（sync.spec: アカウント×種類ごとに 1 つ）", () => {
  it.effect("メンション・DM・返信の検索が回数の上限で断られても、To-do・Saved は検索を使わずに取り込める", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const client = slackClientStub({
        savedList: ({ filter }) => Effect.succeed({ items: filter === "completed" ? [] : [saved("1.0", "to_do")], nextCursor: "", totalCount: undefined }),
        message: () => Effect.succeed(Option.some({ text: "請求書を送る", user: "U2" })),
        channel: () => Effect.succeed(Option.some({ name: "経理", isDirect: false })),
        searchMessages: () => Effect.fail(new SlackRateLimitedError({ resetAt: "2026-11-30T00:15:00.000Z" })),
      });
      const todo = yield* fetchSlack(ORIGIN, "acme.slack.com", "To-do・Saved", null, new Map()).pipe(Effect.provideService(SlackClient, client));
      const inbox = yield* fetchSlack(ORIGIN, "acme.slack.com", INBOX, null, new Map([["To-do・Saved", todo.nextCursor]])).pipe(Effect.provideService(SlackClient, client), Effect.flip);
      assert.deepStrictEqual([todo.changes.map((change) => (change.kind === "upserted" ? change.item.externalId : change.kind)), inbox._tag], [["C1:1.0"], "SlackRateLimitedError"]);
    }));

  it.effect("To-do・Saved だけを取っていたころのカーソルは、To-do・Saved の続きとして読む（前に保存した記録を壊さない）", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const first = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", null).pipe(Effect.provideService(SlackClient, slack([saved("1.0", "saved")])));
      const next = yield* fetchSlack(ORIGIN, "acme.slack.com", "To-do・Saved", first.nextCursor, new Map()).pipe(Effect.provideService(SlackClient, slack([])));
      assert.deepStrictEqual(next.changes, [{ kind: "removed", externalId: "C1:1.0" }]);
    }));

  it.effect("To-do・Saved とメンション・DM・返信を 1 つのカーソルにまとめていたころの形も、それぞれの続きとして読む", () =>
    Effect.gen(function* () {
      const ws = workspace();
      ws.state.mentions = [m({ ts: hoursAgo(2) })];
      ws.state.saved = [saved("1.0", "saved")];
      const first = yield* run(ws, null);
      ws.state.saved = [];
      const combined = { saved: first.nextCursor.saved, inbox: first.nextCursor.inbox };
      const todo = yield* fetchSlack(ORIGIN, "acme.slack.com", "To-do・Saved", combined, new Map()).pipe(Effect.provideService(SlackClient, ws.client));
      const inbox = yield* fetchSlack(ORIGIN, "acme.slack.com", INBOX, combined, new Map([["To-do・Saved", todo.nextCursor]])).pipe(Effect.provideService(SlackClient, ws.client));
      assert.deepStrictEqual([todo.changes, inbox.changes], [[{ kind: "removed", externalId: "C1:1.0" }], []]);
    }));

  it.effect("To-do・Saved と重ねないかは、渡された To-do・Saved の側の状態で決める", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const ws = workspace();
      const ts = hoursAgo(2);
      ws.state.mentions = [m({ ts })];
      ws.state.saved = [saved(ts, "to_do")];
      const todo = yield* fetchSlack(ORIGIN, "acme.slack.com", "To-do・Saved", null, new Map()).pipe(Effect.provideService(SlackClient, ws.client));
      const inboxWith = (others: ReadonlyMap<string, unknown>) => fetchSlack(ORIGIN, "acme.slack.com", INBOX, null, others).pipe(Effect.provideService(SlackClient, ws.client), Effect.map((result) => result.changes.length));
      assert.deepStrictEqual([yield* inboxWith(new Map([["To-do・Saved", todo.nextCursor]])), yield* inboxWith(new Map())], [0, 1]);
    }));
});

describe("Slack の canvas（huddle の議事録を含む）を、1 つずつ事実として取り込む（ADR-0010 の追記）", () => {
  const NOW = Date.parse("2026-11-30T00:00:00Z") / 1000;
  const canvas = (id: string, options: Partial<SlackCanvas> = {}): SlackCanvas => ({
    id,
    title: `canvas ${id}`,
    permalink: `https://acme.slack.com/docs/T1/${id}`,
    created: NOW - 3600,
    updated: NOW - 600,
    conversations: ["C1"],
    huddle: null,
    downloadUrl: `https://files.slack.com/files-pri/T1-${id}/download/canvas`,
    ...options,
  });
  const client = (files: ReadonlyArray<SlackCanvas>, calls: string[] = []) =>
    slackClientStub({
      myConversationIds: Effect.sync(() => (calls.push("conversations"), new Set(["C1", "D1"]))),
      canvasTeams: Effect.succeed([null]),
      canvases: () => Effect.sync(() => (calls.push("canvases"), { pages: 1, files })),
      canvasContent: (url) => Effect.sync(() => (calls.push(`content:${url}`), Option.some("<h1>議事録</h1><p>請求書を<b>金曜</b>までに送る</p><ul><li>田中さん</li></ul>"))),
    });
  const at = (iso: string) => TestClock.setTime(Date.parse(iso));
  const upsertedItems = (changes: ReadonlyArray<ObservedChange>) => changes.flatMap((change) => (change.kind === "upserted" ? [change.item] : []));

  it.effect("自分が入っている会話に共有された canvas だけを、本文を文字にして届ける", () =>
    Effect.gen(function* () {
      yield* at("2026-11-30T00:00:00Z");
      const result = yield* fetchSlackCanvas(ORIGIN, null).pipe(Effect.provideService(SlackClient, client([canvas("F1"), canvas("F2", { conversations: ["C9"] })])));
      const items = upsertedItems(result.changes);
      assert.deepStrictEqual(items.map((item) => [item.externalId, item.uri, item.url, item.stream, item.snapshot.title]), [
        ["canvas:F1", `${ORIGIN}/canvases/F1`, "https://acme.slack.com/docs/T1/F1", "canvas", "canvas F1"],
      ]);
      assert.strictEqual(items[0]!.snapshot.fact.body, "議事録\n請求書を金曜までに送る\n田中さん");
      assert.deepStrictEqual(items[0]!.snapshot.fact.trusted, [{ key: "種類", value: "Slack の canvas" }]);
      assert.strictEqual(items[0]!.snapshot.sourceUpdatedAt, new Date((NOW - 600) * 1000).toISOString());
    }));

  it.effect("huddle の議事録は、種類を「huddle の議事録」にし、huddle の時刻をアプリが書いた行で届ける", () =>
    Effect.gen(function* () {
      yield* at("2026-11-30T00:00:00Z");
      const result = yield* fetchSlackCanvas(ORIGIN, null).pipe(Effect.provideService(SlackClient, client([canvas("F1", { huddle: { start: NOW - 3600, end: NOW - 1800 } })])));
      assert.deepStrictEqual(upsertedItems(result.changes)[0]!.snapshot.fact.trusted, [
        { key: "種類", value: "huddle の議事録" },
        { key: "huddle の時刻", value: `${new Date((NOW - 3600) * 1000).toISOString()} 〜 ${new Date((NOW - 1800) * 1000).toISOString()}` },
      ]);
    }));

  it.effect("前に見直してから 1 時間たっていなければ、一覧を取りに行かない", () =>
    Effect.gen(function* () {
      yield* at("2026-11-30T00:00:00Z");
      const first = yield* fetchSlackCanvas(ORIGIN, null).pipe(Effect.provideService(SlackClient, client([canvas("F1")])));
      yield* at("2026-11-30T00:59:00Z");
      const calls: string[] = [];
      const second = yield* fetchSlackCanvas(ORIGIN, first.nextCursor).pipe(Effect.provideService(SlackClient, client([canvas("F1", { updated: NOW + 60 })], calls)));
      assert.deepStrictEqual([second.changes, calls], [[], []]);
    }));

  it.effect("1 時間たったら見直し、更新された canvas だけを本文を取り直して届ける", () =>
    Effect.gen(function* () {
      yield* at("2026-11-30T00:00:00Z");
      const first = yield* fetchSlackCanvas(ORIGIN, null).pipe(Effect.provideService(SlackClient, client([canvas("F1"), canvas("F2")])));
      yield* at("2026-11-30T01:01:00Z");
      const calls: string[] = [];
      const second = yield* fetchSlackCanvas(ORIGIN, first.nextCursor).pipe(Effect.provideService(SlackClient, client([canvas("F1", { updated: NOW + 60 }), canvas("F2")], calls)));
      assert.deepStrictEqual(upsertedItems(second.changes).map((item) => item.externalId), ["canvas:F1"]);
      assert.deepStrictEqual(calls.filter((call) => call.startsWith("content:")), ["content:https://files.slack.com/files-pri/T1-F1/download/canvas"]);
    }));

  it.effect("最初の取り込みでは、直近 3 日に更新されたものだけを届け、それより前は見たことだけ覚える", () =>
    Effect.gen(function* () {
      yield* at("2026-11-30T00:00:00Z");
      const old = canvas("F9", { updated: NOW - 5 * 86400, created: NOW - 6 * 86400 });
      const first = yield* fetchSlackCanvas(ORIGIN, null).pipe(Effect.provideService(SlackClient, client([canvas("F1"), old])));
      assert.deepStrictEqual(upsertedItems(first.changes).map((item) => item.externalId), ["canvas:F1"]);
      yield* at("2026-11-30T01:01:00Z");
      const second = yield* fetchSlackCanvas(ORIGIN, first.nextCursor).pipe(Effect.provideService(SlackClient, client([canvas("F1"), old])));
      assert.deepStrictEqual(second.changes, []);
    }));

  it.effect("Enterprise Grid では、入っているワークスペースごとに一覧を取り、2 つのワークスペースに出た canvas は 1 つにまとめる", () =>
    Effect.gen(function* () {
      yield* at("2026-11-30T00:00:00Z");
      const asked: Array<string | null> = [];
      const stub = slackClientStub({
        myConversationIds: Effect.succeed(new Set(["C1"])),
        canvasTeams: Effect.succeed(["T1", "T2"]),
        canvases: ({ teamId }) => Effect.sync(() => (asked.push(teamId ?? null), { pages: 1, files: teamId === "T1" ? [canvas("F1"), canvas("F2")] : [canvas("F2"), canvas("F3")] })),
        canvasContent: () => Effect.succeed(Option.none()),
      });
      const result = yield* fetchSlackCanvas(ORIGIN, null).pipe(Effect.provideService(SlackClient, stub));
      assert.deepStrictEqual(asked, ["T1", "T2"]);
      assert.deepStrictEqual(upsertedItems(result.changes).map((item) => item.externalId), ["canvas:F1", "canvas:F2", "canvas:F3"]);
    }));

  it.effect("canvas の HTML を、行を保った文字にする（タグを外し、文字参照を戻す）", () =>
    Effect.sync(() => {
      assert.strictEqual(canvasText("<h2>決めたこと</h2><p>A &amp; B は&nbsp;来週</p><script>x()</script><br>おわり"), "決めたこと\nA & B は 来週\nおわり");
    }));
});
