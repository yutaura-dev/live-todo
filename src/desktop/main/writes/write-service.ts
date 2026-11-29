import { Context, Effect, Layer, Option, Schema } from "effect";
import {
  allSettled,
  check as checkEffect,
  type CompletionEffect,
  failed as failedEffect,
  fire as fireEffect,
  retry as retryEffect,
  uncheck as uncheckEffect,
  written as writtenEffect,
} from "../../../domain/completion-effect/completion-effect.js";
import { completeByWrite, effectsOf, itemsOf, type PlanGroup, replaceEffect, turnOf } from "../../../domain/plan/plan.js";
import { confirmCompletion, finishCompletion, noteEffects, receive, type Task } from "../../../domain/task/task.js";
import { approve, cancel, fail, interrupt, requestWrite, settle, succeed, Write } from "../../../domain/write/write.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import type { AutonomyView, Reply, WriteView } from "../../shared/api.js";
import { Planner } from "../plan/planner.js";
import { TaskIds } from "../task-service.js";
import { WRITE_OPERATIONS, WriteProvider } from "./write-provider.js";
import { allowed, AutonomyPolicy, clearOperationLimit, type Level, limitOf, setOperationLimit } from "../../../domain/autonomy/autonomy-policy.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { AGENT_OPERATIONS } from "../agent/agent-operations.js";
import { makeKeyedLock } from "../../../store/keyed-lock.js";
import { Denied } from "../../../domain/denied.js";

export const writes = documentsOf("write", Write);
// PC に 1 つなので、決まった ID で 1 件だけ持つ
const policies = documentsOf("autonomy-policy", Schema.Struct({ id: Schema.String, policy: AutonomyPolicy }));
export const currentPolicy = Effect.map(policies.find("current"), (found): AutonomyPolicy => (Option.isSome(found) ? found.value.policy : { limits: [] }));
const OPERATIONS = [...WRITE_OPERATIONS, ...AGENT_OPERATIONS];

export type ShownEffect = { readonly id: string; readonly checked: boolean; readonly target: string; readonly operation: string };
/** チェックリストに出すもの（まだ頼んでいない・書き込めなかったもの） */
export const checklistOf = (effects: ReadonlyArray<CompletionEffect>): ShownEffect[] =>
  effects.filter((e) => e.delivery === "まだ" || e.delivery === "書き込めなかった").map((e) => ({ id: e.id, checked: e.checked, target: e.subject.uri, operation: e.operation }));
const keyOf = (e: ShownEffect) => JSON.stringify([e.id, e.checked, e.target, e.operation]);
const sameChecklist = (current: ReadonlyArray<ShownEffect>, shown: ReadonlyArray<ShownEffect>) => {
  const a = current.map(keyOf).sort();
  const b = shown.map(keyOf).sort();
  return a.length === b.length && a.every((key, i) => key === b[i]);
};
const user = { kind: "user" } as const;
const app = { kind: "app" } as const;
const OPEN_STAGES = new Set(["承認待ち", "書き込み中", "書けたか分からない"]);

/** 外への書き込み。承認がなければ書き込まない（charter）。書き込み先を呼ぶのは、承認した書き込みだけ */
export class WriteService extends Context.Service<
  WriteService,
  {
    requestFromItem(taskId: string, itemId: string): Effect.Effect<Reply<WriteView>, StoreCorrupted>;
    list(): Effect.Effect<ReadonlyArray<WriteView>, StoreCorrupted>;
    approve(writeId: string): Effect.Effect<Reply<WriteView>, StoreCorrupted>;
    cancel(writeId: string): Effect.Effect<Reply<WriteView>, StoreCorrupted>;
    /** 完了待ちのチェックリストを確かめて完了のボタンを押した。☑ が付いているものを書き込む（押したことが承認） */
    confirmCompletion(taskId: string, shown: ReadonlyArray<ShownEffect>): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** チェックリストの ☑ を付ける・外す、書き込めなかったものをもう一度頼む（押したことが承認） */
    effectAction(taskId: string, effectId: string, action: "check" | "uncheck" | "retry"): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 自動でやってよい範囲（操作ごとの上限） */
    autonomy(): Effect.Effect<ReadonlyArray<AutonomyView>, StoreCorrupted>;
    setLimit(operation: string, limit: Level | null): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 番が来た「自動でやる」書き込みの Action Item のうち、範囲に入るものを、ユーザーが範囲を決めたことを承認として書き込む */
    autoRun(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
    /** 起動したとき、書き込み中のまま残っていた書き込みを、やり直さずに「書けたか分からない」から確かめる */
    recover(): Effect.Effect<void, StoreCorrupted>;
  }
>()("live-todo/desktop/WriteService") {
  static readonly layer = Layer.effect(
    WriteService,
    Effect.gen(function* () {
      const tasks = yield* TaskStore;
      const provider = yield* WriteProvider;
      const planner = yield* Planner;
      const ids = yield* TaskIds;
      const docs = yield* DocumentStore;
      const items = yield* SourceItemStore;
      // 外への問い合わせ（inspect）を待つあいだに同じ書き込み・同じ Action Item の処理が追い越すと、確かめが両方で通って二重に書き込むため、
      // 「読み直して確かめ、書き込み中・承認待ちを保存する」までを、書き込みごと・頼む元ごとに 1 本ずつ通す（問い合わせと書き込みそのものは鍵の外で待つ）
      const lock = yield* makeKeyedLock;
      const writesOfItem = (itemId: string) => Effect.map(writes.all(), (all) => all.filter((w) => w.requestedBy.type === "actionItem" && w.requestedBy.actionItemId === itemId));

      const viewOf = (write: Write) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(write.requestedBy.taskId);
          return {
            id: write.id,
            taskId: write.requestedBy.taskId,
            taskTitle: Option.isSome(task) ? task.value.title : "",
            summary: write.summary,
            stage: write.stage,
            failure: write.failure?.message || write.failure?.kind || null,
          } as WriteView;
        });

      const requestFromItem = (taskId: string, itemId: string) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(taskId);
          if (Option.isNone(task) || task.value.plan === null) return { ok: false, reason: "Task が見つかりません" } as const;
          const plan = task.value.plan;
          const item = itemsOf(plan).find((entry) => entry.id === itemId);
          const how = item?.definition.how;
          if (item === undefined || how?.type !== "write") return { ok: false, reason: "書き込みで果たされる Action Item だけ" } as const;
          const params = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(how.paramsJson).pipe(Effect.orElseSucceed(() => ({})));
          const inspection = yield* provider.inspect(how.subjectUri, how.operation, params);
          if (inspection.ready === "書き込めない") return { ok: false, reason: inspection.reason ?? "書き込める状態のときだけ" } as const;
          const turn = turnOf(plan, itemId);
          const requested = yield* lock(`item:${itemId}`)(
            Effect.gen(function* () {
              const open = (yield* writesOfItem(itemId)).some((w) => OPEN_STAGES.has(w.stage));
              const asked = yield* requestWrite(
                {
                  id: yield* ids.next,
                  subject: { uri: how.subjectUri },
                  place: null,
                  operation: how.operation,
                  params,
                  version: inspection.version,
                  summary: inspection.summary,
                  requestedBy: { type: "actionItem", taskId, actionItemId: itemId },
                },
                user,
                {
                  way: "Action Item",
                  item: item.status !== "まだ" ? "済んでいる" : turn === "番が来ている" ? "番が来ていて、まだ" : "番待ち",
                  sameAsDefinition: true,
                  openWrite: open,
                  policy: "ユーザーが頼む・承認する",
                  planVersion: "計画の版のまま",
                  taskColumn: task.value.status === "完了待ち" ? "完了待ち" : "やること",
                  trigger: how.trigger,
                  autoTried: false,
                },
                inspection.ready,
              ).pipe(Effect.result);
              if (asked._tag === "Success") yield* writes.save(asked.success);
              return asked;
            }),
          );
          if (requested._tag === "Failure") return { ok: false, reason: requested.failure.reason } as const;
          return { ok: true, value: yield* viewOf(requested.success) } as const;
        });

      const afterWrite = (write: Write) =>
        Effect.gen(function* () {
          if (write.requestedBy.type !== "actionItem") return;
          const task = yield* tasks.find(write.requestedBy.taskId);
          if (Option.isNone(task) || task.value.plan === null) return;
          if (write.stage === "書き込んだ") {
            const plan = yield* completeByWrite(task.value.plan, write.requestedBy.actionItemId, app).pipe(Effect.option);
            if (Option.isSome(plan)) yield* planner.progressed(task.value, plan.value, app, write.requestedBy.actionItemId);
            return;
          }
          if (write.stage === "失敗") {
            const brief = `書き込めなかった（${write.failure?.message || write.failure?.kind}）。直してから、もう一度頼む`;
            const next = yield* receive(task.value, app, "書き込めなかった", { brief }, `write:${write.id}`).pipe(Effect.option);
            if (Option.isSome(next)) yield* tasks.save(next.value);
          }
        });

      /** 起動したときに書けたか分からなかった、完了したときにすることの書き込みは、書き込めなかったにして完了待ちに残す */
      const afterEffectWrite = (write: Write) =>
        Effect.gen(function* () {
          if (write.requestedBy.type !== "completionEffect" || write.stage !== "失敗") return;
          const { effectId } = write.requestedBy;
          const task = yield* tasks.find(write.requestedBy.taskId);
          if (Option.isNone(task) || task.value.plan === null) return;
          const effect = effectsOf(task.value.plan).find((e) => e.id === effectId);
          if (effect === undefined) return;
          const next = yield* failedEffect(effect, app).pipe(Effect.option);
          if (Option.isSome(next)) yield* settleEffects(task.value, replaceEffect(task.value.plan, next.value), effectId, ["書けたか確かめられませんでした。書き込み先で確かめてください"]);
        });

      const approveOne = (writeId: string) =>
        Effect.gen(function* () {
          const found = yield* writes.find(writeId);
          if (Option.isNone(found)) return { ok: false, reason: "書き込みが見つかりません" } as const;
          const inspection = yield* provider.inspect(found.value.subject.uri, found.value.operation, found.value.params);
          const approved = yield* lock(`write:${writeId}`)(
            Effect.gen(function* () {
              const latest = yield* writes.find(writeId);
              if (Option.isNone(latest)) return yield* Effect.result(Effect.fail(new Denied({ entity: "write", operation: "approve", reason: "書き込みが見つかりません" })));
              const result = yield* approve(latest.value, user, inspection.version === latest.value.version ? "見せた版のまま" : "変わった", inspection.ready).pipe(Effect.result);
              // 書き込む前に「書き込み中」を保存する（書いている途中でアプリが止まっても、やり直さずに確かめられるように）
              if (result._tag === "Success") yield* writes.save(result.success);
              return result;
            }),
          );
          if (approved._tag === "Failure") return { ok: false, reason: approved.failure.reason } as const;
          const outcome = yield* provider.execute(approved.success.subject.uri, approved.success.operation, approved.success.params, approved.success.version);
          const done = outcome.ok ? yield* Effect.orDie(succeed(approved.success, { kind: "target" })) : yield* Effect.orDie(fail(approved.success, { kind: "target" }, outcome.kind, outcome.message));
          yield* writes.save(done);
          yield* afterWrite(done);
          return { ok: true, value: yield* viewOf(done) } as const;
        });

      const cancelOne = (writeId: string) =>
        Effect.gen(function* () {
          const found = yield* writes.find(writeId);
          if (Option.isNone(found)) return { ok: false, reason: "書き込みが見つかりません" } as const;
          const cancelled = yield* cancel(found.value, user).pipe(Effect.result);
          if (cancelled._tag === "Failure") return { ok: false, reason: cancelled.failure.reason } as const;
          yield* writes.save(cancelled.success);
          return { ok: true, value: yield* viewOf(cancelled.success) } as const;
        });

      const deliver = (task: Task, effect: CompletionEffect) =>
        Effect.gen(function* () {
          const inspection = yield* provider.inspect(effect.subject.uri, effect.operation, effect.params);
          const asked = yield* lock(`effect:${effect.id}`)(
            Effect.gen(function* () {
              const open = (yield* writes.all()).some((w) => w.requestedBy.type === "completionEffect" && w.requestedBy.effectId === effect.id && OPEN_STAGES.has(w.stage));
              const result = yield* requestWrite(
                {
                  id: effect.writeId ?? (yield* ids.next),
                  subject: effect.subject,
                  place: null,
                  operation: effect.operation,
                  params: effect.params,
                  version: inspection.version,
                  summary: inspection.summary,
                  requestedBy: { type: "completionEffect", taskId: task.id, effectId: effect.id },
                },
                app,
                { way: "完了したときにすること", confirmed: true, openWrite: open, version: effect.version === null ? "版を持たない" : effect.version === inspection.version ? "見せた版のまま" : "変わった" },
                inspection.ready,
              ).pipe(Effect.result);
              // 書き込む前に「書き込み中」を保存する（途中で止まっても、やり直さずに確かめられるように）
              if (result._tag === "Success") yield* writes.save(result.success);
              return result;
            }),
          );
          if (asked._tag === "Failure") return { effect: yield* Effect.orDie(failedEffect(effect, app)), problem: inspection.reason ?? asked.failure.reason };
          const outcome = yield* provider.execute(asked.success.subject.uri, asked.success.operation, asked.success.params, asked.success.version);
          const done = outcome.ok ? yield* Effect.orDie(succeed(asked.success, { kind: "target" })) : yield* Effect.orDie(fail(asked.success, { kind: "target" }, outcome.kind, outcome.message));
          yield* writes.save(done);
          return outcome.ok ? { effect: yield* Effect.orDie(writtenEffect(effect, app)), problem: null } : { effect: yield* Effect.orDie(failedEffect(effect, app)), problem: outcome.message };
        });

      const settleEffects = (task: Task, plan: PlanGroup, target: string, problems: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          let next = yield* noteEffects(task, app, plan, target);
          if (problems.length > 0) {
            const brief = `完了したときにすることを書き込めなかった（${problems.join("・")}）。直してもう一度頼むか、☑ を外す`;
            next = yield* receive(next, app, "書き込めなかった", { brief }, `effects:${target}:${next.history.length}`).pipe(Effect.orElseSucceed(() => next));
          }
          if (next.status === "完了待ち" && allSettled(effectsOf(plan))) next = yield* Effect.orDie(finishCompletion(next, app, "すべて済んだ"));
          yield* tasks.save(next);
        });

      const confirmCompletionOf = (taskId: string, shown: ReadonlyArray<ShownEffect>) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found)) return { ok: false, reason: "Task が見つかりません" } as const;
          const current = found.value.plan === null ? [] : checklistOf(effectsOf(found.value.plan));
          const confirmed = yield* confirmCompletion(found.value, user, sameChecklist(current, shown) ? "見せたとおり" : "変わった").pipe(Effect.result);
          if (confirmed._tag === "Failure") return { ok: false, reason: confirmed.failure.reason } as const;
          let plan = found.value.plan!;
          const problems: string[] = [];
          for (const effect of effectsOf(plan).filter((e) => e.checked && e.delivery === "まだ")) {
            const requested = yield* Effect.orDie(fireEffect(effect, app, yield* ids.next));
            const result = yield* deliver(found.value, requested);
            plan = replaceEffect(plan, result.effect);
            if (result.problem !== null) problems.push(result.problem);
          }
          yield* settleEffects(found.value, plan, "完了のボタン", problems);
          return { ok: true, value: null } as const;
        });

      const effectActionOf = (taskId: string, effectId: string, action: "check" | "uncheck" | "retry") =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found) || found.value.plan === null) return { ok: false, reason: "Task が見つかりません" } as const;
          const effect = effectsOf(found.value.plan).find((e) => e.id === effectId);
          if (effect === undefined) return { ok: false, reason: "完了したときにすることが見つかりません" } as const;
          const changed = yield* (action === "check" ? checkEffect(effect, user) : action === "uncheck" ? uncheckEffect(effect, user) : retryEffect(effect, user, yield* ids.next)).pipe(Effect.result);
          if (changed._tag === "Failure") return { ok: false, reason: changed.failure.reason } as const;
          const problems: string[] = [];
          let next = changed.success;
          if (action === "retry") {
            const result = yield* deliver(found.value, next);
            next = result.effect;
            if (result.problem !== null) problems.push(result.problem);
          }
          yield* settleEffects(found.value, replaceEffect(found.value.plan, next), effectId, problems);
          return { ok: true, value: null } as const;
        });

      const policyOf = currentPolicy;

      const autonomyOf = () =>
        Effect.gen(function* () {
          const policy = yield* policyOf;
          return OPERATIONS.map((op) => ({ operation: op.name, label: op.label, level: op.level, limit: limitOf(policy, op.name) === "決めていない" ? null : (limitOf(policy, op.name) as Level) }));
        });

      const setLimitOf = (operation: string, limit: Level | null) =>
        Effect.gen(function* () {
          if (!OPERATIONS.some((op) => op.name === operation)) return { ok: false, reason: "その操作はありません" } as const;
          const policy = yield* policyOf;
          const next = yield* (limit === null ? clearOperationLimit(policy, user, operation) : setOperationLimit(policy, user, operation, limit)).pipe(Effect.orDie);
          yield* policies.save({ id: "current", policy: next });
          return { ok: true, value: null } as const;
        });

      const autoRunOf = () =>
        Effect.gen(function* () {
          const policy = yield* policyOf;
          const touched: string[] = [];
          for (const task of (yield* tasks.listForBoard()).filter((t) => t.status === "やること" && t.plan !== null)) {
            const own = new Set((yield* items.findMany(task.sourceItemIds)).map((fact) => fact.uri));
            for (const item of itemsOf(task.plan!)) {
              const how = item.definition.how;
              if (how.type !== "write" || how.trigger !== "auto" || item.status !== "まだ" || turnOf(task.plan!, item.id) !== "番が来ている") continue;
              const level = WRITE_OPERATIONS.find((op) => op.name === how.operation)?.level ?? "外への書き込み（本番）";
              const limit = limitOf(policy, how.operation);
              const decision = allowed(level, limit, own.has(how.subjectUri) ? "その Task の事実そのもの" : "ほかの対象（同じアカウントでも）");
              if (decision !== "自動でやる") continue;
              const params = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(how.paramsJson).pipe(Effect.orElseSucceed(() => ({})));
              const inspection = yield* provider.inspect(how.subjectUri, how.operation, params);
              const reserved = yield* lock(`item:${item.id}`)(
                Effect.gen(function* () {
                  // 問い合わせを待つあいだに、ほかの autoRun や頼みが同じ Action Item に書き込みを作っているかもしれないので、ここで読む
                  const earlier = (yield* writesOfItem(item.id)).filter((w) => w.requestedBy.type === "actionItem" && w.requestedBy.taskId === task.id);
                  const requested = yield* requestWrite(
                    {
                      id: yield* ids.next,
                      subject: { uri: how.subjectUri },
                      place: null,
                      operation: how.operation,
                      params,
                      version: inspection.version,
                      summary: inspection.summary,
                      requestedBy: { type: "actionItem", taskId: task.id, actionItemId: item.id },
                    },
                    app,
                    {
                      way: "Action Item",
                      item: "番が来ていて、まだ",
                      sameAsDefinition: true,
                      openWrite: earlier.some((w) => OPEN_STAGES.has(w.stage)),
                      policy: decision,
                      // 計画を立てたときの版を Action Item がまだ持たないので、版を持つ操作は確かめられないとして自動では書かない（fail closed）
                      planVersion: inspection.version === null ? "計画の版のまま" : "変わった",
                      taskColumn: "やること",
                      trigger: how.trigger,
                      autoTried: earlier.some((w) => w.approval?.by === "自動でやってよい範囲"),
                    },
                    inspection.ready,
                  ).pipe(Effect.option);
                  if (Option.isNone(requested) || requested.value.approval === null) return Option.none<Write>();
                  // あとで範囲を変えても、なぜ書き込んだかを追えるよう、そのときの操作と上限を残す（write.spec）
                  const approved: Write = { ...requested.value, approval: { ...requested.value.approval, policy: { operation: how.operation, limit: limit === "決めていない" ? "ローカルの書き込み" : limit } } };
                  yield* writes.save(approved);
                  return Option.some(approved);
                }),
              );
              if (Option.isNone(reserved)) continue;
              const approved = reserved.value;
              const outcome = yield* provider.execute(approved.subject.uri, approved.operation, approved.params, approved.version);
              const done = outcome.ok ? yield* Effect.orDie(succeed(approved, { kind: "target" })) : yield* Effect.orDie(fail(approved, { kind: "target" }, outcome.kind, outcome.message));
              yield* writes.save(done);
              yield* afterWrite(done);
              touched.push(task.id);
            }
          }
          return touched;
        });

      const recover = () =>
        Effect.gen(function* () {
          for (const write of (yield* writes.all()).filter((w) => w.stage === "書き込み中")) {
            const unknown = yield* Effect.orDie(interrupt(write, app));
            // 外を確かめる口がまだないので、確かめられないとして失敗にし、書き込み先で確かめるよう見せる（やり直さない。write.spec）
            const settled = yield* Effect.orDie(settle(unknown, { kind: "sync" }, "確かめられない"));
            yield* writes.save(settled);
            yield* afterWrite(settled);
            yield* afterEffectWrite(settled);
          }
        });

      const list = () => Effect.gen(function* () {
        const all = (yield* writes.all()).filter((w) => w.stage === "承認待ち" || w.stage === "失敗");
        return yield* Effect.forEach(all, viewOf);
      });

      const withDocs = <A, E>(effect: Effect.Effect<A, E, DocumentStore>) => Effect.provideService(effect, DocumentStore, docs);
      return WriteService.of({
        requestFromItem: (taskId, itemId) => withDocs(requestFromItem(taskId, itemId)),
        list: () => withDocs(list()),
        approve: (id) => withDocs(approveOne(id)),
        cancel: (id) => withDocs(cancelOne(id)),
        recover: () => withDocs(recover()),
        autonomy: () => withDocs(autonomyOf()),
        setLimit: (operation, limit) => withDocs(setLimitOf(operation, limit)),
        autoRun: () => withDocs(autoRunOf()),
        confirmCompletion: (taskId, shown) => withDocs(confirmCompletionOf(taskId, shown)),
        effectAction: (taskId, effectId, action) => withDocs(effectActionOf(taskId, effectId, action)),
      });
    }),
  );
}
