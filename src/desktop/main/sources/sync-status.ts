import { DateTime, Duration, Effect, Option, Schema } from "effect";
import type { Account } from "../../../domain/account/account.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";

/** 取り込みの回の記録（specs/sync-run.value.ts）。見せるためだけのもので、取り込みの段階やカーソルを変えない。本文やトークンは持たない */
export const SyncRun = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  syncId: Schema.String,
  result: Schema.Literals(["取り込めた", "取り込めなかった", "一度に大量に消えた"]),
  reason: Schema.NullOr(Schema.String),
  added: Schema.Number,
  changed: Schema.Number,
  removed: Schema.Number,
});
export type SyncRun = typeof SyncRun.Type;

export const syncRuns = documentsOf("sync-run", SyncRun);

/** 残す数（sync.spec）。1 分おきに 5 種類を取り込むと、およそ 1 時間半ぶん */
export const SYNC_RUN_LIMIT = 500;
// 消すのは数十回に 1 回にする（毎回すべての記録を読み直すと、取り込みのたびに重くなるため）
const PRUNE_EVERY = 25;

export const keepNewestSyncRuns = (limit: number) =>
  Effect.gen(function* () {
    const docs = yield* DocumentStore;
    for (const old of (yield* syncRuns.all()).toSorted((a, b) => b.at.localeCompare(a.at)).slice(limit)) yield* docs.remove("sync-run", old.id);
  });

let savedSincePrune = 0;
/** 取り込みの回を 1 つ残す（ID は時刻と取り込みの記録で作る。同じ取り込みが同じ時刻に 2 回終わることはない） */
export const recordSyncRun = (run: Omit<SyncRun, "id">) =>
  Effect.gen(function* () {
    yield* syncRuns.save({ ...run, id: `${run.at}#${run.syncId}` });
    if (++savedSincePrune < PRUNE_EVERY) return;
    savedSincePrune = 0;
    yield* keepNewestSyncRuns(SYNC_RUN_LIMIT);
  });

/** 取り込む間隔（specs/sync-interval.value.ts）。Source ごとに 1 つ持つ */
export const INTERVAL_CHOICES = [1, 2, 3, 5, 10, 15] as const;
export const DEFAULT_INTERVAL_MINUTES = 1;
const SyncIntervalRecord = Schema.Struct({ id: Schema.String, minutes: Schema.Literals(INTERVAL_CHOICES) });
export const syncIntervals = documentsOf("sync-interval", SyncIntervalRecord);

/** アカウントの Source（origin の頭。github・slack・gmail） */
export const sourceOf = (account: Pick<Account, "origin">) => account.origin.split("://")[0] ?? "";

export const intervalMinutesOf = (source: string) => Effect.map(syncIntervals.find(source), (found) => Option.match(found, { onNone: () => DEFAULT_INTERVAL_MINUTES, onSome: (record) => record.minutes as number }));

export const isIntervalChoice = (minutes: number): minutes is (typeof INTERVAL_CHOICES)[number] => (INTERVAL_CHOICES as ReadonlyArray<number>).includes(minutes);

/** 間隔を変えたあとの次の予定（最後に取り込めた時刻＋新しい間隔。まだ取り込めていない・もう過ぎているなら今。sync.spec） */
export const rescheduledAt = (lastSucceededAt: string | null, minutes: number, now: DateTime.Utc) => {
  if (lastSucceededAt === null) return DateTime.formatIso(now);
  const next = DateTime.addDuration(DateTime.makeUnsafe(lastSucceededAt), Duration.minutes(minutes));
  return DateTime.formatIso(DateTime.isLessThan(next, now) ? now : next);
};
