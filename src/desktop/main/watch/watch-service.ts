import { Context, DateTime, Effect, Layer, Option } from "effect";
import { conditionOf, finishByCondition, itemsOf, observeCondition, type PlanGroup, resetCondition, turnOf } from "../../../domain/plan/plan.js";
import type { Task } from "../../../domain/task/task.js";
import { addWaiter, type Change, check, removeWaiter, startWatching, type WaitingItem, WatchTarget } from "../../../domain/watch/watch-target.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import { Planner } from "../plan/planner.js";
import { ConditionChecker, type ConditionVerdict } from "./condition-checker.js";

export const watchTargets = documentsOf("watch-target", WatchTarget);

const sync = { kind: "sync" } as const;
type Waiter = { readonly item: WaitingItem; readonly name: string };

function waitersOf(tasks: ReadonlyArray<Task>): Map<string, Waiter[]> {
  const bySubject = new Map<string, Waiter[]>();
  for (const task of tasks) {
    if (task.status !== "やること" || task.plan === null) continue;
    for (const item of itemsOf(task.plan, { activeOnly: true })) {
      const how = item.definition.how;
      if (how.type !== "condition" || item.status !== "まだ") continue;
      bySubject.set(how.subjectUri, [...(bySubject.get(how.subjectUri) ?? []), { item: { taskId: task.id, actionItemId: item.id }, name: how.name }]);
    }
  }
  return bySubject;
}

/** 確かめた結果を、待っている Action Item 1 つに当てる（当てられないもの・変わらないものは、そのまま） */
const applyVerdict = (plan: PlanGroup, id: string, verdict: ConditionVerdict["verdict"]) =>
  Effect.gen(function* () {
    const observed = conditionOf(plan, id)?.observed;
    let next = plan;
    if (verdict === "成り立った" && observed === "まだ") next = yield* observeCondition(next, id, sync, "成り立った");
    if (verdict === "達成できない" && observed === "まだ") next = yield* observeCondition(next, id, sync, "達成できない");
    if (verdict === "まだ" && observed === "達成できない") next = yield* resetCondition(next, id, sync);
    // いま確かめて成り立っていたので、番が来ていれば果たす（番待ちなら、番が来たあとの確認で果たす）
    if (verdict === "成り立った" && turnOf(next, id) === "番が来ている") next = yield* finishByCondition(next, id, sync, "今も成り立つ");
    return next;
  }).pipe(Effect.orElseSucceed(() => plan));

/** 見張る対象を時刻が来たら確かめ、待つ条件の結果を Action Item に知らせる（watch-target.spec・action-item.spec の待つ条件） */
export class WatchService extends Context.Service<WatchService, { runOnce(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted> }>()("live-todo/desktop/WatchService") {
  static readonly layer = Layer.effect(
    WatchService,
    Effect.gen(function* () {
      const docs = yield* DocumentStore;
      const tasks = yield* TaskStore;
      const planner = yield* Planner;
      const checker = yield* ConditionChecker;

      const runOnce = () =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const waiting = waitersOf(yield* tasks.listForBoard());
          const existing = new Map((yield* watchTargets.all()).map((target) => [target.id, target]));
          const changed: string[] = [];

          for (const subject of new Set([...existing.keys(), ...waiting.keys()])) {
            const waiters = waiting.get(subject) ?? [];
            const found = existing.get(subject);
            let target = found ?? (yield* Effect.orDie(startWatching(sync, "待っている", subject, waiters.map((w) => w.item), now)));
            for (const waiter of waiters) target = yield* Effect.orDie(addWaiter(target, sync, waiter.item, now));
            for (const item of target.waitingItems) {
              if (!waiters.some((w) => w.item.taskId === item.taskId && w.item.actionItemId === item.actionItemId)) target = yield* Effect.orDie(removeWaiter(target, sync, item));
            }

            const due = target.reason !== "見張らない" && !target.paused && now >= target.nextCheckAt && waiters.length > 0;
            if (due) {
              const verdicts = new Map<string, ConditionVerdict>();
              for (const name of new Set(waiters.map((w) => w.name))) verdicts.set(name, yield* checker.check(subject, name));
              const all = [...verdicts.values()];
              const fingerprint = all.some((v) => v.fingerprint === null) ? null : all.map((v) => v.fingerprint).join("|");
              const change: Change = fingerprint === null ? "分からない値がある" : fingerprint === target.fingerprint ? "変わらない" : "変わった";

              for (const waiter of waiters) {
                const verdict = verdicts.get(waiter.name)!.verdict;
                if (verdict === "分からない") continue;
                const task = Option.getOrUndefined(yield* tasks.find(waiter.item.taskId));
                if (task === undefined || task.plan === null) continue;
                const next = yield* applyVerdict(task.plan, waiter.item.actionItemId, verdict);
                if (next === task.plan) continue;
                const progressed = yield* planner.progressed(task, next, sync, waiter.item.actionItemId);
                if (progressed.ok) changed.push(task.id);
              }
              target = yield* Effect.orDie(check(target, sync, now, change, fingerprint));
            }
            if (found === undefined || target !== found) yield* watchTargets.save(target);
          }
          return [...new Set(changed)];
        }).pipe(Effect.provideService(DocumentStore, docs));

      return WatchService.of({ runOnce });
    }),
  );
}
