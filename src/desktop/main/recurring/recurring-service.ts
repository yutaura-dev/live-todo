import { Context, DateTime, Effect, Layer, Option } from "effect";
import type { Denied } from "../../../domain/denied.js";
import { type Definition, fromDrafts } from "../../../domain/plan/plan.js";
import {
  addDays,
  validSchedule,
  latestOccurrence,
  nextOccurrence,
  occurrenceLabel,
  previewOf,
  scheduleLabel,
  shouldCreate,
} from "../../../domain/recurring/occurrence.js";
import {
  createNow as createNowRule,
  createOccurrence,
  defineRecurring,
  edit as editRule,
  type LatestChoice,
  pause as pauseRule,
  type RecurringSchedule,
  RecurringTask,
  remove as removeRule,
  resume as resumeRule,
} from "../../../domain/recurring/recurring-task.js";
import { approveRecurring, create, dismissRecurring, proposeRecurring, type Task } from "../../../domain/task/task.js";
import { recurringDraftWriting } from "../../../llm/generation/writings/index.js";
import { AiServices } from "../ai/ai-services.js";
import { taskMaterialOf } from "../materials.js";
import type { DueDate } from "../../../domain/values.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import type { RecurringPreview, RecurringView, Reply } from "../../shared/api.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { TaskIds } from "../task-service.js";

export const recurringTasks = documentsOf("recurring-task", RecurringTask);

/** 画面から届く決まりの中身。ひな形は手順の題の並び（人が済ませる Action Item にする） */
export type RecurringInput = { readonly title: string; readonly note: string; readonly steps: ReadonlyArray<string>; readonly schedule: RecurringSchedule };

const NOT_FOUND = "定期の Task が見つかりません";
const TASK_NOT_FOUND = "Task が見つかりません";
const DRAFT_FAILED = "AI が決まりの下書きを書けませんでした。もう一度頼むか、定期の画面で足してください";
/** 定期の Task から作った Task の回の印（「（12 月分）」）を外した、決まりのタイトル */
const baseTitle = (title: string) => title.replace(/（[^（）]*）$/, "").trim();
const user = { kind: "user" } as const;
const app = { kind: "app" } as const;

const templateOf = (steps: ReadonlyArray<string>): Definition[] =>
  steps.map((title) => title.trim()).filter((title) => title !== "").map((title) => ({ title, effort: "normal", due: null, completes: true, how: { type: "human" } }));
const contentOf = (input: RecurringInput) => ({ title: input.title, note: input.note, template: templateOf(input.steps), schedule: input.schedule });

/** 期日は、PC のタイムゾーンでのその日いっぱい */
const dueOn = (date: string, timeZone: string): DueDate => {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const start = DateTime.makeZonedUnsafe({ year, month, day, hour: 0, minute: 0, second: 0 }, { timeZone, adjustForTimeZone: true });
  const end = DateTime.makeZonedUnsafe({ year, month, day, hour: 23, minute: 59, second: 59 }, { timeZone, adjustForTimeZone: true });
  return { text: `${month} 月 ${day} 日まで`, earliest: DateTime.formatIso(start), latest: DateTime.formatIso(end), precision: "日" };
};

export class RecurringService extends Context.Service<
  RecurringService,
  {
    list(): Effect.Effect<ReadonlyArray<RecurringView>, StoreCorrupted>;
    /** この決まり方で直近の回が作る対象になるなら、その回（登録・直す・また使うときに、作るか見送るかを聞くため） */
    pending(id: string | null, schedule: RecurringSchedule): Effect.Effect<{ occurrence: string; label: string } | null, StoreCorrupted>;
    define(input: RecurringInput, latest: LatestChoice): Effect.Effect<Reply<{ id: string; created: ReadonlyArray<string> }>, StoreCorrupted>;
    edit(id: string, input: RecurringInput, latest: LatestChoice): Effect.Effect<Reply<{ id: string; created: ReadonlyArray<string> }>, StoreCorrupted>;
    pause(id: string): Effect.Effect<Reply<{ id: string; created: ReadonlyArray<string> }>, StoreCorrupted>;
    resume(id: string, latest: LatestChoice): Effect.Effect<Reply<{ id: string; created: ReadonlyArray<string> }>, StoreCorrupted>;
    remove(id: string): Effect.Effect<Reply<{ id: string; created: ReadonlyArray<string> }>, StoreCorrupted>;
    createNow(id: string): Effect.Effect<Reply<{ id: string; created: ReadonlyArray<string> }>, StoreCorrupted>;
    /** 直近の回をまだ作っていない決まりから、Task を作る（1 時間おき）。作った Task の ID を返す */
    check(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
    previews(): Effect.Effect<ReadonlyArray<RecurringPreview>, StoreCorrupted>;
    /** Task から、定期の Task にする下書きを Generation に書かせて Task に置く（task.spec の proposeRecurring） */
    draftFrom(taskId: string): Effect.Effect<Reply<{ taskId: string }>, StoreCorrupted>;
    /** 下書きを（直したうえで）承認して決まりを作り、下書きを消す */
    approveDraft(taskId: string, input: RecurringInput, latest: LatestChoice): Effect.Effect<Reply<{ id: string; created: ReadonlyArray<string>; taskId: string }>, StoreCorrupted>;
    dismissDraft(taskId: string): Effect.Effect<Reply<{ taskId: string }>, StoreCorrupted>;
  }
>()("live-todo/desktop/RecurringService") {
  static readonly layer = Layer.effect(
    RecurringService,
    Effect.gen(function* () {
      const documents = yield* DocumentStore;
      const tasks = yield* TaskStore;
      const ids = yield* TaskIds;
      const calendar = yield* Calendar;
      const prioritizer = yield* Prioritizer;
      const ai = yield* AiServices;
      const withDocs = <A, E>(effect: Effect.Effect<A, E, DocumentStore>) => Effect.provideService(effect, DocumentStore, documents);
      const save = (rule: RecurringTask) => withDocs(recurringTasks.save(rule));

      const stateOf = (rule: RecurringTask, today: string) => {
        const latest = latestOccurrence(rule.schedule.rule, rule.schedule.advanceDays, today);
        const next = nextOccurrence(rule.schedule.rule, rule.schedule.advanceDays, today);
        const due = shouldCreate({ last: rule.lastOccurrence, latest });
        const alreadyCreated = rule.lastOccurrence !== null && rule.lastOccurrence >= next.occurrence;
        return { latest, next, due, preview: rule.status === "使っている" ? previewOf({ type: rule.schedule.rule.type, daysUntilCreate: next.daysUntilCreate, alreadyCreated }) : ("出さない" as const) };
      };

      /** 決まりの回から Task を作る。前の回が終わっていなければ、状況に書く */
      const makeTask = (rule: RecurringTask, occurrence: string) =>
        Effect.gen(function* () {
          const label = (date: string) => occurrenceLabel(rule.schedule.rule, date);
          const unfinished = (yield* tasks.listForBoard()).filter((task) => task.recurrence?.recurringTaskId === rule.id && task.status !== "終わった" && task.recurrence.occurrence < occurrence);
          const behind = unfinished.length === 0 ? null : `前の回（${unfinished.map((task) => label(task.recurrence!.occurrence)).join("・")}）がまだ終わっていない`;
          const brief = [rule.note.trim(), behind].filter((line): line is string => line !== null && line !== "").join("\n");
          const id = yield* ids.next;
          const plan = rule.template.length === 0 ? null : fromDrafts({ type: "serial", items: rule.template }, () => Effect.runSync(ids.next)).plan;
          const task: Task = yield* Effect.orDie(
            create({
              id,
              title: `${rule.title}（${label(occurrence)}）`,
              brief: brief === "" ? null : brief,
              due: rule.schedule.dueAfterDays === null ? null : dueOn(addDays(occurrence, rule.schedule.dueAfterDays), calendar.timeZone),
              actor: app,
              origin: "定期の Task から作った",
              plan,
              recurrence: { recurringTaskId: rule.id, occurrence },
            }),
          );
          yield* tasks.save(task);
          yield* tasks.save(yield* prioritizer.refresh(task));
          return id;
        });

      const createDue = (rule: RecurringTask) =>
        Effect.gen(function* () {
          const { latest, due } = stateOf(rule, yield* calendar.today);
          const created = yield* createOccurrence(rule, app, due, latest).pipe(Effect.option);
          if (Option.isNone(created)) return [];
          // 決まりを先に保存する（Task を作ったあとに落ちても、同じ回を二度作らないほうに倒す）
          yield* save(created.value);
          return [yield* makeTask(created.value, latest)];
        });

      const find = (id: string) => withDocs(recurringTasks.find(id));
      const reply = (rule: RecurringTask, created: ReadonlyArray<string>): Reply<{ id: string; created: ReadonlyArray<string> }> => ({ ok: true, value: { id: rule.id, created } });
      const denied = (error: Denied): Reply<never> => ({ ok: false, reason: error.reason });

      /** 決まりを当てて保存し、作る日を過ぎた直近の回があれば作る */
      const applyTo = (id: string, change: (rule: RecurringTask, today: string) => Effect.Effect<RecurringTask, Denied>) =>
        Effect.gen(function* () {
          const found = yield* find(id);
          if (Option.isNone(found)) return { ok: false, reason: NOT_FOUND } as const;
          const changed = yield* change(found.value, yield* calendar.today).pipe(Effect.result);
          if (changed._tag === "Failure") return denied(changed.failure);
          yield* save(changed.success);
          return reply(changed.success, yield* createDue(changed.success));
        });

      const pending = (id: string | null, schedule: RecurringSchedule) =>
        Effect.gen(function* () {
          const latest = latestOccurrence(schedule.rule, schedule.advanceDays, yield* calendar.today);
          const found = id === null ? Option.none<RecurringTask>() : yield* find(id);
          const last = Option.isSome(found) ? found.value.lastOccurrence : null;
          return shouldCreate({ last, latest }) === "作る回がある" ? { occurrence: latest, label: occurrenceLabel(schedule.rule, latest) } : null;
        });

      const define = (input: RecurringInput, latest: LatestChoice) =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const id = yield* ids.next;
          const made = yield* defineRecurring(user, { id, ...contentOf(input) }, latest, latestOccurrence(input.schedule.rule, input.schedule.advanceDays, today)).pipe(Effect.result);
          if (made._tag === "Failure") return denied(made.failure);
          yield* save(made.success);
          return reply(made.success, yield* createDue(made.success));
        });

      const latestOf = (schedule: RecurringSchedule, today: string) => latestOccurrence(schedule.rule, schedule.advanceDays, today);

      const createNow = (id: string) =>
        Effect.gen(function* () {
          const found = yield* find(id);
          if (Option.isNone(found)) return { ok: false, reason: NOT_FOUND } as const;
          const { next, due, preview } = stateOf(found.value, yield* calendar.today);
          const changed = yield* createNowRule(found.value, user, due, preview, next.occurrence).pipe(Effect.result);
          if (changed._tag === "Failure") return denied(changed.failure);
          yield* save(changed.success);
          return reply(changed.success, [yield* makeTask(changed.success, next.occurrence)]);
        });

      const check = () =>
        Effect.gen(function* () {
          const rules = yield* withDocs(recurringTasks.all());
          return (yield* Effect.forEach(rules, createDue)).flat();
        });

      const list = () =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const rules = (yield* withDocs(recurringTasks.all())).filter((rule) => rule.status !== "消した");
          return rules.map((rule): RecurringView => {
            const { next } = stateOf(rule, today);
            return {
              id: rule.id,
              status: rule.status === "止めている" ? "止めている" : "使っている",
              title: rule.title,
              note: rule.note,
              steps: rule.template.map((definition) => definition.title),
              schedule: rule.schedule,
              scheduleText: scheduleLabel(rule.schedule.rule),
              lastOccurrence: rule.lastOccurrence === null ? null : occurrenceLabel(rule.schedule.rule, rule.lastOccurrence),
              next: { occurrence: next.occurrence, label: occurrenceLabel(rule.schedule.rule, next.occurrence), createOn: addDays(today, next.daysUntilCreate) },
            };
          });
        });

      const previews = () =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const rules = yield* withDocs(recurringTasks.all());
          return rules.flatMap((rule): RecurringPreview[] => {
            const { next, preview } = stateOf(rule, today);
            return preview === "出す" ? [{ recurringTaskId: rule.id, title: `${rule.title}（${occurrenceLabel(rule.schedule.rule, next.occurrence)}）`, createOn: addDays(today, next.daysUntilCreate) }] : [];
          });
        });

      const draftFrom = (taskId: string) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found)) return { ok: false, reason: TASK_NOT_FOUND } as const;
          const task = found.value;
          const generation = yield* ai.generation;
          if (Option.isNone(generation)) return { ok: false, reason: "AI 設定が使えるようになってから頼んでください" } as const;
          const title = baseTitle(task.title);
          const similar = (yield* tasks.listForBoard())
            .filter((other) => other.id !== task.id && other.closure?.outcome === "done" && baseTitle(other.title) === title)
            .map((other) => ({ title: other.title, closedAt: other.updatedAt }));
          const written = yield* generation.value.write(recurringDraftWriting, { task: taskMaterialOf(task), similar }).pipe(Effect.option);
          // 答えない・決まりの形にならない下書きは置かない（fail closed。手で足す入口は定期の画面にある）
          if (Option.isNone(written) || written.value.answer._tag !== "Answered") return { ok: false, reason: DRAFT_FAILED } as const;
          const draft = written.value.answer.value;
          if (!validSchedule(draft.rule, draft.advanceDays, draft.dueAfterDays)) return { ok: false, reason: DRAFT_FAILED } as const;
          const proposed = yield* Effect.orDie(
            proposeRecurring(task, { kind: "agent" }, { title, schedule: { rule: draft.rule, advanceDays: draft.advanceDays, dueAfterDays: draft.dueAfterDays }, steps: draft.template.map((item) => item.title) }),
          );
          yield* tasks.save(proposed);
          return { ok: true, value: { taskId } } as const;
        });

      const approveDraft = (taskId: string, input: RecurringInput, latest: LatestChoice) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found)) return { ok: false, reason: TASK_NOT_FOUND } as const;
          const approved = yield* approveRecurring(found.value, user).pipe(Effect.result);
          if (approved._tag === "Failure") return { ok: false, reason: approved.failure.reason } as const;
          // 決まりを作れたときだけ下書きを消す（作れない中身なら、直して承認し直せるように残す）
          const defined = yield* define(input, latest);
          if (!defined.ok) return defined;
          yield* tasks.save(approved.success);
          return { ok: true, value: { ...defined.value, taskId } } as const;
        });

      const dismissDraft = (taskId: string) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found)) return { ok: false, reason: TASK_NOT_FOUND } as const;
          const dismissed = yield* dismissRecurring(found.value, user).pipe(Effect.result);
          if (dismissed._tag === "Failure") return { ok: false, reason: dismissed.failure.reason } as const;
          yield* tasks.save(dismissed.success);
          return { ok: true, value: { taskId } } as const;
        });

      return RecurringService.of({
        draftFrom,
        approveDraft,
        dismissDraft,
        list,
        pending,
        define,
        edit: (id, input, latest) => applyTo(id, (rule, today) => editRule(rule, user, contentOf(input), latest, latestOf(input.schedule, today))),
        pause: (id) => applyTo(id, (rule) => pauseRule(rule, user)),
        resume: (id, latest) => applyTo(id, (rule, today) => resumeRule(rule, user, latest, latestOf(rule.schedule, today))),
        remove: (id) => applyTo(id, (rule) => removeRule(rule, user)),
        createNow,
        check,
        previews,
      });
    }),
  );
}
