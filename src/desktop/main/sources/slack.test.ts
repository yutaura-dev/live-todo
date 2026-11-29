import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { SlackClient } from "../../../sources/slack/slack-client.js";
import { fetchSlackSaved } from "./slack.js";

const ORIGIN = "slack://acme.slack.com";
const saved = (ts: string, state: "to_do" | "saved" | "completed", due: number | null = null) => ({ item_id: "C1", item_type: "message", ts, todo_state: state, date_due: due });

const slack = (open: ReadonlyArray<unknown>, completed: ReadonlyArray<unknown> = []) =>
  SlackClient.of({
    savedList: ({ filter }) => Effect.succeed({ items: filter === "completed" ? completed : open, nextCursor: "", totalCount: undefined }),
    message: () => Effect.succeed(Option.some({ text: "請求書を送ってください", user: "U1" })),
    userName: () => Effect.succeed(Option.none()),
    channel: () => Effect.succeed(Option.some({ name: "経理", isDirect: false })),
    completeSaved: () => Effect.die("書き込まない"),
    removeSaved: () => Effect.die("書き込まない"),
    searchMessages: () => Effect.die("使わない"),
    myUserGroups: () => Effect.die("使わない"),
    conversation: () => Effect.die("使わない"),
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

  it.effect("読めないカーソルは、なかったものとして取り直す", () =>
    Effect.gen(function* () {
      const result = yield* fetchSlackSaved(ORIGIN, "acme.slack.com", { broken: 1 }).pipe(Effect.provideService(SlackClient, slack([saved("1.0", "saved")])));
      assert.strictEqual(result.changes.length, 1);
    }));
});
