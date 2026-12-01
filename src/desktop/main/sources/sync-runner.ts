import { Context, DateTime, Duration, Effect, Layer, Option, Schema } from "effect";
import { type Account, reject as rejectAccount } from "../../../domain/account/account.js";
import {
  accountIdOf,
  confirmRemoval as confirmSyncRemoval,
  end,
  fail,
  interrupt,
  massRemoval,
  reject,
  rejectRemoval as rejectSyncRemoval,
  rescope as rescopeSync,
  resetCursor,
  restart,
  start,
  startSync,
  succeed,
  type Sync,
  type SyncError,
} from "../../../domain/sync/sync.js";
import { DocumentStore } from "../../../store/document-store.js";
import { lockSync, streamsOf, syncIdOf, syncs, syncsOf } from "./syncs.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { StoreCorrupted } from "../../../store/task-store.js";
import type { Reply } from "../../shared/api.js";
import { Delivery } from "../ingest/delivery.js";
import { Ingestor, type ObservedChange, ObservedChanges } from "../ingest/ingestor.js";
import { accounts } from "./account-service.js";
import { SourceGateway } from "./gateway.js";

export { syncs };

// 取り込む間隔と、失敗が続いたときの上限（sync.spec の判断表「次に取りに行くまで」）
const INTERVAL = Duration.minutes(1);
const MAX_BACKOFF = Duration.minutes(30);

export const backoffAfter = (failures: number) => Duration.min(Duration.times(INTERVAL, 2 ** failures), MAX_BACKOFF);

// Slack はトークンではなくブラウザのセッションでつなぐので、通らなくなったらセッションが切れたとする（account.spec の Problem）
const rejectedAs = (account: Account) => (account.origin.startsWith("slack://") ? "セッションが切れた" : "トークンが切れた");

export type SyncOutcome = { accountId: string; stream: string; result: "取り込めた" | "まだ" | "取り込めなかった" | "確かめてほしい"; changedTaskIds: ReadonlyArray<string> };

const app = { kind: "app" } as const;
const source = { kind: "source" } as const;
const user = { kind: "user" } as const;
const sync = { kind: "sync" } as const;

const decodeChanges = Schema.decodeUnknownEffect(ObservedChanges);
const decodePending = (record: Sync) =>
  decodeChanges(record.pending?.changes ?? []).pipe(Effect.mapError((error) => new StoreCorrupted({ taskId: `sync:${record.id}`, message: error.message })));

/** つないでいるアカウントのうち、時刻が来たものを取り込み、届いた事実を振り分ける（sync.spec の段階で進める） */
export class SyncRunner extends Context.Service<
  SyncRunner,
  {
    runOnce(): Effect.Effect<ReadonlyArray<SyncOutcome>, StoreCorrupted>;
    /** 起動したとき、取り込んでいるのまま残っていた取り込みを、すぐやり直すようにする */
    recover(): Effect.Effect<void, StoreCorrupted>;
    /** 一度に大量に消えたのを、ユーザーが確かめて反映する（id: 取り込みの記録。アカウント×種類ごと） */
    confirmRemoval(id: string): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 一度に大量に消えたのは間違いだとして、反映せずに止める */
    rejectRemoval(id: string): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 取り込んで未振り分けで置いた事実を振り分ける（Delivery.routePending。取り込みの回とは別に回す） */
    routePending(onRouted: (changedTaskIds: ReadonlyArray<string>) => Effect.Effect<void>): Effect.Effect<void, StoreCorrupted>;
    /** 取り込む範囲を変えた（account.spec の changeScope）。範囲の外になった事実は消し、広げたなら初めの取り込みからやり直す */
    rescope(accountId: string, outOfScope: ReadonlyArray<string>, widened: boolean): Effect.Effect<void, StoreCorrupted>;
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

      // 取りに行くのを待つあいだに、外す・つなぎ直す・後始末が記録を変えていることがあるので、保存の直前に読み直して当て直す（古い写しで上書きしない）
      const updateRunning = (id: string, change: (latest: Sync) => Effect.Effect<Sync>) =>
        lockSync(id)(
          Effect.gen(function* () {
            const latest = Option.getOrUndefined(yield* syncs.find(id));
            if (latest === undefined || latest.status !== "取り込んでいる") return;
            yield* syncs.save(yield* change(latest));
          }),
        );

      const begin = (account: Account, stream: string) =>
        lockSync(syncIdOf(account, stream))(
          Effect.gen(function* () {
            const id = syncIdOf(account, stream);
            const found = Option.getOrUndefined(yield* syncs.find(id));
            let record = found ?? (yield* Effect.orDie(startSync(app, account.id, stream, yield* nowIso, id)));
            if (record.status === "外した") record = yield* Effect.orDie(restart(record, app, yield* nowIso));
            const started = yield* start(record, app, yield* nowIso).pipe(Effect.option);
            if (Option.isNone(started)) {
              if (record !== found) yield* syncs.save(record);
              return started;
            }
            yield* syncs.save(started.value);
            return started;
          }),
        );

      const rejectStillConnected = (account: Account) =>
        Effect.gen(function* () {
          const latest = Option.getOrUndefined(yield* accounts.find(account.id));
          if (latest?.status === "つないでいる") yield* accounts.save(yield* Effect.orDie(rejectAccount(latest, sync, rejectedAs(latest))));
        });

      /**
       * カーソルを捨てたあとの初めの取り込みで、「あり」の事実のうち今回届かなかったものを消えたにする（捨てている間に閉じた・消えたものを取りこぼさないため。sync.spec の succeed）。
       * ほかの種類（見張りなど）にも見えている事実は、この種類から外すだけにする
       */
      const reconcileWith = (accountId: string, stream: string, fetchedChanges: ReadonlyArray<ObservedChange>) =>
        Effect.gen(function* () {
          const arrived = new Set(fetchedChanges.flatMap((change) => (change.kind === "upserted" ? [change.item.externalId] : [])));
          const removals: ObservedChange[] = [];
          const leaving: string[] = [];
          for (const { externalId, item } of yield* items.presentOf(accountId)) {
            if (arrived.has(externalId) || !item.streams.includes(stream)) continue;
            if (item.streams.every((other) => other === stream)) removals.push({ kind: "removed", externalId });
            else leaving.push(item.uri);
          }
          return { changes: [...fetchedChanges, ...removals], leaving };
        });

      /** 同じアカウントのほかの種類の、今のカーソル（保存の直前ではなく取りに行く前に読む。同じ回に先に取り込んだ種類の結果も見えるように） */
      const othersOf = (account: Account, stream: string) =>
        Effect.map(syncsOf(account), (all) => new Map(all.flatMap((other) => (other.stream === stream || other.record === undefined ? [] : [[other.stream, other.record.cursor] as const]))));

      const fetchAndApply = (account: Account, stream: string, started: Sync) =>
        Effect.gen(function* () {
          const outcome = (result: SyncOutcome["result"], changedTaskIds: ReadonlyArray<string> = []): SyncOutcome => ({ accountId: account.id, stream, result, changedTaskIds });
          const fetched = yield* gateway.fetch(account, started.cursor, { stream, others: yield* othersOf(account, stream) }).pipe(Effect.result);
          if (fetched._tag === "Failure") {
            const reason = fetched.failure.reason;
            if (reason === "トークンが通らない") {
              yield* updateRunning(started.id, (latest) => Effect.orDie(reject(latest, source)));
              yield* rejectStillConnected(account);
            } else if (reason === "カーソルが使えない") {
              const now = yield* nowIso;
              yield* updateRunning(started.id, (latest) => Effect.orDie(resetCursor(latest, source, now)));
            } else {
              // 回数の上限で Source が時刻を言ったなら、それより前に取りに行っても断られるだけなので、その時刻まで待つ（sync.spec の fail）
              const told = reason === "回数の上限" ? fetched.failure.retryAt : undefined;
              const retryAt = told ?? (yield* after(backoffAfter(started.failures + 1)));
              yield* updateRunning(started.id, (latest) => Effect.orDie(fail(latest, source, reason as SyncError, retryAt, fetched.failure.code ?? null)));
            }
            return outcome("取り込めなかった");
          }
          const { changes, leaving } = started.reconcile ? yield* reconcileWith(account.id, stream, fetched.success.changes) : { changes: fetched.success.changes, leaving: [] };
          const removed = changes.filter((change) => change.kind === "removed").length;
          const nextRunAt = yield* after(INTERVAL);
          const had = (yield* items.presentOf(account.id)).filter(({ item }) => item.streams.includes(stream)).length;
          // 権限の範囲が変わって空の一覧が返った などで、まとめて消さないよう、反映もカーソルも止めて確かめる
          if (massRemoval(had, removed) === "一度に大量に消えた") {
            yield* updateRunning(started.id, (latest) => Effect.orDie(succeed(latest, source, "一度に大量に消えた", fetched.success.nextCursor, nextRunAt, changes)));
            return outcome("確かめてほしい");
          }
          const changed = yield* delivery.deliver(yield* ingestor.ingest(account.id, changes));
          for (const uri of leaving) yield* ingestor.leave(uri, stream);
          // カーソルは、変化を事実に反映したあとで進める（反映だけが失敗して取りこぼさないように。sync.spec）
          yield* updateRunning(started.id, (latest) => Effect.orDie(succeed(latest, source, "ふつう", fetched.success.nextCursor, nextRunAt)));
          return outcome("取り込めた", changed);
        });

      const runStream = (account: Account, stream: string) =>
        Effect.gen(function* () {
          const started = yield* begin(account, stream);
          if (Option.isNone(started)) return { accountId: account.id, stream, result: "まだ", changedTaskIds: [] } as SyncOutcome;
          // 取り込んでいるのまま抜けると、次の回の start が断られ続けるので、カーソルを進めずに待っているへ戻す（sync.spec の interrupt）
          const backToWaiting = Effect.gen(function* () {
            const now = yield* nowIso;
            yield* updateRunning(started.value.id, (latest) => Effect.orDie(interrupt(latest, app, now)));
          }).pipe(Effect.ignore);
          return yield* fetchAndApply(account, stream, started.value).pipe(Effect.onError(() => backToWaiting));
        });

      /** 種類ごとに取り込む（片方の失敗・確かめ・カーソルを捨てるのは、もう片方に効かせない。sync.spec: アカウント×種類ごとに 1 つ） */
      const runAccount = (account: Account) =>
        Effect.gen(function* () {
          const outcomes: SyncOutcome[] = [];
          for (const stream of streamsOf(account)) {
            // 先の種類でトークンが通らなかった・その間に外されたなら、同じ回のほかの種類は取りに行かない（通らないセッションを送り続けない）
            const latest = Option.getOrUndefined(yield* accounts.find(account.id));
            if (latest?.status !== "つないでいる") break;
            outcomes.push(yield* runStream(account, stream));
          }
          return outcomes;
        });

      const runOnce = () =>
        Effect.gen(function* () {
          const all = yield* accounts.all();
          // 外したアカウントは取り込まない（カーソルは残し、戻してつないだら続きから取り込む）
          for (const account of all.filter((a) => a.status === "外した")) {
            for (const { record } of yield* syncsOf(account)) if (record !== undefined && record.status !== "外した") yield* syncs.save(yield* Effect.orDie(end(record, app)));
          }
          return (yield* Effect.forEach(all.filter((a) => a.status === "つないでいる"), runAccount)).flat();
        }).pipe(Effect.provideService(DocumentStore, docs));

      const recover = () =>
        Effect.gen(function* () {
          for (const record of (yield* syncs.all()).filter((s) => s.status === "取り込んでいる")) {
            const now = yield* nowIso;
            yield* updateRunning(record.id, (latest) => Effect.orDie(interrupt(latest, app, now)));
          }
        }).pipe(Effect.provideService(DocumentStore, docs));

      const confirmRemoval = (id: string) =>
        lockSync(id)(
          Effect.gen(function* () {
            const record = Option.getOrUndefined(yield* syncs.find(id));
            if (record === undefined) return { ok: false, reason: "取り込みが見つかりません" } as const;
            const confirmed = yield* confirmSyncRemoval(record, user, yield* after(INTERVAL)).pipe(Effect.result);
            if (confirmed._tag === "Failure") return { ok: false, reason: confirmed.failure.reason } as const;
            const changes = yield* decodePending(record);
            yield* delivery.deliver(yield* ingestor.ingest(accountIdOf(record), changes));
            yield* syncs.save(confirmed.success);
            return { ok: true, value: null } as const;
          }),
        ).pipe(Effect.provideService(DocumentStore, docs));

      const rejectRemoval = (id: string) =>
        lockSync(id)(
          Effect.gen(function* () {
            const record = Option.getOrUndefined(yield* syncs.find(id));
            if (record === undefined) return { ok: false, reason: "取り込みが見つかりません" } as const;
            const rejected = yield* rejectSyncRemoval(record, user).pipe(Effect.result);
            if (rejected._tag === "Failure") return { ok: false, reason: rejected.failure.reason } as const;
            yield* syncs.save(rejected.success);
            return { ok: true, value: null } as const;
          }),
        ).pipe(Effect.provideService(DocumentStore, docs));

      const rescope = (accountId: string, outOfScope: ReadonlyArray<string>, widened: boolean) =>
        lockSync(accountId)(
          Effect.gen(function* () {
            if (outOfScope.length > 0)
              yield* delivery.deliver(yield* ingestor.ingest(accountId, outOfScope.map((externalId) => ({ kind: "removed", externalId, reason: "範囲の外になった" }) as const)));
            if (!widened) return;
            const record = Option.getOrUndefined(yield* syncs.find(accountId));
            if (record === undefined) return;
            // 取り込んでいる最中・確かめ待ちなら、カーソルを捨てずにそのまま（次に待っているに戻ったときの範囲で取り込む）
            const rescoped = yield* rescopeSync(record, app, yield* nowIso).pipe(Effect.option);
            if (Option.isSome(rescoped)) yield* syncs.save(rescoped.value);
          }),
        ).pipe(Effect.provideService(DocumentStore, docs));

      return SyncRunner.of({ runOnce, recover, confirmRemoval, rejectRemoval, rescope, routePending: (onRouted) => delivery.routePending(onRouted) });
    }),
  );
}
