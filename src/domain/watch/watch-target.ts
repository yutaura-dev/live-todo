import { DateTime, Duration, Effect, Schema } from "effect";
import { guard } from "../denied.js";

// specs/watch-target.spec.ts の WatchTarget

export const WatchReason = Schema.Literals(["関わっている", "待っている", "両方", "最後に確かめる", "見張らない"]);
export type WatchReason = typeof WatchReason.Type;

/** 待っている Action Item（Action Item の ID は Task の中でだけ一意なので、Task と組で指す） */
export const WaitingItem = Schema.Struct({ taskId: Schema.String, actionItemId: Schema.String });
export type WaitingItem = typeof WaitingItem.Type;

export const WatchTarget = Schema.Struct({
  /** 見張る対象の識別子（同じ対象は 1 つだけ持つので、そのまま ID にする） */
  id: Schema.String,
  reason: WatchReason,
  intervalMs: Schema.Number,
  waitingItems: Schema.Array(WaitingItem),
  revision: Schema.NullOr(Schema.String),
  fingerprint: Schema.NullOr(Schema.String),
  paused: Schema.Boolean,
  nextCheckAt: Schema.String,
});
export type WatchTarget = typeof WatchTarget.Type;

export type WatchActor = { readonly kind: "sync" } | { readonly kind: "app" } | { readonly kind: "user" } | { readonly kind: "agent" };
export type Change = "変わらない" | "変わった" | "分からない値がある";

const INITIAL_MS = 5 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const restart = (now: string) => ({ intervalMs: INITIAL_MS, nextCheckAt: now });
const inList = (reason: WatchReason) => reason === "関わっている" || reason === "両方";
const sameItem = (a: WaitingItem, b: WaitingItem) => a.taskId === b.taskId && a.actionItemId === b.actionItemId;
const byKey = (a: WaitingItem, b: WaitingItem) => (a.taskId + a.actionItemId).localeCompare(b.taskId + b.actionItemId);

/** 判断表「次の確認の間隔」。待っている Action Item があれば Task が先へ進めないので、上限を短くする */
export function nextInterval(currentMs: number, change: Change, reason: WatchReason): number {
  const max = reason === "関わっている" || reason === "最後に確かめる" ? 24 * HOUR : HOUR;
  if (change === "変わった") return INITIAL_MS;
  if (change === "分からない値がある") return currentMs;
  return Math.min(currentMs * 2, max);
}

/** 見張りを始める（関わっている対象が一覧に初めて現れた・待つ条件の Action Item ができた） */
export const startWatching = Effect.fn("WatchTarget.start")(function* (actor: WatchActor, reason: "関わっている" | "待っている", subjectUri: string, items: ReadonlyArray<WaitingItem>, now: string) {
  yield* guard("watch-target", "initial")(actor.kind === "sync", "同期だけ");
  return { id: subjectUri, reason, ...restart(now), waitingItems: [...items].sort(byKey), revision: null, fingerprint: null, paused: false } satisfies WatchTarget as WatchTarget;
});

export const listed = Effect.fn("WatchTarget.listed")(function* (target: WatchTarget, actor: WatchActor, now: string) {
  const ensure = guard("watch-target", "listed");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(!inList(target.reason), "一覧に載っていないときだけ");
  return target.waitingItems.length > 0 ? { ...target, reason: "両方" as const } : { ...target, ...restart(now), reason: "関わっている" as const };
});

/** 一覧から外れる。理由によらずすぐ確かめる（merge されて一覧から消えたのを、取りこぼさないため） */
export const unlisted = Effect.fn("WatchTarget.unlisted")(function* (target: WatchTarget, actor: WatchActor, now: string) {
  const ensure = guard("watch-target", "unlisted");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(inList(target.reason), "一覧に載っているときだけ");
  return { ...target, ...restart(now), reason: target.waitingItems.length > 0 ? ("待っている" as const) : ("最後に確かめる" as const) };
});

/** 待つ Action Item が増える。待つ人が増えたので、早く気づけるよう間隔を最初に戻す */
export const addWaiter = Effect.fn("WatchTarget.addWaiter")(function* (target: WatchTarget, actor: WatchActor, item: WaitingItem, now: string) {
  yield* guard("watch-target", "addWaiter")(actor.kind === "sync", "同期だけ");
  if (target.waitingItems.some((w) => sameItem(w, item))) return target;
  return { ...target, ...restart(now), reason: inList(target.reason) ? ("両方" as const) : ("待っている" as const), waitingItems: [...target.waitingItems, item].sort(byKey) };
});

export const removeWaiter = Effect.fn("WatchTarget.removeWaiter")(function* (target: WatchTarget, actor: WatchActor, item: WaitingItem) {
  const ensure = guard("watch-target", "removeWaiter");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(target.waitingItems.some((w) => sameItem(w, item)), "その Action Item が待っているときだけ");
  const rest = target.waitingItems.filter((w) => !sameItem(w, item));
  const reason: WatchReason = rest.length > 0 ? target.reason : target.reason === "両方" ? "関わっている" : "見張らない";
  return { ...target, reason, waitingItems: rest };
});

export const revisionChanged = Effect.fn("WatchTarget.revisionChanged")(function* (target: WatchTarget, actor: WatchActor, now: string) {
  const ensure = guard("watch-target", "revisionChanged");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(inList(target.reason), "一覧に載っている対象だけ");
  return { ...target, ...restart(now) };
});

/** 詳細を取って確かめた。分からない値があるときは、前に確かめた結果を引き継ぐ */
export const check = Effect.fn("WatchTarget.check")(function* (target: WatchTarget, actor: WatchActor, now: string, change: Change, fingerprint: string | null) {
  const ensure = guard("watch-target", "check");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(target.reason !== "見張らない", "見張っているときだけ");
  yield* ensure(!target.paused, "止めていないときだけ（つなぎ直しが要るアカウントの対象は確かめない）");
  yield* ensure(now >= target.nextCheckAt, "次に確かめる時刻を過ぎたときだけ");
  const intervalMs = nextInterval(target.intervalMs, change, target.reason);
  return {
    ...target,
    intervalMs,
    nextCheckAt: DateTime.formatIso(DateTime.addDuration(DateTime.makeUnsafe(now), Duration.millis(intervalMs))),
    fingerprint: change === "分からない値がある" ? target.fingerprint : fingerprint,
    reason: target.reason === "最後に確かめる" ? ("見張らない" as const) : target.reason,
  };
});

export const pause = Effect.fn("WatchTarget.pause")(function* (target: WatchTarget, actor: WatchActor) {
  const ensure = guard("watch-target", "pause");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(!target.paused, "止めていないときだけ");
  return { ...target, paused: true };
});

export const resume = Effect.fn("WatchTarget.resume")(function* (target: WatchTarget, actor: WatchActor, now: string) {
  const ensure = guard("watch-target", "resume");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(target.paused, "止めているときだけ");
  return { ...target, paused: false, nextCheckAt: now };
});

export const drop = Effect.fn("WatchTarget.drop")(function* (target: WatchTarget, actor: WatchActor) {
  const ensure = guard("watch-target", "drop");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(target.reason !== "見張らない", "見張っているときだけ");
  return { ...target, reason: "見張らない" as const, waitingItems: [], paused: false };
});
