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
import { autoRequestWrite, completeByWrite, effectsOf, itemsOf, type PlanGroup, replaceEffect, turnOf } from "../../../domain/plan/plan.js";
import { confirmCompletion, finishCompletion, noteEffects, receive, type Task } from "../../../domain/task/task.js";
import { abandon, approve, cancel, fail, interrupt, requestWrite, settle, succeed, withdraw, type Write } from "../../../domain/write/write.js";
import { DocumentStore } from "../../../store/document-store.js";
import { withdrawProposalsOfEnded } from "../proposals/withdraw-for-ended.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import type { AutonomyView, Reply, WriteView } from "../../shared/api.js";
import { Planner } from "../plan/planner.js";
import { TaskIds } from "../task-service.js";
import { paramsOf, WRITE_OPERATIONS, WriteProvider, type WriteOutcome } from "./write-provider.js";
import { allowed, clearOperationLimit, type Level, limitOf, setOperationLimit } from "../../../domain/autonomy/autonomy-policy.js";
import { currentPolicy, lockPolicy, policies } from "./autonomy.js";
import { ALL_OPERATIONS, listedInPolicy, operationsOf, ownerOf, UNBOUND_OPERATIONS } from "./autonomy-operations.js";
import { accounts } from "../sources/account-service.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { Denied } from "../../../domain/denied.js";
import { lockWrite, toAccount, withdrawPending, writes } from "./writes.js";

export { currentPolicy, writes };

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
const UNREADABLE_PARAMS = "書き込む中身を読めません";
const STALE_WRITE = "やらなくなった Action Item・終わった Task の書き込みなので、取りやめました";
const UNCONFIRMED_EFFECT = "書けたか確かめられませんでした。書き込み先で確かめてください";
const ACCOUNT_REMOVED_EFFECT = "書き込み先のアカウントを外したので、書き込めませんでした。書き込み先で確かめてください";
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const paramsFromJson = (operation: string, paramsJson: string) => Option.flatMap(decodeJson(paramsJson), (params) => paramsOf(operation, params));
/** 書けたか確かめられずに失敗にしたものは、やり直すと二重に書き込むかもしれないので、書き込み先で確かめるよう案内する（write.spec） */
const unconfirmed = (write: Write) => write.failure?.kind === "書けたか確かめられない";
const nextStepOf = (write: Write) =>
  write.stage !== "失敗" ? null : unconfirmed(write) ? "もう一度頼む前に、書き込み先（GitHub の画面など）で書けたかを確かめてください" : "直したら、Task の計画からもう一度頼んでください";
const finishWrite = (write: Write, outcome: WriteOutcome) =>
  outcome.ok
    ? Effect.orDie(succeed(write, { kind: "target" }))
    : outcome.kind === "書けたか分からない"
      ? // 届いたかもしれないので断られたにはしない。外を確かめる口がまだないので、起動したときと同じく確かめられないとして失敗にする（やり直さない）
        Effect.orDie(Effect.flatMap(interrupt(write, app), (unknown) => settle(unknown, { kind: "sync" }, "確かめられない")))
      : Effect.orDie(fail(write, { kind: "target" }, outcome.kind, outcome.message));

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
    /** 自動でやってよい範囲（つないでいるアカウントごとの、その Source の操作の上限と、アカウントに属さない操作の上限） */
    autonomy(): Effect.Effect<ReadonlyArray<AutonomyView>, StoreCorrupted>;
    /** account が null なら、アカウントに属さない操作（Claude Code の作業）の上限 */
    setLimit(account: string | null, operation: string, limit: Level | null): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 番が来た「自動でやる」書き込みの Action Item のうち、範囲に入るものを、ユーザーが範囲を決めたことを承認として書き込む */
    autoRun(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
    /** 起動したとき、書き込み中のまま残っていた書き込みを、やり直さずに「書けたか分からない」から確かめる */
    recover(): Effect.Effect<void, StoreCorrupted>;
    /** やらなくなった書き込みの Action Item の、承認待ちの書き込みを取りやめる（やめた方針の書き込みを、あとから承認して外に出さないため） */
    withdrawSkipped(taskId: string): Effect.Effect<void, StoreCorrupted>;
    /** アカウントを外した。そのアカウントへの承認待ちの書き込みを取りやめ、書き込み中・書けたか分からないものは失敗にする（外を確かめられないので） */
    forgetAccount(origin: string): Effect.Effect<void, StoreCorrupted>;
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
      const lock = lockWrite;
      const writesOfItem = (itemId: string) => Effect.map(writes.all(), (all) => all.filter((w) => w.requestedBy.type === "actionItem" && w.requestedBy.actionItemId === itemId));

      const sharedWithOf = (write: Write) =>
        Effect.gen(function* () {
          const fact = yield* items.findByUri(write.subject.uri);
          if (Option.isNone(fact)) return [];
          const holders = yield* tasks.listHolding(fact.value.id);
          return holders.filter((task) => task.id !== write.requestedBy.taskId && task.status !== "終わった").map((task) => ({ id: task.id, title: task.title }));
        });

      const viewOf = (write: Write) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(write.requestedBy.taskId);
          return {
            id: write.id,
            taskId: write.requestedBy.taskId,
            taskTitle: Option.isSome(task) ? task.value.title : "",
            summary: write.summary,
            detail: write.detail ?? null,
            stage: write.stage,
            failure: write.failure?.message || write.failure?.kind || null,
            nextStep: nextStepOf(write),
            sharedWith: yield* sharedWithOf(write),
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
          const decoded = paramsFromJson(how.operation, how.paramsJson);
          if (Option.isNone(decoded)) return { ok: false, reason: UNREADABLE_PARAMS } as const;
          const params = decoded.value;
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
                  place: how.place ?? null,
                  operation: how.operation,
                  params,
                  version: inspection.version,
                  summary: inspection.summary,
                  detail: inspection.detail ?? null,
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

      // 頼んだあとに項目が切り出された・まとめられたら、頼んだ Task にはもうないので、項目を今持っている Task を探す（Action Item の ID は Task をまたいで変わらない）
      const holderOf = (taskId: string, itemId: string) =>
        Effect.gen(function* () {
          let found = yield* tasks.find(taskId);
          for (let hops = 0; Option.isSome(found) && found.value.closure?.outcome === "merged" && hops < 10; hops++) found = yield* tasks.find(found.value.closure.into);
          if (Option.isSome(found) && found.value.plan !== null && itemsOf(found.value.plan).some((item) => item.id === itemId)) return found;
          return Option.fromNullishOr((yield* tasks.listForBoard()).find((task) => task.plan !== null && itemsOf(task.plan).some((item) => item.id === itemId)));
        });

      /** 承認待ちのまま、書き込む意味がなくなったか（Action Item をやらなくなった・済んだ、Task が終わった、計画から消えた） */
      const staleWrite = (write: Write) =>
        Effect.gen(function* () {
          if (write.requestedBy.type !== "actionItem") return false;
          const { actionItemId } = write.requestedBy;
          const holder = yield* holderOf(write.requestedBy.taskId, actionItemId);
          if (Option.isNone(holder)) return true;
          const item = itemsOf(holder.value.plan!).find((entry) => entry.id === actionItemId);
          return holder.value.status === "終わった" || item?.status !== "まだ";
        });

      const afterWrite = (write: Write) =>
        Effect.gen(function* () {
          if (write.requestedBy.type !== "actionItem") return;
          const task = yield* holderOf(write.requestedBy.taskId, write.requestedBy.actionItemId);
          if (Option.isNone(task) || task.value.plan === null) return;
          if (write.stage === "書き込んだ") {
            const plan = yield* completeByWrite(task.value.plan, write.requestedBy.actionItemId, app).pipe(Effect.option);
            if (Option.isSome(plan)) yield* planner.progressed(task.value, plan.value, app, write.requestedBy.actionItemId);
            return;
          }
          if (write.stage === "失敗") {
            const brief = unconfirmed(write) ? "書けたか確かめられなかった。もう一度頼む前に、書き込み先で書けたかを確かめる" : `書き込めなかった（${write.failure?.message || write.failure?.kind}）。直してから、もう一度頼む`;
            const next = yield* receive(task.value, app, "書き込めなかった", { brief }, `write:${write.id}`).pipe(Effect.option);
            if (Option.isSome(next)) yield* tasks.save(next.value);
          }
        });

      /** 起動したときに書けたか分からなかった、完了したときにすることの書き込みは、書き込めなかったにして完了待ちに残す */
      const afterEffectWrite = (write: Write, problem: string) =>
        Effect.gen(function* () {
          if (write.requestedBy.type !== "completionEffect" || write.stage !== "失敗") return;
          const { effectId } = write.requestedBy;
          const task = yield* tasks.find(write.requestedBy.taskId);
          if (Option.isNone(task) || task.value.plan === null) return;
          const effect = effectsOf(task.value.plan).find((e) => e.id === effectId);
          if (effect === undefined) return;
          const next = yield* failedEffect(effect, app).pipe(Effect.option);
          if (Option.isNone(next)) return;
          yield* recordEffect(write.requestedBy.taskId, next.value);
          yield* finishEffects(write.requestedBy.taskId, effectId, [problem]);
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
              // Write.approve は Task を見ないので、取りやめる前に承認されても外に出さない（fail closed）
              if (latest.value.stage === "承認待ち" && (yield* staleWrite(latest.value))) {
                yield* writes.save(yield* Effect.orDie(withdraw(latest.value, app)));
                return yield* Effect.result(Effect.fail(new Denied({ entity: "write", operation: "approve", reason: STALE_WRITE })));
              }
              const result = yield* approve(latest.value, user, inspection.version === latest.value.version ? "見せた版のまま" : "変わった", inspection.ready).pipe(Effect.result);
              // 書き込む前に「書き込み中」を保存する（書いている途中でアプリが止まっても、やり直さずに確かめられるように）
              if (result._tag === "Success") yield* writes.save(result.success);
              return result;
            }),
          );
          if (approved._tag === "Failure") return { ok: false, reason: approved.failure.reason } as const;
          const outcome = yield* provider.execute(approved.success.subject.uri, approved.success.operation, approved.success.params, approved.success.version);
          const done = yield* finishWrite(approved.success, outcome);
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

      const taskLock = (taskId: string) => lock(`task:${taskId}`);

      const deliver = (taskId: string, effect: CompletionEffect) =>
        Effect.gen(function* () {
          if (Option.isNone(paramsOf(effect.operation, effect.params))) return { effect: yield* Effect.orDie(failedEffect(effect, app)), problem: UNREADABLE_PARAMS };
          const inspection = yield* provider.inspect(effect.subject.uri, effect.operation, effect.params);
          // 見せたときの版を持たない（版を持たせる前に保存した・書き込み先に聞けなかった）ものは、書き込み先が版を持つなら、見せたあとに変わったかを確かめられないので、変わったとして書き込まない（fail closed）
          const version = effect.version === inspection.version ? (effect.version === null ? "版を持たない" : "見せた版のまま") : "変わった";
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
                  detail: inspection.detail ?? null,
                  requestedBy: { type: "completionEffect", taskId, effectId: effect.id },
                },
                app,
                { way: "完了したときにすること", confirmed: true, openWrite: open, version },
                inspection.ready,
              ).pipe(Effect.result);
              // 書き込む前に「書き込み中」を保存する（途中で止まっても、やり直さずに確かめられるように）
              if (result._tag === "Success") yield* writes.save(result.success);
              return result;
            }),
          );
          if (asked._tag === "Failure") {
            const problem = inspection.reason ?? (effect.version === null && version === "変わった" ? "見せたときの版がないので、版を確かめられません。書き込み先で操作して ☑ を外してください" : asked.failure.reason);
            return { effect: yield* Effect.orDie(failedEffect(effect, app)), problem };
          }
          const outcome = yield* provider.execute(asked.success.subject.uri, asked.success.operation, asked.success.params, asked.success.version);
          const done = yield* finishWrite(asked.success, outcome);
          yield* writes.save(done);
          return outcome.ok ? { effect: yield* Effect.orDie(writtenEffect(effect, app)), problem: null } : { effect: yield* Effect.orDie(failedEffect(effect, app)), problem: outcome.message };
        });

      /** 完了したときにすることの進みを、読み直した Task に 1 件ずつ残す（書き込みを待つあいだに Task が変わっていても、上書きしないように） */
      const recordEffect = (taskId: string, effect: CompletionEffect) =>
        taskLock(taskId)(
          Effect.gen(function* () {
            const latest = yield* tasks.find(taskId);
            if (Option.isNone(latest) || latest.value.plan === null) return;
            yield* tasks.save(yield* noteEffects(latest.value, app, replaceEffect(latest.value.plan, effect), effect.id));
          }),
        );

      const finishEffects = (taskId: string, target: string, problems: ReadonlyArray<string>) =>
        taskLock(taskId)(
          Effect.gen(function* () {
            const latest = yield* tasks.find(taskId);
            if (Option.isNone(latest)) return;
            let next = latest.value;
            if (problems.length > 0) {
              const brief = `完了したときにすることを書き込めなかった（${problems.join("・")}）。直してもう一度頼むか、☑ を外す`;
              next = yield* receive(next, app, "書き込めなかった", { brief }, `effects:${target}:${next.history.length}`).pipe(Effect.orElseSucceed(() => next));
            }
            if (next.status === "完了待ち" && next.plan !== null && allSettled(effectsOf(next.plan))) next = yield* Effect.orDie(finishCompletion(next, app, "すべて済んだ"));
            if (next !== latest.value) yield* tasks.save(next);
            if (next.status === "終わった" && latest.value.status !== "終わった") yield* withdrawProposalsOfEnded(tasks, taskId);
          }),
        );

      const confirmCompletionOf = (taskId: string, shown: ReadonlyArray<ShownEffect>) =>
        Effect.gen(function* () {
          const fired = yield* taskLock(taskId)(
            Effect.gen(function* () {
              const found = yield* tasks.find(taskId);
              if (Option.isNone(found)) return { ok: false, reason: "Task が見つかりません" } as const;
              const current = found.value.plan === null ? [] : checklistOf(effectsOf(found.value.plan));
              const confirmed = yield* confirmCompletion(found.value, user, sameChecklist(current, shown) ? "見せたとおり" : "変わった").pipe(Effect.result);
              if (confirmed._tag === "Failure") return { ok: false, reason: confirmed.failure.reason } as const;
              if (found.value.plan === null) return { ok: true, requested: [] } as const;
              let plan = found.value.plan;
              const requested: CompletionEffect[] = [];
              for (const effect of effectsOf(plan).filter((e) => e.checked && e.delivery === "まだ")) {
                const next = yield* Effect.orDie(fireEffect(effect, app, yield* ids.next));
                plan = replaceEffect(plan, next);
                requested.push(next);
              }
              // 書き込み先を呼ぶ前に、頼んだことを保存する（書いている途中で止まっても起動したときに確かめられ、待つあいだの、やらない・やり直す・もう一度の完了を断れるように）
              if (requested.length > 0) yield* tasks.save(yield* noteEffects(found.value, app, plan, "完了のボタン"));
              return { ok: true, requested } as const;
            }),
          );
          if (!fired.ok) return { ok: false, reason: fired.reason } as const;
          const problems: string[] = [];
          for (const effect of fired.requested) {
            const result = yield* deliver(taskId, effect);
            yield* recordEffect(taskId, result.effect);
            if (result.problem !== null) problems.push(result.problem);
          }
          yield* finishEffects(taskId, "完了のボタン", problems);
          return { ok: true, value: null } as const;
        });

      const effectActionOf = (taskId: string, effectId: string, action: "check" | "uncheck" | "retry") =>
        Effect.gen(function* () {
          const changed = yield* taskLock(taskId)(
            Effect.gen(function* () {
              const found = yield* tasks.find(taskId);
              if (Option.isNone(found) || found.value.plan === null) return { ok: false, reason: "Task が見つかりません" } as const;
              const effect = effectsOf(found.value.plan).find((e) => e.id === effectId);
              if (effect === undefined) return { ok: false, reason: "完了したときにすることが見つかりません" } as const;
              const result = yield* (action === "check" ? checkEffect(effect, user) : action === "uncheck" ? uncheckEffect(effect, user) : retryEffect(effect, user, yield* ids.next)).pipe(Effect.result);
              if (result._tag === "Failure") return { ok: false, reason: result.failure.reason } as const;
              yield* tasks.save(yield* noteEffects(found.value, app, replaceEffect(found.value.plan, result.success), effectId));
              return { ok: true, effect: result.success } as const;
            }),
          );
          if (!changed.ok) return { ok: false, reason: changed.reason } as const;
          const problems: string[] = [];
          if (action === "retry") {
            const result = yield* deliver(taskId, changed.effect);
            yield* recordEffect(taskId, result.effect);
            if (result.problem !== null) problems.push(result.problem);
          }
          yield* finishEffects(taskId, effectId, problems);
          return { ok: true, value: null } as const;
        });

      const policyOf = currentPolicy;

      const rowsOf = (policy: Effect.Success<typeof currentPolicy>, account: string | null, operations: ReadonlyArray<{ name: string; label: string; level: Level }>) =>
        operations.map((op) => {
          const limit = limitOf(policy, account, op.name);
          return { operation: op.name, label: op.label, level: op.level, limit: limit === "決めていない" ? null : limit };
        });

      const autonomyOf = () =>
        Effect.gen(function* () {
          const policy = yield* policyOf;
          const listed = (yield* accounts.all()).filter(listedInPolicy);
          return [
            ...listed.map((account) => ({
              account: { id: account.id, label: account.label, origin: account.origin, status: account.status as "つないでいる" | "つなぎ直しが要る" },
              rows: rowsOf(policy, account.id, operationsOf(account)),
            })),
            { account: null, rows: rowsOf(policy, null, UNBOUND_OPERATIONS) },
          ];
        });

      const setLimitOf = (accountId: string | null, operation: string, limit: Level | null) =>
        lockPolicy("current")(
          Effect.gen(function* () {
            if (!ALL_OPERATIONS.some((op) => op.name === operation)) return { ok: false, reason: "その操作はありません" } as const;
            const key = { account: accountId, operation };
            const policy = yield* policyOf;
            let next;
            if (limit === null) next = yield* Effect.orDie(clearOperationLimit(policy, user, key));
            else {
              // 外したばかりのアカウントに上限を書き戻さないよう、鍵の中で今のアカウントを読む
              const account = accountId === null ? Option.none() : yield* accounts.find(accountId);
              if (accountId !== null && Option.isNone(account)) return { ok: false, reason: "アカウントが見つかりません" } as const;
              const held = Option.match(account, { onNone: () => UNBOUND_OPERATIONS, onSome: operationsOf }).some((op) => op.name === operation);
              const state = Option.match(account, { onNone: () => "アカウントに属さない操作" as const, onSome: (a) => a.status });
              const result = yield* setOperationLimit(policy, user, key, limit, state, held ? "その Source が持つ操作" : "その Source が持たない操作").pipe(Effect.result);
              if (result._tag === "Failure") return { ok: false, reason: result.failure.reason } as const;
              next = result.success;
            }
            yield* policies.save({ id: "current", policy: next });
            return { ok: true, value: null } as const;
          }),
        );

      const autoRunOf = () =>
        Effect.gen(function* () {
          const policy = yield* policyOf;
          const known = yield* accounts.all();
          const touched: string[] = [];
          for (const task of (yield* tasks.listForBoard()).filter((t) => t.status === "やること" && t.plan !== null)) {
            const own = new Set((yield* items.findMany(task.sourceItemIds)).map((fact) => fact.uri));
            for (const item of itemsOf(task.plan!)) {
              const how = item.definition.how;
              if (how.type !== "write") continue;
              if (Option.isNone(yield* autoRequestWrite(task.plan!, item.id, app).pipe(Effect.option))) continue;
              const level = WRITE_OPERATIONS.find((op) => op.name === how.operation)?.level ?? "外への書き込み（本番）";
              const owner = ownerOf(known, how.subjectUri);
              const limit = owner === undefined ? "決めていない" : limitOf(policy, owner.id, how.operation);
              const decision = allowed(level, owner === undefined ? "特定できない" : "特定できた", limit, own.has(how.subjectUri) ? "その Task の事実そのもの" : "ほかの対象（同じアカウントでも）");
              if (decision !== "自動でやる") continue;
              const decoded = paramsFromJson(how.operation, how.paramsJson);
              if (Option.isNone(decoded)) continue;
              const params = decoded.value;
              const inspection = yield* provider.inspect(how.subjectUri, how.operation, params);
              const reserved = yield* lock(`item:${item.id}`)(
                Effect.gen(function* () {
                  // 問い合わせを待つあいだに、ほかの autoRun や頼みが同じ Action Item に書き込みを作っているかもしれないので、ここで読む
                  // 頼んだ Task では絞らない（切り出し・まとめで項目が別の Task に移っても、前に頼んだ書き込みを数えるため）
                  const earlier = yield* writesOfItem(item.id);
                  const requested = yield* requestWrite(
                    {
                      id: yield* ids.next,
                      subject: { uri: how.subjectUri },
                      place: how.place ?? null,
                      operation: how.operation,
                      params,
                      version: inspection.version,
                      summary: inspection.summary,
                  detail: inspection.detail ?? null,
                      requestedBy: { type: "actionItem", taskId: task.id, actionItemId: item.id },
                    },
                    app,
                    {
                      way: "Action Item",
                      item: "番が来ていて、まだ",
                      sameAsDefinition: true,
                      openWrite: earlier.some((w) => OPEN_STAGES.has(w.stage)),
                      policy: decision,
                      planVersion: (how.version ?? null) === inspection.version ? "計画の版のまま" : "変わった",
                      taskColumn: "やること",
                      trigger: how.trigger,
                      autoTried: earlier.some((w) => w.approval?.by === "自動でやってよい範囲"),
                      limit: limit === "決めていない" ? "ローカルの書き込み" : limit,
                    },
                    inspection.ready,
                  ).pipe(Effect.option);
                  if (Option.isNone(requested) || requested.value.approval === null) return Option.none<Write>();
                  yield* writes.save(requested.value);
                  return requested;
                }),
              );
              if (Option.isNone(reserved)) continue;
              const approved = reserved.value;
              const outcome = yield* provider.execute(approved.subject.uri, approved.operation, approved.params, approved.version);
              const done = yield* finishWrite(approved, outcome);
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
            yield* afterEffectWrite(settled, UNCONFIRMED_EFFECT);
          }
        });

      const withdrawSkippedOf = (taskId: string) =>
        Effect.gen(function* () {
          const task = yield* tasks.find(taskId);
          if (Option.isNone(task)) return;
          const own = new Set(task.value.plan === null ? [] : itemsOf(task.value.plan).map((item) => item.id));
          const pending = (yield* writes.all()).filter(
            (w) => w.stage === "承認待ち" && w.requestedBy.type === "actionItem" && (w.requestedBy.taskId === taskId || own.has(w.requestedBy.actionItemId)),
          );
          for (const write of pending) {
            yield* lock(`write:${write.id}`)(
              Effect.gen(function* () {
                const latest = yield* writes.find(write.id);
                if (Option.isNone(latest) || !(yield* staleWrite(latest.value))) return;
                const withdrawn = yield* withdraw(latest.value, app).pipe(Effect.option);
                if (Option.isSome(withdrawn)) yield* writes.save(withdrawn.value);
              }),
            );
          }
        });

      const forgetAccountOf = (origin: string) =>
        Effect.gen(function* () {
          const match = toAccount(origin);
          yield* withdrawPending(match);
          for (const write of (yield* writes.all()).filter((w) => (w.stage === "書き込み中" || w.stage === "書けたか分からない") && match(w))) {
            const abandoned = yield* lock(`write:${write.id}`)(
              Effect.gen(function* () {
                const latest = yield* writes.find(write.id);
                if (Option.isNone(latest)) return Option.none<Write>();
                const next = yield* abandon(latest.value, app).pipe(Effect.option);
                if (Option.isSome(next)) yield* writes.save(next.value);
                return next;
              }),
            );
            if (Option.isNone(abandoned)) continue;
            yield* afterWrite(abandoned.value);
            yield* afterEffectWrite(abandoned.value, ACCOUNT_REMOVED_EFFECT);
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
        withdrawSkipped: (taskId) => withDocs(withdrawSkippedOf(taskId)),
        forgetAccount: (origin) => withDocs(forgetAccountOf(origin)),
        autonomy: () => withDocs(autonomyOf()),
        setLimit: (account, operation, limit) => withDocs(setLimitOf(account, operation, limit)),
        autoRun: () => withDocs(autoRunOf()),
        confirmCompletion: (taskId, shown) => withDocs(confirmCompletionOf(taskId, shown)),
        effectAction: (taskId, effectId, action) => withDocs(effectActionOf(taskId, effectId, action)),
      });
    }),
  );
}
