import { Effect, Schema } from "effect";
import { guard } from "../denied.js";

// specs/sync.spec.ts の Sync（Source の取り込み 1 つ。アカウント×種類ごと）

export const SyncStatus = Schema.Literals(["待っている", "取り込んでいる", "ユーザー待ち", "止めている", "外した"]);
export const SyncError = Schema.Literals(["回数の上限", "ネットワーク", "Source のエラー", "想定外の応答"]);
export type SyncError = typeof SyncError.Type;

export const Sync = Schema.Struct({
  id: Schema.String,
  /** どのアカウントの取り込みか。種類ごとに記録を分ける前の記録は持たず、ID がアカウントの ID（accountIdOf で読む） */
  accountId: Schema.optionalKey(Schema.String),
  // 状態を持つ前に保存した記録も読めるよう、ない項目は既定の値で読む
  status: Schema.optionalKey(SyncStatus).pipe(Schema.withDecodingDefaultKey(Effect.succeed("待っている" as const))),
  stream: Schema.optionalKey(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed("通知"))),
  cursor: Schema.Unknown,
  nextRunAt: Schema.String,
  /** 最後に取り込めた時刻（まだ一度も取り込めていなければ null。持つ前に保存した記録も null で読む） */
  lastSucceededAt: Schema.optionalKey(Schema.NullOr(Schema.String)).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** 続けて取り込めなかった回数（次に取りに行くまでを延ばすのと、知らせるかに使う） */
  failures: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
  /** 最後に失敗したときに Source が言った理由のコード（Slack の missing_argument など）。持つ前に保存した記録は、コードなしとして読む */
  errorCode: Schema.optionalKey(Schema.NullOr(Schema.String)).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** 一度に大量に消えたので、確かめるまで反映を止めている変化と、そのあとのカーソル */
  pending: Schema.optionalKey(Schema.NullOr(Schema.Struct({ cursor: Schema.Unknown, changes: Schema.Unknown }))).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** カーソルを捨てたので、次に取り込めたときに「あり」の事実と突き合わせ、届かなかったものを消えたにする */
  reconcile: Schema.optionalKey(Schema.Boolean).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
});
export type Sync = typeof Sync.Type;
export const accountIdOf = (sync: Sync) => sync.accountId ?? sync.id;
export type SyncActor = { readonly kind: "app" } | { readonly kind: "source" } | { readonly kind: "user" };

/** アカウントをつないだので、取り込みを始める（すぐ初めの取り込みをする） */
export const startSync = Effect.fn("Sync.initial")(function* (actor: SyncActor, accountId: string, stream: string, now: string, id: string = accountId) {
  yield* guard("sync", "initial")(actor.kind === "app", "アプリだけ");
  return { id, accountId, status: "待っている", stream, cursor: null, nextRunAt: now, lastSucceededAt: null, failures: 0, lastError: null, errorCode: null, pending: null, reconcile: false } satisfies Sync as Sync;
});

export const start = Effect.fn("Sync.start")(function* (sync: Sync, actor: SyncActor, now: string) {
  const ensure = guard("sync", "start");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(sync.status === "待っている", "待っているときだけ");
  yield* ensure(now >= sync.nextRunAt, "次に取りに行く時刻を過ぎたときだけ");
  return { ...sync, status: "取り込んでいる" as const };
});

/** 取り込めた。一度に大量に消えたなら、変化とカーソルを預かってユーザーに確かめる（カーソルは進めない） */
export const succeed = Effect.fn("Sync.succeed")(function* (sync: Sync, actor: SyncActor, removal: "ふつう" | "一度に大量に消えた", cursor: unknown, nextRunAt: string, now: string, changes: unknown = null) {
  const ensure = guard("sync", "succeed");
  yield* ensure(actor.kind === "source", "Source だけ");
  yield* ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  if (removal === "一度に大量に消えた") return { ...sync, status: "ユーザー待ち" as const, pending: { cursor, changes } };
  return { ...sync, status: "待っている" as const, cursor, nextRunAt, lastSucceededAt: now, failures: 0, lastError: null, errorCode: null, reconcile: false };
});

export const fail = Effect.fn("Sync.fail")(function* (sync: Sync, actor: SyncActor, error: SyncError, nextRunAt: string, errorCode: string | null = null) {
  const ensure = guard("sync", "fail");
  yield* ensure(actor.kind === "source", "Source だけ");
  yield* ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "待っている" as const, nextRunAt, failures: sync.failures + 1, lastError: error, errorCode };
});

export const resetCursor = Effect.fn("Sync.resetCursor")(function* (sync: Sync, actor: SyncActor, now: string) {
  const ensure = guard("sync", "resetCursor");
  yield* ensure(actor.kind === "source", "Source だけ");
  yield* ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "待っている" as const, cursor: null, nextRunAt: now, reconcile: true };
});

export const confirmRemoval = Effect.fn("Sync.confirmRemoval")(function* (sync: Sync, actor: SyncActor, nextRunAt: string, now: string) {
  const ensure = guard("sync", "confirmRemoval");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(sync.status === "ユーザー待ち", "ユーザー待ちのときだけ");
  return { ...sync, status: "待っている" as const, cursor: sync.pending?.cursor ?? sync.cursor, nextRunAt, lastSucceededAt: now, failures: 0, lastError: null, errorCode: null, pending: null, reconcile: false };
});

/** 大量に消えたのは間違いだとする。そのまま次の回にやり直すと同じ消え方を確かめ続けるので、つなぎ直すまで止める */
export const rejectRemoval = Effect.fn("Sync.rejectRemoval")(function* (sync: Sync, actor: SyncActor) {
  const ensure = guard("sync", "rejectRemoval");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(sync.status === "ユーザー待ち", "ユーザー待ちのときだけ");
  return { ...sync, status: "止めている" as const, lastError: "想定外の応答", errorCode: null, pending: null };
});

export const reject = Effect.fn("Sync.reject")(function* (sync: Sync, actor: SyncActor) {
  const ensure = guard("sync", "reject");
  yield* ensure(actor.kind === "source", "Source だけ");
  yield* ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "止めている" as const, lastError: "トークンが通らない", errorCode: null };
});

export const interrupt = Effect.fn("Sync.interrupt")(function* (sync: Sync, actor: SyncActor, now: string) {
  const ensure = guard("sync", "interrupt");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "待っている" as const, nextRunAt: now };
});

export const resume = Effect.fn("Sync.resume")(function* (sync: Sync, actor: SyncActor, now: string) {
  const ensure = guard("sync", "resume");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(sync.status === "止めている", "止めているときだけ");
  return { ...sync, status: "待っている" as const, nextRunAt: now };
});

export const end = Effect.fn("Sync.end")(function* (sync: Sync, actor: SyncActor) {
  const ensure = guard("sync", "end");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(sync.status !== "外した", "外していないときだけ");
  return { ...sync, status: "外した" as const };
});

export const restart = Effect.fn("Sync.restart")(function* (sync: Sync, actor: SyncActor, now: string) {
  const ensure = guard("sync", "restart");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(sync.status === "外した", "外したときだけ");
  return { ...sync, status: "待っている" as const, nextRunAt: now };
});

export const rescope = Effect.fn("Sync.rescope")(function* (sync: Sync, actor: SyncActor, now: string) {
  const ensure = guard("sync", "rescope");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(sync.status === "待っている" || sync.status === "止めている", "待っている・止めているときだけ");
  return { ...sync, cursor: null, nextRunAt: now };
});

/** 判断表「取り込めないことを知らせるか」（3 回続けて取り込めなかったら。トークンが通らないなら 1 回目から） */
export const notifyFailure = (failures: number, reason: SyncError | "トークンが通らない"): "知らせる" | "知らせない" =>
  reason === "トークンが通らない" || failures >= 3 ? "知らせる" : "知らせない";

/** 判断表「待てば直るか」（Source のエラーと想定外の応答は、同じ求め方を繰り返しても同じように断られやすい） */
export const recoversByWaiting = (reason: SyncError): "待てば直る" | "直らないかもしれない" =>
  reason === "回数の上限" || reason === "ネットワーク" ? "待てば直る" : "直らないかもしれない";

/** 判断表「一度に大量に消えたか」（10 件以上で、あった件数の 5 割以上が一度に消えた） */
export const massRemoval = (had: number, removed: number): "ふつう" | "一度に大量に消えた" => (removed >= 10 && removed * 2 >= had ? "一度に大量に消えた" : "ふつう");

export type SyncStatus = typeof SyncStatus.Type;

/** 次に取りに行く時刻を、何分過ぎても始まらなければ止まっているかもしれないとするか */
export const STALL_MINUTES = 10;

/** 判断表「止まっていないか」（止めている・ユーザー待ち・外したものは、ほかの知らせで分かるので数えない） */
export const stalled = (status: SyncStatus, minutesLate: number): "知らせる" | "知らせない" =>
  status === "止めている" || status === "ユーザー待ち" || status === "外した" ? "知らせない" : minutesLate >= STALL_MINUTES ? "知らせる" : "知らせない";

export type RailTrouble = "AI を設定するまで止めている" | "つなぎ直しが要る" | "一度に大量に消えた" | "取り込めない" | "止まっているかもしれない" | "なし";

/** 判断表「レールで知らせる困りごと」（当てはまるもののうち、いちばん強いもの） */
export const railTrouble = (input: { AIが使えない: boolean; つなぎ直しが要る: boolean; 大量に消えた: boolean; 取り込めない: boolean; 止まっている: boolean }): RailTrouble => {
  if (input.AIが使えない) return "AI を設定するまで止めている";
  if (input.つなぎ直しが要る) return "つなぎ直しが要る";
  if (input.大量に消えた) return "一度に大量に消えた";
  if (input.取り込めない) return "取り込めない";
  if (input.止まっている) return "止まっているかもしれない";
  return "なし";
};

/** 判断表「レールに出す取り込みの様子」（oldest は画面の書き方にした時刻） */
export const railStatus = (input: { streams: number; waitingFirst: boolean; oldest: string; routingPending: number }): string => {
  if (input.streams === 0) return "アカウントをつなぐと取り込みを始めます";
  const synced = input.waitingFirst ? "初めの取り込みをしています" : `${input.oldest} に取り込みました`;
  return input.routingPending > 0 ? `${synced}・振り分け待ち ${input.routingPending} 件` : synced;
};
