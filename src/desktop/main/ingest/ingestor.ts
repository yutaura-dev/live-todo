import { Context, Effect, Layer, Option, Schema } from "effect";
import { capture, Fact, Removal, remove, restore, type Snapshot, type SourceItem, update } from "../../../domain/source-item/source-item.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import type { StoreCorrupted } from "../../../store/task-store.js";
import { TaskIds } from "../task-service.js";
import { DocumentStore } from "../../../store/document-store.js";
import { withdrawPending } from "../writes/writes.js";

/** Adapter が届けた 1 件を、Source を知らない形にしたもの（uri はアカウントの origin にパスを続けたもの） */
export type Observed = { externalId: string; uri: string; url: string | null; stream: string; snapshot: Snapshot };
/** reason: Source が削除されたと言ったときだけ「削除された」。言わなければ、範囲の外になったとする */
export type ObservedChange = { kind: "upserted"; item: Observed } | { kind: "removed"; externalId: string; reason?: Removal };
/** 確かめるまで預かった変化を読み直すときの形（保存したあとで形が変わっていたら、反映せずに読めないとする） */
export const ObservedChanges = Schema.Array(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("upserted"),
      item: Schema.Struct({
        externalId: Schema.String,
        uri: Schema.String,
        url: Schema.NullOr(Schema.String),
        stream: Schema.String,
        snapshot: Schema.Struct({ title: Schema.String, author: Schema.NullOr(Schema.String), fact: Fact, sourceUpdatedAt: Schema.NullOr(Schema.String) }),
      }),
    }),
    Schema.Struct({ kind: Schema.Literal("removed"), externalId: Schema.String, reason: Schema.optionalKey(Removal) }),
  ]),
);
export type Ingested = { event: "appeared" | "changed" | "restored" | "removed" | "unchanged"; item: SourceItem };

const sync = { kind: "sync" } as const;
/** Source の言葉で、もう閉じた状態（書き込む意味がなくなった。PR が閉じられた・マージされた、To-do を完了にした） */
const CLOSED_STATES = new Set(["閉じた", "マージ済み", "完了にした"]);
const closed = (item: SourceItem) => CLOSED_STATES.has(item.latest.fact.trusted.find((line) => line.key === "状態")?.value ?? "");

/** 取り込んだ変化を、事実（Source Item）に反映する。同じ事実かは uri だけで決める（source-item.spec） */
/**
 * アプリが書いた行を、名前ごとに今の値へ置き換える。届いた姿にない行は残す（通知と見張りは、同じ事実の別の行を書くので、片方が届くたびにもう片方の行を消さない）。
 * 書き手はどの行も値がなくても「なし」と書くので、残した行が古いまま居座ることはない。
 */
const mergeRows = (before: Snapshot, after: Snapshot): Snapshot => {
  const next = new Map(after.fact.trusted.map((line) => [line.key, line.value]));
  const kept = before.fact.trusted.map((line) => ({ key: line.key, value: next.get(line.key) ?? line.value }));
  const added = after.fact.trusted.filter((line) => !before.fact.trusted.some((old) => old.key === line.key));
  return { ...after, fact: { ...after.fact, trusted: [...kept, ...added] } };
};

export class Ingestor extends Context.Service<
  Ingestor,
  {
    ingest(accountId: string, changes: ReadonlyArray<ObservedChange>): Effect.Effect<ReadonlyArray<Ingested>, StoreCorrupted>;
    /** 見張りが確かめた行を届ける。題名と行だけを書き、本文と作った人は通知が届けたものを残す */
    watched(accountId: string, observed: Observed): Effect.Effect<Ingested, StoreCorrupted>;
    /** その取り込みに見えなくなった。どの取り込みにも見えなくなったら、範囲の外になったとして消す */
    leave(uri: string, stream: string): Effect.Effect<ReadonlyArray<Ingested>, StoreCorrupted>;
  }
>()(
  "live-todo/desktop/Ingestor",
) {
  static readonly layer = Layer.effect(
    Ingestor,
    Effect.gen(function* () {
      const store = yield* SourceItemStore;
      const ids = yield* TaskIds;
      const docs = yield* DocumentStore;
      /** 対象が閉じた・消えたら、確認中の書き込みを取りやめる（source-item.spec の links） */
      const withdrawStale = (results: ReadonlyArray<Ingested>) =>
        Effect.gen(function* () {
          for (const { event, item } of results) {
            if (event === "removed" || ((event === "changed" || event === "restored") && closed(item))) yield* withdrawPending((write) => write.subject.uri === item.uri);
          }
          return results;
        }).pipe(Effect.provideService(DocumentStore, docs));
      // 同期だけが呼ぶので、ドメインに断られるのは実装の誤り
      const orDie = <A, E>(effect: Effect.Effect<A, E>) => Effect.orDie(effect);

      const upsert = (accountId: string, observed: Observed) =>
        Effect.gen(function* () {
          const key = { accountId, externalId: observed.externalId };
          const existing = yield* store.findByUri(observed.uri);
          if (Option.isNone(existing)) {
            const item = yield* orDie(capture({ id: yield* ids.next, uri: observed.uri, url: observed.url, stream: observed.stream, snapshot: observed.snapshot }, sync));
            yield* store.save(item, key);
            return { event: "appeared", item } as Ingested;
          }
          const before = existing.value;
          const streams = before.streams.includes(observed.stream) ? before.streams : [...before.streams, observed.stream];
          if (before.presence === "消えた") {
            const item = { ...(yield* orDie(restore(before, sync, observed.snapshot))), streams };
            yield* store.save(item, key);
            return { event: "restored", item } as Ingested;
          }
          const changed = yield* orDie(update(before, sync, mergeRows(before.latest, observed.snapshot)));
          const item = { ...changed, streams };
          yield* store.save(item, key);
          return { event: changed === before ? "unchanged" : "changed", item } as Ingested;
        });

      const drop = (accountId: string, externalId: string, reason: Removal) =>
        Effect.gen(function* () {
          const existing = yield* store.findByExternal(accountId, externalId);
          if (Option.isNone(existing) || existing.value.presence === "消えた") return [];
          const item = yield* orDie(remove(existing.value, sync, reason));
          yield* store.save(item, { accountId, externalId });
          return [{ event: "removed", item } as Ingested];
        });

      const ingest = (accountId: string, changes: ReadonlyArray<ObservedChange>) =>
        Effect.map(
          Effect.forEach(changes, (change) => (change.kind === "upserted" ? Effect.map(upsert(accountId, change.item), (r) => [r]) : drop(accountId, change.externalId, change.reason ?? "範囲の外になった"))),
          (lists) => lists.flat(),
        );

      const watched = (accountId: string, observed: Observed) =>
        Effect.gen(function* () {
          const existing = yield* store.findByUri(observed.uri);
          if (Option.isNone(existing)) return yield* upsert(accountId, observed);
          const before = existing.value;
          const snapshot = { ...before.latest, title: observed.snapshot.title, fact: { ...before.latest.fact, trusted: observed.snapshot.fact.trusted } };
          const streams = before.streams.includes(observed.stream) ? before.streams : [...before.streams, observed.stream];
          if (before.presence === "消えた") {
            const item = { ...(yield* orDie(restore(before, sync, mergeRows(before.latest, snapshot)))), streams };
            yield* store.replace(item);
            return { event: "restored", item } as Ingested;
          }
          const changed = yield* orDie(update(before, sync, mergeRows(before.latest, snapshot)));
          const item = { ...changed, streams };
          yield* store.replace(item);
          return { event: changed === before ? "unchanged" : "changed", item } as Ingested;
        });

      const leave = (uri: string, stream: string) =>
        Effect.gen(function* () {
          const existing = yield* store.findByUri(uri);
          if (Option.isNone(existing) || existing.value.presence === "消えた") return [];
          const streams = existing.value.streams.filter((s) => s !== stream);
          const item = streams.length > 0 ? { ...existing.value, streams } : yield* orDie(remove(existing.value, sync, "範囲の外になった"));
          yield* store.replace(item);
          return [{ event: streams.length > 0 ? "unchanged" : "removed", item } as Ingested];
        });

      return Ingestor.of({
        ingest: (accountId, changes) => Effect.flatMap(ingest(accountId, changes), withdrawStale),
        watched: (accountId, observed) => Effect.flatMap(watched(accountId, observed), (result) => Effect.as(withdrawStale([result]), result)),
        leave: (uri, stream) => Effect.flatMap(leave(uri, stream), withdrawStale),
      });
    }),
  );
}
