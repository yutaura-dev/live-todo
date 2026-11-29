import { Context, DateTime, Effect, Layer, Option } from "effect";
import type { Account } from "../../../domain/account/account.js";
import { conditionOf, finishByCondition, itemsOf, observeCondition, type PlanGroup, resetCondition, turnOf } from "../../../domain/plan/plan.js";
import { receive, type Task } from "../../../domain/task/task.js";
import { rewriteTaskWriting } from "../../../llm/generation/writings/index.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { AiServices } from "../ai/ai-services.js";
import { factMaterialOf, taskMaterialOf } from "../materials.js";
import { addWaiter, type Change, check, drop, listed, pause, removeWaiter, resume, revisionChanged, startWatching, unlisted, type WaitingItem, WatchTarget } from "../../../domain/watch/watch-target.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import { Delivery } from "../ingest/delivery.js";
import { Ingestor } from "../ingest/ingestor.js";
import { Planner } from "../plan/planner.js";
import { accounts } from "../sources/account-service.js";
import { ConditionChecker, type ConditionVerdict } from "./condition-checker.js";
import { INVOLVED_STREAM, type InvolvedEntry, InvolvedProvider } from "./involved.js";

export const watchTargets = documentsOf("watch-target", WatchTarget);

const sync = { kind: "sync" } as const;
const app = { kind: "app" } as const;
const agent = { kind: "agent" } as const;
const UNSURE = "待つ条件が達成できなくなった。確かめる";
type Waiter = { readonly item: WaitingItem; readonly name: string; readonly ready: boolean };

function waitersOf(tasks: ReadonlyArray<Task>): Map<string, Waiter[]> {
  const bySubject = new Map<string, Waiter[]>();
  for (const task of tasks) {
    if (task.status !== "やること" || task.plan === null) continue;
    for (const item of itemsOf(task.plan, { activeOnly: true })) {
      const how = item.definition.how;
      if (how.type !== "condition" || item.status !== "まだ") continue;
      bySubject.set(how.subjectUri, [...(bySubject.get(how.subjectUri) ?? []), { item: { taskId: task.id, actionItemId: item.id }, name: how.name, ready: item.observed === "成り立った" && turnOf(task.plan, item.id) === "番が来ている" }]);
    }
  }
  return bySubject;
}

const inList = (target: WatchTarget) => target.reason === "関わっている" || target.reason === "両方";
/** 事実の行を届ける理由（一覧に載っている・一覧から外れて最後に確かめる） */
const reportsFacts = (target: WatchTarget) => inList(target) || target.reason === "最後に確かめる";
const originOf = (uri: string) => /^[a-z][a-z0-9-]*:\/\/[^/]+/.exec(uri)?.[0] ?? null;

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

/**
 * 見張る対象を時刻が来たら確かめる（watch-target.spec）。
 * 待っている対象は、待つ条件の結果を Action Item に知らせる。関わっている対象は、一覧からは分からない状態を事実の行として届ける
 */
export class WatchService extends Context.Service<WatchService, { runOnce(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted> }>()("live-todo/desktop/WatchService") {
  static readonly layer = Layer.effect(
    WatchService,
    Effect.gen(function* () {
      const docs = yield* DocumentStore;
      const tasks = yield* TaskStore;
      const planner = yield* Planner;
      const checker = yield* ConditionChecker;
      const provider = yield* InvolvedProvider;
      const ingestor = yield* Ingestor;
      const delivery = yield* Delivery;
      const ai = yield* AiServices;
      const items = yield* SourceItemStore;

      /**
       * 待つ条件が達成できなくなったのを、「待つ条件が達成できない」として Task が受け取る（action-item.spec の observeCondition → task の receive）。
       * Generation が書けなければ、黙って変えずに「確かめる」を書く（fail closed）
       */
      const receiveFailed = (taskId: string, actionItemId: string, now: string) =>
        Effect.gen(function* () {
          const task = Option.getOrUndefined(yield* tasks.find(taskId));
          const how = task?.plan === null || task === undefined ? undefined : itemsOf(task.plan).find((item) => item.id === actionItemId)?.definition.how;
          if (task === undefined || how?.type !== "condition") return;
          const fact = Option.getOrUndefined(yield* items.findByUri(how.subjectUri));
          const generation = yield* ai.generation;
          const written = Option.isNone(generation)
            ? null
            : yield* generation.value
                .write(rewriteTaskWriting, {
                  task: taskMaterialOf(task),
                  arrival: { kind: "待つ条件が達成できない", fact: fact === undefined ? null : factMaterialOf(fact), changedLines: [{ before: `待つ条件: ${how.label}`, after: "達成できない" }], agentOutcome: null },
                })
                .pipe(Effect.orElseSucceed(() => null));
          const change = written === null || written.answer._tag === "Unanswered" ? { brief: UNSURE } : { title: written.answer.value.title, brief: written.answer.value.brief };
          // 同じ Action Item がまた待ち直して、また達成できなくなったときも受け取れるよう、確かめた時刻で見分ける
          const cause = `condition-failed:${actionItemId}:${now}`;
          yield* tasks.update(taskId, (latest) => receive(latest, agent, "事実", change, cause).pipe(Effect.orElseSucceed(() => latest)));
        });

      const failedNow = (before: PlanGroup, after: PlanGroup, id: string) => conditionOf(before, id)?.observed !== "達成できない" && conditionOf(after, id)?.observed === "達成できない";

      /** つないでいるアカウントの、関わっている対象の一覧。一覧が取れたアカウントの origin も返す（取れなかったアカウントの対象は、外れたと決めない） */
      const listInvolved = (connected: ReadonlyArray<Account>) =>
        Effect.gen(function* () {
          const entries = new Map<string, InvolvedEntry>();
          const listedOrigins = new Set<string>();
          for (const account of connected) {
            const list = yield* provider.list(account);
            if (Option.isNone(list)) continue;
            listedOrigins.add(account.origin);
            for (const entry of list.value) entries.set(entry.uri, entry);
          }
          return { entries, listedOrigins };
        });

      const checkConditions = (subject: string, waiters: ReadonlyArray<Waiter>, changed: string[]) =>
        Effect.gen(function* () {
          const verdicts = new Map<string, ConditionVerdict>();
          for (const name of new Set(waiters.map((w) => w.name))) verdicts.set(name, yield* checker.check(subject, name));
          for (const waiter of waiters) {
            const verdict = verdicts.get(waiter.name)!.verdict;
            if (verdict === "分からない") continue;
            const task = Option.getOrUndefined(yield* tasks.find(waiter.item.taskId));
            if (task === undefined || task.plan === null) continue;
            const next = yield* applyVerdict(task.plan, waiter.item.actionItemId, verdict);
            if (next === task.plan) continue;
            const progressed = yield* planner.progressed(task, next, sync, waiter.item.actionItemId);
            if (progressed.ok) changed.push(task.id);
            if (progressed.ok && failedNow(task.plan, next, waiter.item.actionItemId)) yield* receiveFailed(task.id, waiter.item.actionItemId, DateTime.formatIso(yield* DateTime.now));
          }
          return [...verdicts.values()].map((v) => v.fingerprint);
        });

      const reportFacts = (target: WatchTarget, account: Account | undefined, leaving: boolean, changed: string[]) =>
        Effect.gen(function* () {
          let fingerprint: string | null = null;
          if (account !== undefined) {
            const inspection = yield* provider.inspect(target.id);
            if (inspection.kind === "消えた") fingerprint = "gone";
            if (inspection.kind === "確かめた" && inspection.fingerprint !== null) {
              fingerprint = inspection.fingerprint;
              changed.push(...(yield* delivery.deliver([yield* ingestor.watched(account.id, inspection.observed)])));
            }
          }
          // 一覧から外れた対象は、最後の姿を届けてから、見張りの取り込みから外す（merge 済みだったことを、消えたと取り違えないため）。
          // 最後の姿が分からなくても外す。外さないと、このあと見張らないので、見張りだけで取り込んだ事実が古い行のまま残り続ける
          if (leaving) changed.push(...(yield* delivery.deliver(yield* ingestor.leave(target.id, INVOLVED_STREAM))));
          return fingerprint;
        });

      /** アカウントを外したので、待っていた Action Item は、もう成り立ちようがない（watch-target.spec の drop） */
      const tellUnreachable = (item: WaitingItem, changed: string[]) =>
        Effect.gen(function* () {
          const task = Option.getOrUndefined(yield* tasks.find(item.taskId));
          if (task === undefined || task.plan === null) return;
          const next = yield* applyVerdict(task.plan, item.actionItemId, "達成できない");
          if (next === task.plan) return;
          if (!(yield* planner.progressed(task, next, sync, item.actionItemId)).ok) return;
          changed.push(task.id);
          if (failedNow(task.plan, next, item.actionItemId)) yield* receiveFailed(task.id, item.actionItemId, DateTime.formatIso(yield* DateTime.now));
        });

      const runOnce = () =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const allAccounts = yield* accounts.all();
          const connected = allAccounts.filter((account) => account.status === "つないでいる");
          const waiting = waitersOf(yield* tasks.listForBoard());
          const { entries, listedOrigins } = yield* listInvolved(connected);
          const existing = new Map((yield* watchTargets.all()).map((target) => [target.id, target]));
          const changed: string[] = [];

          for (const subject of new Set([...existing.keys(), ...waiting.keys(), ...entries.keys()])) {
            const waiters = waiting.get(subject) ?? [];
            const entry = entries.get(subject);
            const found = existing.get(subject);
            const origin = originOf(subject);
            const accountStatus = allAccounts.find((a) => a.origin === origin)?.status;

            // 外したアカウントの対象は見張らない。待つ Action Item から作り直すと、外すたびに見張りが立ち直ってしまうので、ここで打ち切る
            // 見張りがない・見張らなくなったあとにできた Action Item も待ち続けないよう、今の待つ Action Item にも知らせる
            if (accountStatus === "外した") {
              for (const item of [...(found?.waitingItems ?? []), ...waiters.map((w) => w.item)]) yield* tellUnreachable(item, changed);
              if (found !== undefined && found.reason !== "見張らない") yield* watchTargets.save(yield* Effect.orDie(drop(found, app)));
              continue;
            }

            // 一覧に載っていれば「関わっている」で始め、待つ Action Item は addWaiter で足す（理由が「両方」になる）
            let justUnlisted = false;
            let target = found ?? (yield* Effect.orDie(entry !== undefined ? startWatching(sync, "関わっている", subject, [], now) : startWatching(sync, "待っている", subject, waiters.map((w) => w.item), now)));
            for (const waiter of waiters) target = yield* Effect.orDie(addWaiter(target, sync, waiter.item, now));
            for (const item of target.waitingItems) {
              if (!waiters.some((w) => w.item.taskId === item.taskId && w.item.actionItemId === item.actionItemId)) target = yield* Effect.orDie(removeWaiter(target, sync, item));
            }

            if (accountStatus === "つなぎ直しが要る" && !target.paused) target = yield* Effect.orDie(pause(target, app));
            if (accountStatus === "つないでいる" && target.paused) target = yield* Effect.orDie(resume(target, app, now));
            if (entry !== undefined) {
              if (!inList(target)) target = yield* Effect.orDie(listed(target, sync, now));
              else if (target.revision !== null && target.revision !== entry.revision) target = yield* Effect.orDie(revisionChanged(target, sync, now));
              if (target.revision !== entry.revision) target = { ...target, revision: entry.revision };
            } else if (inList(target) && origin !== null && listedOrigins.has(origin)) {
              target = yield* Effect.orDie(unlisted(target, sync, now));
              justUnlisted = true;
            }

            const due = target.reason !== "見張らない" && !target.paused && now >= target.nextCheckAt && (waiters.length > 0 || reportsFacts(target));
            if (due) {
              const parts: Array<string | null> = [];
              if (waiters.length > 0) parts.push(...(yield* checkConditions(subject, waiters, changed)));
              // 理由が「両方」から「待っている」になった対象も、一覧から外れたので、最後の姿を届けて見張りの取り込みから外す
              const leaving = target.reason === "最後に確かめる" || justUnlisted;
              if (reportsFacts(target) || leaving) parts.push(yield* reportFacts(target, connected.find((a) => a.origin === origin), leaving, changed));
              const fingerprint = parts.some((p) => p === null) ? null : parts.join("|");
              const change: Change = fingerprint === null ? "分からない値がある" : fingerprint === target.fingerprint ? "変わらない" : "変わった";
              target = yield* Effect.orDie(check(target, sync, now, change, fingerprint));
            } else if (target.reason !== "見張らない" && !target.paused && waiters.some((w) => w.ready)) {
              // 番が来たことで次に確かめる時刻を前倒しする操作は spec にないので、見張りの確認（check）にはせず、果たす前の確かめ直しだけをする
              yield* checkConditions(subject, waiters.filter((w) => w.ready), changed);
            }
            if (found === undefined || target !== found) yield* watchTargets.save(target);
          }
          return [...new Set(changed)];
        }).pipe(Effect.provideService(DocumentStore, docs));

      return WatchService.of({ runOnce });
    }),
  );
}
