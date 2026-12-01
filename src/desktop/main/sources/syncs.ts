import { Effect, Option, Schema } from "effect";
import type { Account } from "../../../domain/account/account.js";
import { Sync } from "../../../domain/sync/sync.js";
import { documentsOf } from "../../../store/document-store.js";
import { makeKeyedLock } from "../../../store/keyed-lock.js";
import { SLACK_CANVAS_STREAM, SLACK_INBOX_STREAM, SLACK_SAVED_STREAM } from "./slack.js";
import { SlackScope } from "./gateway.js";

// アカウントの画面からも読むので、SyncRunner とは別に置く（account-service と sync-runner が互いに読み込み合わないように）
export const syncs = documentsOf("sync", Sync);

// 取り込み（SyncRunner）と、外す・つなぐ（AccountService）の両方が同じ記録を書くので、鍵は両方から取れるここに 1 つ置く
export const lockSync = Effect.runSync(makeKeyedLock);

const STREAMS: Record<string, ReadonlyArray<string>> = { gmail: ["受信トレイ"], slack: [SLACK_SAVED_STREAM, SLACK_INBOX_STREAM, SLACK_CANVAS_STREAM] };

/** その種類を、アカウントの取り込む範囲から外しているか（Slack の canvas。account.spec の changeScope） */
const excludedBy = (scope: unknown) => (stream: string) => stream === SLACK_CANVAS_STREAM && Option.exists(Schema.decodeUnknownOption(SlackScope)(scope), (slack) => slack.canvas === false);

/**
 * アカウントが取り込む種類（Source ごとに決まっていて、範囲から外した種類は除く）。並びは取り込む順で、Slack はメンション・DM・返信が To-do・Saved の状態を読むので To-do・Saved が先
 */
export const streamsOf = (account: Pick<Account, "origin"> & { readonly scope?: unknown }): ReadonlyArray<string> =>
  (STREAMS[account.origin.split("://")[0] ?? ""] ?? ["通知"]).filter((stream) => !excludedBy(account.scope)(stream));

/**
 * 取り込みの記録の ID（sync.spec: アカウント×種類ごとに 1 つ）。
 * 最初の種類は、アカウントの ID のままにする（種類ごとに分ける前の、アカウントに 1 つの記録を、そのまま続きとして読むため）。ほかの種類は「アカウント/種類」
 */
export const syncIdOf = (account: Pick<Account, "id" | "origin">, stream: string) => (streamsOf({ origin: account.origin })[0] === stream ? account.id : `${account.id}/${stream}`);

/** そのアカウントの、種類ごとの取り込みの記録（まだ始めていない種類は record なし） */
export const syncsOf = (account: Pick<Account, "id" | "origin"> & { readonly scope?: unknown }) =>
  Effect.forEach(streamsOf(account), (stream) =>
    Effect.map(syncs.find(syncIdOf(account, stream)), (found) => ({ id: syncIdOf(account, stream), stream, record: Option.getOrUndefined(found) })),
  );
