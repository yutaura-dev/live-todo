import { Effect, Schema } from "effect";
import { guard } from "../denied.js";
import { type Definition, DefinitionSchema } from "../plan/plan.js";
import { type Latest, Schedule, validSchedule } from "./occurrence.js";

// specs/recurring-task.spec.ts の定期の Task の決まり

export const RecurringStatus = Schema.Literals(["使っている", "止めている", "消した"]);
export const RecurringSchedule = Schema.Struct({ rule: Schedule, advanceDays: Schema.Number, dueAfterDays: Schema.NullOr(Schema.Number) });
export type RecurringSchedule = typeof RecurringSchedule.Type;

export const RecurringTask = Schema.Struct({
  id: Schema.String,
  status: RecurringStatus,
  title: Schema.String,
  note: Schema.String,
  template: Schema.Array(DefinitionSchema),
  schedule: RecurringSchedule,
  /** 最後に作った（または見送った）回の予定日。同じ回を二度作らないための記録 */
  lastOccurrence: Schema.NullOr(Schema.String),
});
export type RecurringTask = typeof RecurringTask.Type;
export type RecurringContent = { readonly title: string; readonly note: string; readonly template: ReadonlyArray<Definition>; readonly schedule: RecurringSchedule };
export type RecurringActor = { readonly kind: "user" } | { readonly kind: "app" };
/** 直近の回の作る日をもう過ぎていたとき、その回を作るか見送るか */
export type LatestChoice = "作る" | "見送る";

/** spec の不変条件を、入力の検証として断る（画面から届く値なので） */
const validate = (ensure: ReturnType<typeof guard>, content: RecurringContent) =>
  Effect.gen(function* () {
    yield* ensure(content.title.trim() !== "", "タイトルが要る");
    yield* ensure(validSchedule(content.schedule.rule, content.schedule.advanceDays, content.schedule.dueAfterDays), "決まり方の日付・前倒し・期日が正しくない");
    // 毎回同じものを写すので、決まった日付を持ち込まない（期日は dueAfterDays で付ける）
    yield* ensure(content.template.every((definition) => definition.due === null), "ひな形は期日を持たない");
  });

const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a >= b ? a : b);
const skipped = (task: RecurringTask, latest: LatestChoice, latestOccurrence: string | null) => (latest === "見送る" ? later(task.lastOccurrence, latestOccurrence) : task.lastOccurrence);

export const defineRecurring = Effect.fn("RecurringTask.initial")(function* (actor: RecurringActor, content: RecurringContent & { readonly id: string }, latest: LatestChoice, latestOccurrence: string | null) {
  const ensure = guard("recurring-task", "initial");
  yield* ensure(actor.kind === "user", "ユーザーだけ（AI の下書きは、ユーザーが承認してから）");
  yield* validate(ensure, content);
  const task: RecurringTask = {
    id: content.id,
    status: "使っている",
    title: content.title.trim(),
    note: content.note,
    template: [...content.template],
    schedule: content.schedule,
    lastOccurrence: latest === "見送る" ? latestOccurrence : null,
  };
  return task;
});

/** 直近の回をまだ作っていないので、作る（1 時間おきの確かめで） */
export const createOccurrence = Effect.fn("RecurringTask.create")(function* (task: RecurringTask, actor: RecurringActor, due: Latest, occurrence: string) {
  const ensure = guard("recurring-task", "create");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(task.status === "使っている", "使っているときだけ");
  yield* ensure(due === "作る回がある", "直近の回をまだ作っていないときだけ");
  return { ...task, lastOccurrence: occurrence };
});

/** 予告から「今すぐ作る」。occurrence は次の回 */
export const createNow = Effect.fn("RecurringTask.createNow")(function* (task: RecurringTask, actor: RecurringActor, due: Latest, preview: "出す" | "出さない", occurrence: string) {
  const ensure = guard("recurring-task", "createNow");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.status === "使っている", "使っているときだけ");
  yield* ensure(due === "作る回はない", "直近の回を作ったあとだけ（作り損ねた回があれば、先にそちらを作る）");
  yield* ensure(preview === "出す", "予告を出しているときだけ（次の回を作ったら予告は消えるので、次の次の回までは先に作らない）");
  return { ...task, lastOccurrence: occurrence };
});

/** 決まりを直す。直しても、最後に作った回は戻さない */
export const edit = Effect.fn("RecurringTask.edit")(function* (task: RecurringTask, actor: RecurringActor, content: RecurringContent, latest: LatestChoice, latestOccurrence: string | null) {
  const ensure = guard("recurring-task", "edit");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.status !== "消した", "消していないときだけ");
  yield* validate(ensure, content);
  return { ...task, title: content.title.trim(), note: content.note, template: [...content.template], schedule: content.schedule, lastOccurrence: skipped(task, latest, latestOccurrence) };
});

export const pause = Effect.fn("RecurringTask.pause")(function* (task: RecurringTask, actor: RecurringActor) {
  const ensure = guard("recurring-task", "pause");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.status === "使っている", "使っているときだけ");
  return { ...task, status: "止めている" as const };
});

/** また使う。止めていた間の回は、まとめて作らない */
export const resume = Effect.fn("RecurringTask.resume")(function* (task: RecurringTask, actor: RecurringActor, latest: LatestChoice, latestOccurrence: string | null) {
  const ensure = guard("recurring-task", "resume");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.status === "止めている", "止めているときだけ");
  return { ...task, status: "使っている" as const, lastOccurrence: skipped(task, latest, latestOccurrence) };
});

/** 消す（作った Task は残す） */
export const remove = Effect.fn("RecurringTask.remove")(function* (task: RecurringTask, actor: RecurringActor) {
  const ensure = guard("recurring-task", "remove");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.status !== "消した", "消していないときだけ");
  return { ...task, status: "消した" as const };
});
