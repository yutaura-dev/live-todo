import { Context, DateTime, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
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
import { routings } from "../ingest/router.js";
import type { Ingested } from "../ingest/ingestor.js";
import { intervalMinutesOf, isIntervalChoice, recordSyncRun, rescheduledAt, sourceOf, syncIntervals, syncRuns, type SyncRun } from "./sync-status.js";
import { Ingestor, type ObservedChange, ObservedChanges } from "../ingest/ingestor.js";
import { accounts } from "./account-service.js";
import { SourceGateway } from "./gateway.js";
import type { Trend } from "../../../domain/sync/routing-trend.js";
import { recordBacklog } from "./routing-backlog.js";

export { syncs };

// 失敗が続いたときの上限（sync.spec の判断表「次に取りに行くまで」）。間隔そのものは Source ごとに選ぶ（sync-interval.value.ts）
const MAX_BACKOFF = Duration.minutes(30);
/** 1 回の取り込みの回が、終わらないアカウントを待つ長さ。過ぎたら、終わったアカウントの結果だけで回を返す */
const ACCOUNT_WAIT = Duration.seconds(20);

export const backoffAfter = (failures: number, interval: Duration.Duration = Duration.minutes(1)) => Duration.min(Duration.times(interval, 2 ** failures), MAX_BACKOFF);

/** 取り込みの様子の画面に渡す、取り込み 1 つ（アカウント×種類） */
export type SyncStreamView = {
  id: string;
  accountLabel: string;
  source: string;
  stream: string;
  status: Sync["status"];
  lastSucceededAt: string | null;
  nextRunAt: string;
  failures: number;
  lastError: string | null;
  intervalMinutes: number;
  accountProblem: string | null;
  pendingRemoved: number | null;
};
export type SyncStatusView = { now: string; routingPending: number; routingTrend: Trend; intervals: ReadonlyArray<{ source: string; minutes: number }>; streams: ReadonlyArray<SyncStreamView> };

const countsOf = (ingested: ReadonlyArray<Ingested>) => ({
  added: ingested.filter((entry) => entry.event === "appeared" || entry.event === "restored").length,
  changed: ingested.filter((entry) => entry.event === "changed").length,
  removed: ingested.filter((entry) => entry.event === "removed").length,
});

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
    /** 取り込む種類を範囲から外した・戻した（account.spec の changeScope → sync.spec の end / restart）。戻したら初めの取り込みからやり直す */
    setStream(accountId: string, stream: string, included: boolean): Effect.Effect<void, StoreCorrupted>;
    /** Source の取り込む間隔を選ぶ。待っている取り込みの次の予定を置き直す（sync.spec） */
    setInterval(source: string, minutes: number): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 取り込みの様子（つないでいる・つなぎ直しが要るアカウントの、種類ごとの取り込みと、振り分け待ちの数） */
    status(): Effect.Effect<SyncStatusView, StoreCorrupted>;
    /** 取り込みの回の記録（新しい順） */
    runs(): Effect.Effect<ReadonlyArray<SyncRun>, StoreCorrupted>;
    /** 振り分け待ちの数を数えて記録する（画面を開いていなくても推移が途切れないよう、振り分けの回ごとに呼ぶ。routing-backlog.value） */
    recordBacklog(): Effect.Effect<Trend, StoreCorrupted>;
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
          const interval = Duration.minutes(yield* intervalMinutesOf(sourceOf(account)));
          // 回の記録は見せるためだけのものなので、残せなくても取り込みは止めない
          const record = (run: Pick<SyncRun, "result" | "reason" | "added" | "changed" | "removed">) =>
            Effect.gen(function* () {
              yield* recordSyncRun({ ...run, at: yield* nowIso, syncId: started.id });
            }).pipe(Effect.provideService(DocumentStore, docs), Effect.catchCause((cause) => Effect.logWarning("取り込みの回を残せなかった", cause)));
          const fetched = yield* gateway.fetch(account, started.cursor, { stream, others: yield* othersOf(account, stream) }).pipe(Effect.result);
          if (fetched._tag === "Failure") {
            const reason = fetched.failure.reason;
            yield* record({ result: "取り込めなかった", reason, added: 0, changed: 0, removed: 0 });
            if (reason === "トークンが通らない") {
              yield* updateRunning(started.id, (latest) => Effect.orDie(reject(latest, source)));
              yield* rejectStillConnected(account);
            } else if (reason === "カーソルが使えない") {
              const now = yield* nowIso;
              yield* updateRunning(started.id, (latest) => Effect.orDie(resetCursor(latest, source, now)));
            } else {
              // 回数の上限で Source が時刻を言ったなら、それより前に取りに行っても断られるだけなので、その時刻まで待つ（sync.spec の fail）
              const told = reason === "回数の上限" ? fetched.failure.retryAt : undefined;
              const retryAt = told ?? (yield* after(backoffAfter(started.failures + 1, interval)));
              yield* updateRunning(started.id, (latest) => Effect.orDie(fail(latest, source, reason as SyncError, retryAt, fetched.failure.code ?? null)));
            }
            return outcome("取り込めなかった");
          }
          const { changes, leaving } = started.reconcile ? yield* reconcileWith(account.id, stream, fetched.success.changes) : { changes: fetched.success.changes, leaving: [] };
          const removed = changes.filter((change) => change.kind === "removed").length;
          const nextRunAt = yield* after(interval);
          const now = yield* nowIso;
          const had = (yield* items.presentOf(account.id)).filter(({ item }) => item.streams.includes(stream)).length;
          // 権限の範囲が変わって空の一覧が返った などで、まとめて消さないよう、反映もカーソルも止めて確かめる
          if (massRemoval(had, removed) === "一度に大量に消えた") {
            yield* updateRunning(started.id, (latest) => Effect.orDie(succeed(latest, source, "一度に大量に消えた", fetched.success.nextCursor, nextRunAt, now, changes)));
            yield* record({ result: "一度に大量に消えた", reason: null, added: 0, changed: 0, removed });
            return outcome("確かめてほしい");
          }
          const ingested = yield* ingestor.ingest(account.id, changes);
          const changed = yield* delivery.deliver(ingested);
          const left: Ingested[] = [];
          for (const uri of leaving) left.push(...(yield* ingestor.leave(uri, stream)));
          // カーソルは、変化を事実に反映したあとで進める（反映だけが失敗して取りこぼさないように。sync.spec）
          yield* updateRunning(started.id, (latest) => Effect.orDie(succeed(latest, source, "ふつう", fetched.success.nextCursor, nextRunAt, now)));
          yield* record({ result: "取り込めた", reason: null, ...countsOf([...ingested, ...left]) });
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

      // アカウントごとに別々に取り込む（sync.spec）。Slack の初めの取り込みのように長くかかるアカウントを、ほかのアカウントが待たないため。
      // 取り込んでいるアカウントは、前の回が終わるまで次を始めない
      const running = new Map<string, Fiber.Fiber<unknown>>();
      const finished: Array<Exit.Exit<ReadonlyArray<SyncOutcome>, StoreCorrupted>> = [];

      const runOnce = () =>
        Effect.gen(function* () {
          const all = yield* accounts.all();
          // 外したアカウントは取り込まない（カーソルは残し、戻してつないだら続きから取り込む）
          for (const account of all.filter((a) => a.status === "外した")) {
            for (const { record } of yield* syncsOf(account)) if (record !== undefined && record.status !== "外した") yield* syncs.save(yield* Effect.orDie(end(record, app)));
          }
          for (const account of all.filter((a) => a.status === "つないでいる")) {
            if (running.has(account.id)) continue;
            const fiber = yield* Effect.forkDetach(
              runAccount(account).pipe(
                Effect.exit,
                Effect.tap((exit) => Effect.sync(() => finished.push(exit))),
                Effect.ensuring(Effect.sync(() => running.delete(account.id))),
              ),
            );
            running.set(account.id, fiber);
          }
          // 回は、すべてのアカウントが終わるか、少し待ったら返す（終わらないアカウントは続けて取り込み、その結果は次の回に返す）
          yield* Effect.raceFirst(Effect.forEach([...running.values()], Fiber.await, { discard: true }), Effect.sleep(ACCOUNT_WAIT));
          const exits = finished.splice(0);
          const outcomes: SyncOutcome[] = [];
          for (const exit of exits) {
            if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
            outcomes.push(...exit.value);
          }
          return outcomes;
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
            const account = Option.getOrUndefined(yield* accounts.find(accountIdOf(record)));
            const interval = Duration.minutes(account === undefined ? 1 : yield* intervalMinutesOf(sourceOf(account)));
            const confirmed = yield* confirmSyncRemoval(record, user, yield* after(interval), yield* nowIso).pipe(Effect.result);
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

      const setStream = (accountId: string, stream: string, included: boolean) =>
        Effect.gen(function* () {
          const account = Option.getOrUndefined(yield* accounts.find(accountId));
          if (account === undefined) return;
          const id = syncIdOf(account, stream);
          yield* lockSync(id)(
            Effect.gen(function* () {
              const record = Option.getOrUndefined(yield* syncs.find(id));
              // まだ始めていない種類は、次の回に初めの取り込みから始まる
              if (record === undefined) return;
              const now = yield* nowIso;
              if (!included) {
                const ended = yield* end(record, app).pipe(Effect.option);
                if (Option.isSome(ended)) yield* syncs.save(ended.value);
                return;
              }
              const restarted = record.status === "外した" ? Option.getOrElse(yield* restart(record, app, now).pipe(Effect.option), () => record) : record;
              const rescoped = yield* rescopeSync(restarted, app, now).pipe(Effect.option);
              yield* syncs.save(Option.getOrElse(rescoped, () => restarted));
            }),
          );
        }).pipe(Effect.provideService(DocumentStore, docs));

      const setInterval = (source: string, minutes: number) =>
        Effect.gen(function* () {
          if (!isIntervalChoice(minutes)) return { ok: false, reason: "間隔は 1・2・3・5・10・15 分から選んでください" } as const;
          yield* syncIntervals.save({ id: source, minutes });
          // 待っている取り込みだけ置き直す（取り込んでいる最中のものは、終わったときに新しい間隔で次を決める）
          for (const account of (yield* accounts.all()).filter((a) => a.status === "つないでいる" && sourceOf(a) === source)) {
            for (const { id } of yield* syncsOf(account)) {
              yield* lockSync(id)(
                Effect.gen(function* () {
                  const latest = Option.getOrUndefined(yield* syncs.find(id));
                  if (latest === undefined || latest.status !== "待っている" || latest.failures > 0) return;
                  yield* syncs.save({ ...latest, nextRunAt: rescheduledAt(latest.lastSucceededAt ?? null, minutes, yield* DateTime.now) });
                }),
              );
            }
          }
          return { ok: true, value: null } as const;
        }).pipe(Effect.provideService(DocumentStore, docs));

      const status = () =>
        Effect.gen(function* () {
          const now = yield* nowIso;
          const shown = (yield* accounts.all()).filter((a) => a.status === "つないでいる" || a.status === "つなぎ直しが要る");
          const sources = [...new Set(shown.map(sourceOf))];
          const minutes = new Map<string, number>();
          for (const source of sources) minutes.set(source, yield* intervalMinutesOf(source));
          const streams: SyncStreamView[] = [];
          for (const account of shown) {
            for (const { id, stream, record } of yield* syncsOf(account)) {
              const pendingRemoved = record?.status === "ユーザー待ち" ? (yield* decodePending(record)).filter((change) => change.kind === "removed").length : null;
              streams.push({
                id,
                accountLabel: account.label,
                source: sourceOf(account),
                stream,
                status: record?.status ?? "待っている",
                lastSucceededAt: record?.lastSucceededAt ?? null,
                nextRunAt: record?.nextRunAt ?? now,
                failures: record?.failures ?? 0,
                lastError: record?.lastError ?? null,
                intervalMinutes: minutes.get(sourceOf(account)) ?? 1,
                accountProblem: account.status === "つなぎ直しが要る" ? (account.problem ?? "理由が分からない") : null,
                pendingRemoved,
              });
            }
          }
          const routingPending = yield* countPending;
          const routingTrend = yield* recordBacklog(routingPending);
          return { now, routingPending, routingTrend, intervals: sources.map((source) => ({ source, minutes: minutes.get(source) ?? 1 })), streams } satisfies SyncStatusView;
        }).pipe(Effect.provideService(DocumentStore, docs));

      const countPending = Effect.map(routings.all(), (all) => all.filter((routing) => routing.status === "未振り分け").length);

      const recordPending = () => Effect.flatMap(countPending, recordBacklog).pipe(Effect.provideService(DocumentStore, docs));

      const runs = () =>
        Effect.gen(function* () {
          return (yield* syncRuns.all()).toSorted((a, b) => b.at.localeCompare(a.at));
        }).pipe(Effect.provideService(DocumentStore, docs));

      return SyncRunner.of({ runOnce, recover, confirmRemoval, rejectRemoval, rescope, setStream, setInterval, status, runs, recordBacklog: recordPending, routePending: (onRouted) => delivery.routePending(onRouted) });
    }),
  );
}
