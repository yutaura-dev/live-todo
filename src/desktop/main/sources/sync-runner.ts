import { Context, DateTime, Duration, Effect, Layer, Option } from "effect";
import { type Account, reject as rejectAccount } from "../../../domain/account/account.js";
import { confirmRemoval as confirmSyncRemoval, end, fail, interrupt, massRemoval, reject, rejectRemoval as rejectSyncRemoval, restart, start, startSync, succeed, type SyncError } from "../../../domain/sync/sync.js";
import { DocumentStore } from "../../../store/document-store.js";
import { syncs } from "./syncs.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import type { StoreCorrupted } from "../../../store/task-store.js";
import type { Reply } from "../../shared/api.js";
import { Delivery } from "../ingest/delivery.js";
import { Ingestor, type ObservedChange } from "../ingest/ingestor.js";
import { accounts } from "./account-service.js";
import { SourceGateway } from "./gateway.js";

export { syncs };

// 取り込む間隔と、失敗が続いたときの上限（sync.spec の判断表「次に取りに行くまで」）
const INTERVAL = Duration.minutes(1);
const MAX_BACKOFF = Duration.minutes(30);

export const backoffAfter = (failures: number) => Duration.min(Duration.times(INTERVAL, 2 ** failures), MAX_BACKOFF);

// Slack はトークンではなくブラウザのセッションでつなぐので、通らなくなったらセッションが切れたとする（account.spec の Problem）
const rejectedAs = (account: Account) => (account.origin.startsWith("slack://") ? "セッションが切れた" : "トークンが切れた");

export type SyncOutcome = { accountId: string; result: "取り込めた" | "まだ" | "取り込めなかった" | "確かめてほしい"; changedTaskIds: ReadonlyArray<string> };

const app = { kind: "app" } as const;
const source = { kind: "source" } as const;
const user = { kind: "user" } as const;
const sync = { kind: "sync" } as const;

/** 何を取り込むか（アカウントの Source ごとに 1 つ） */
const streamOf = (account: Account) => ({ gmail: "受信トレイ", slack: "To-do・Saved" })[account.origin.split("://")[0] ?? ""] ?? "通知";

/** つないでいるアカウントのうち、時刻が来たものを取り込み、届いた事実を振り分ける（sync.spec の段階で進める） */
export class SyncRunner extends Context.Service<
  SyncRunner,
  {
    runOnce(): Effect.Effect<ReadonlyArray<SyncOutcome>, StoreCorrupted>;
    /** 起動したとき、取り込んでいるのまま残っていた取り込みを、すぐやり直すようにする */
    recover(): Effect.Effect<void, StoreCorrupted>;
    /** 一度に大量に消えたのを、ユーザーが確かめて反映する */
    confirmRemoval(accountId: string): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 一度に大量に消えたのは間違いだとして、反映せずに止める */
    rejectRemoval(accountId: string): Effect.Effect<Reply<null>, StoreCorrupted>;
    retryPending(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
  }
>()("live-todo/desktop/SyncRunner") {
  static readonly layer = Layer.effect(
    SyncRunner,
    Effect.gen(function* () {
      const gateway = yield* SourceGateway;
      const ingestor = yield* Ingestor;
      const docs = yield* DocumentStore;
      const delivery = yield* Delivery;
      const items = yield* SourceItemStore;
      const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
      const after = (duration: Duration.Duration) => Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.addDuration(now, duration)));

      const runAccount = (account: Account) =>
        Effect.gen(function* () {
          const skipped = { accountId: account.id, result: "まだ", changedTaskIds: [] } as SyncOutcome;
          const found = Option.getOrUndefined(yield* syncs.find(account.id));
          let record = found ?? (yield* Effect.orDie(startSync(app, account.id, streamOf(account), yield* nowIso)));
          if (record.status === "外した") record = yield* Effect.orDie(restart(record, app, yield* nowIso));
          const started = yield* start(record, app, yield* nowIso).pipe(Effect.option);
          if (Option.isNone(started)) {
            if (record !== found) yield* syncs.save(record);
            return skipped;
          }
          yield* syncs.save(started.value);
          const fetched = yield* gateway.fetch(account, started.value.cursor).pipe(Effect.result);
          if (fetched._tag === "Failure") {
            const reason = fetched.failure.reason;
            if (reason === "トークンが通らない") {
              yield* syncs.save(yield* Effect.orDie(reject(started.value, source)));
              yield* accounts.save(yield* Effect.orDie(rejectAccount(account, sync, rejectedAs(account))));
            } else {
              yield* syncs.save(yield* Effect.orDie(fail(started.value, source, reason as SyncError, yield* after(backoffAfter(started.value.failures + 1)))));
            }
            return { accountId: account.id, result: "取り込めなかった", changedTaskIds: [] } as SyncOutcome;
          }
          const changes = fetched.success.changes;
          const removed = changes.filter((change) => change.kind === "removed").length;
          // 権限の範囲が変わって空の一覧が返った などで、まとめて消さないよう、反映もカーソルも止めて確かめる
          if (massRemoval(yield* items.countPresent(account.id), removed) === "一度に大量に消えた") {
            yield* syncs.save(yield* Effect.orDie(succeed(started.value, source, "一度に大量に消えた", fetched.success.nextCursor, yield* after(INTERVAL), changes)));
            return { accountId: account.id, result: "確かめてほしい", changedTaskIds: [] } as SyncOutcome;
          }
          const changed = yield* delivery.deliver(yield* ingestor.ingest(account.id, changes));
          // カーソルは、変化を事実に反映したあとで進める（反映だけが失敗して取りこぼさないように。sync.spec）
          yield* syncs.save(yield* Effect.orDie(succeed(started.value, source, "ふつう", fetched.success.nextCursor, yield* after(INTERVAL))));
          return { accountId: account.id, result: "取り込めた", changedTaskIds: changed } as SyncOutcome;
        });

      const runOnce = () =>
        Effect.gen(function* () {
          const all = yield* accounts.all();
          // 外したアカウントは取り込まない（カーソルは残し、戻してつないだら続きから取り込む）
          for (const account of all.filter((a) => a.status === "外した")) {
            const record = Option.getOrUndefined(yield* syncs.find(account.id));
            if (record !== undefined && record.status !== "外した") yield* syncs.save(yield* Effect.orDie(end(record, app)));
          }
          return yield* Effect.forEach(all.filter((a) => a.status === "つないでいる"), runAccount);
        }).pipe(Effect.provideService(DocumentStore, docs));

      const recover = () =>
        Effect.gen(function* () {
          for (const record of (yield* syncs.all()).filter((s) => s.status === "取り込んでいる")) yield* syncs.save(yield* Effect.orDie(interrupt(record, app, yield* nowIso)));
        }).pipe(Effect.provideService(DocumentStore, docs));

      const confirmRemoval = (accountId: string) =>
        Effect.gen(function* () {
          const record = Option.getOrUndefined(yield* syncs.find(accountId));
          if (record === undefined) return { ok: false, reason: "取り込みが見つかりません" } as const;
          const confirmed = yield* confirmSyncRemoval(record, user, yield* after(INTERVAL)).pipe(Effect.result);
          if (confirmed._tag === "Failure") return { ok: false, reason: confirmed.failure.reason } as const;
          yield* delivery.deliver(yield* ingestor.ingest(accountId, (record.pending?.changes ?? []) as ReadonlyArray<ObservedChange>));
          yield* syncs.save(confirmed.success);
          return { ok: true, value: null } as const;
        }).pipe(Effect.provideService(DocumentStore, docs));

      const rejectRemoval = (accountId: string) =>
        Effect.gen(function* () {
          const record = Option.getOrUndefined(yield* syncs.find(accountId));
          if (record === undefined) return { ok: false, reason: "取り込みが見つかりません" } as const;
          const rejected = yield* rejectSyncRemoval(record, user).pipe(Effect.result);
          if (rejected._tag === "Failure") return { ok: false, reason: rejected.failure.reason } as const;
          yield* syncs.save(rejected.success);
          return { ok: true, value: null } as const;
        }).pipe(Effect.provideService(DocumentStore, docs));

      return SyncRunner.of({ runOnce, recover, confirmRemoval, rejectRemoval, retryPending: () => delivery.retryPending() });
    }),
  );
}
