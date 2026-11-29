import { DateTime, Effect, Option, Schema } from "effect";
import { makeSlackSavedBinding, type SlackSavedItem, SlackSavedCursorSchema } from "../../../sources/slack/slack-saved.js";
import type { Observed, ObservedChange } from "../ingest/ingestor.js";

const STATES: Record<SlackSavedItem["todoState"], string> = { to_do: "To-do", saved: "Saved", completed: "完了にした" };

/** To-do・Saved の 1 件を、Source を知らない事実の形にする。自分で残したメッセージなので、そのことも行に書く（ADR-0010） */
export function slackSavedObserved(origin: string, item: SlackSavedItem): Observed {
  return {
    externalId: item.externalId,
    uri: `${origin}/archives/${item.channel}/p${item.ts.replace(".", "")}`,
    url: item.url,
    stream: "To-do・Saved",
    snapshot: {
      title: item.title,
      author: null,
      fact: {
        trusted: [
          { key: "種類", value: "Slack のメッセージ" },
          { key: "状態", value: STATES[item.todoState] },
          { key: "あなたが残した", value: "あり" },
          { key: "期限", value: item.dueAt === undefined ? "なし" : DateTime.formatIso(DateTime.makeUnsafe(item.dueAt * 1000)) },
        ],
        body: "",
      },
      sourceUpdatedAt: null,
    },
  };
}

/** Slack の To-do・Saved を全件取り、前の回と比べて変化にする（古いアプリの取り込みを使う） */
export const fetchSlackSaved = (origin: string, workspace: string, cursor: unknown) =>
  Effect.gen(function* () {
    const binding = yield* makeSlackSavedBinding({ accountId: origin, workspace });
    // 読めないカーソル（古い形など）は、なかったものとして取り直す
    const previous = Option.getOrNull(Schema.decodeUnknownOption(SlackSavedCursorSchema)(cursor));
    const result = yield* binding.adapter.fetchChanges(previous);
    const changes: ObservedChange[] = result.changes.map((change) => (change.kind === "upserted" ? { kind: "upserted", item: slackSavedObserved(origin, change.item) } : change));
    return { changes, nextCursor: result.nextCursor as unknown };
  });
