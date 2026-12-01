import { withdraw as withdrawEffect } from "../../domain/completion-effect/completion-effect.js";
import { ImprovementLog } from "./improvement/improvement-log.js";
import { randomUUID } from "node:crypto";
import { Context, Effect, Layer, Option } from "effect";
import { absorbMerged, complete, defineCompletionByHand, detachFact, dismiss, markOf, mergeInto, receive, reopen, setDue, splitOut, type Task, create, view, noteEffects } from "../../domain/task/task.js";
import { removeTask } from "../../domain/routing/routing.js";
import { detachNeedsReplanQuestion, interpretDetach } from "../../llm/decision/questions/index.js";
import { rewriteTaskWriting } from "../../llm/generation/writings/index.js";
import { AiServices } from "./ai/ai-services.js";
import { routings } from "./ingest/router.js";
import { withdrawProposalsOfEnded } from "./proposals/withdraw-for-ended.js";
import { factMaterialOf, taskMaterialOf } from "./materials.js";
import { isActiveRun } from "../../domain/agent/agent-run.js";
import type { Prioritization } from "../../domain/priority/prioritization.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { TaskStore } from "../../store/task-store.js";
import { DocumentStore } from "../../store/document-store.js";
import { agentRuns, runsOfTask } from "./agent/agent-runs.js";
import type { SourceItem } from "../../domain/source-item/source-item.js";
import { factViewOf, sourceOf } from "./materials.js";

const DETACH_UNSURE = "外した事実で、計画を見直す必要があるか分からなかった。確かめる";
import type { BoardCard, Command, PriorityView, Reply, TaskView } from "../shared/api.js";
import { type BusyKind, busyDuring, TaskBusy } from "./task-busy.js";
import { Later, laterOf } from "./later.js";
import { Prioritizer } from "./prioritizer.js";
import { Planner } from "./plan/planner.js";
import { appendItem, fromDrafts, type PlanGroup, thenOf, turnsOf, effectsOf, replaceEffect } from "../../domain/plan/plan.js";
import type { PlanRow } from "../shared/api.js";

export class TaskIds extends Context.Service<TaskIds, { readonly next: Effect.Effect<string> }>()("live-todo/desktop/TaskIds") {
  static readonly random = Layer.succeed(TaskIds, TaskIds.of({ next: Effect.sync(() => randomUUID()) }));
}

/** テスト用。t1, t2, … と順に振る */
export const sequentialIds = (prefix: string) =>
  Layer.sync(TaskIds, () => {
    let n = 0;
    return TaskIds.of({ next: Effect.sync(() => `${prefix}${++n}`) });
  });

const user = { kind: "user" } as const;

/** 完了したときにすることがまだあれば、完了にすると完了待ちになる */
export const effectsFact = (task: Task) =>
  task.plan !== null && effectsOf(task.plan).some((effect) => effect.delivery === "まだ") ? ("完了したときにすることがある" as const) : ("完了したときにすることがない" as const);
/** 書き込みを頼んで結果を待っているものがあれば、やらない・やり直すはできない（宙に浮かないように） */
export const inFlightOf = (task: Task) => (task.plan !== null && effectsOf(task.plan).some((effect) => effect.delivery === "頼んだ") ? ("頼んだものがある" as const) : ("頼んだものはない" as const));
/** やらないことにしたら、まだ頼んでいない・書き込めなかった完了したときにすることを取りやめる */
export const withdrawEffects = (task: Task) =>
  Effect.gen(function* () {
    if (task.plan === null) return task;
    let plan = task.plan;
    for (const effect of effectsOf(plan)) {
      const withdrawn = yield* withdrawEffect(effect, { kind: "app" }).pipe(Effect.option);
      if (Option.isSome(withdrawn)) plan = replaceEffect(plan, withdrawn.value);
    }
    return plan === task.plan ? task : yield* noteEffects(task, { kind: "app" }, plan, "取りやめた");
  });
const NOT_FOUND = "Task が見つかりません";

/** 切り出した項目のもとの事実。事実から足した項目は、足したもとの事実だけ。どの事実から来たか分からない項目が混ざれば、この Task の事実をすべて持たせる（関係のないものは、あとで外す） */
export const factsOfSplit = (task: Task, items: ReadonlyArray<{ readonly addedFrom: string | null }>) =>
  items.some((item) => item.addedFrom === null) ? task.sourceItemIds : [...new Set(items.map((item) => item.addedFrom!))];

/**
 * Task の項目を切り出して新しい Task にする（Task の画面の「切り出す」と、切り出す提案を受け入れたとき。task.spec の splitOut）。
 * できた Task の ID を返す
 */
export const splitTaskOut = (
  deps: { readonly store: TaskStore["Service"]; readonly prioritizer: Prioritizer["Service"]; readonly ids: TaskIds["Service"] },
  input: { readonly id: string; readonly itemIds: ReadonlyArray<string>; readonly title: string },
) =>
  Effect.gen(function* () {
    const { store, prioritizer, ids } = deps;
    const found = yield* store.find(input.id);
    if (Option.isNone(found)) return failed(NOT_FOUND);
    const split = yield* splitOut(found.value, user, input.itemIds).pipe(Effect.result);
    if (split._tag === "Failure") return failed(split.failure.reason);
    const plan = split.success.items.reduce((acc, item) => appendItem(acc, item), fromDrafts({ type: "serial", items: [] }, () => "").plan);
    const created = yield* create({ id: yield* ids.next, title: input.title, actor: user, origin: "切り出した", sourceItemIds: factsOfSplit(found.value, split.success.items), plan }).pipe(Effect.result);
    if (created._tag === "Failure") return failed(created.failure.reason);
    // 受け取る側を先に保存する（もとの Task から先に外すと、そのあとで失敗したときに項目が宙に浮くため）。優先度は Task を指すので、Task を保存してから決め直す
    yield* store.save(created.success);
    yield* store.update(created.success.id, prioritizer.refresh);
    const source = yield* store.update(input.id, (task) => Effect.flatMap(splitOut(task, user, input.itemIds), (latest) => prioritizer.refresh(latest.task))).pipe(Effect.result);
    if (source._tag === "Failure") return "reason" in source.failure ? failed(source.failure.reason) : yield* Effect.fail(source.failure);
    return { ok: true, value: created.success.id } as Reply<string>;
  });

const priorityOf = (p: Prioritization | undefined): PriorityView =>
  p === undefined ? { status: "未判定", level: null, reason: null } : { status: p.status, level: p.priority?.level ?? null, reason: p.priority?.reason ?? null };

/** 計画の木を、字下げ付きの行の並びにする（画面はこの順に並べる） */
export function planRowsOf(plan: PlanGroup): PlanRow[] {
  const turns = turnsOf(plan);
  const rows: PlanRow[] = [];
  let branches = 0;
  const walk = (group: PlanGroup, depth: number) => {
    for (const node of group.nodes) {
      if (node.type === "group") {
        rows.push({ kind: "group", id: `group-${rows.length}`, title: node.group.arrangement === "parallel" ? "同時に進める" : "順に進める", depth, turn: null, completes: false, how: null, options: [], chosen: null, added: false, decision: null, condition: null, due: null });
        walk(node.group, depth + 1);
      } else if (node.type === "branch") {
        const title = node.state === "取りやめた" ? `「${node.option}」を選んでいた（選び直した）` : `「${node.option}」を選んだ${node.plan === null ? "（AI が先の計画を考えています）" : ""}`;
        rows.push({ kind: "branch", id: `branch-${node.decisionId}-${branches++}`, title, depth, turn: null, completes: false, how: null, options: [], chosen: null, added: false, decision: null, condition: null, due: null });
        if (node.plan !== null && node.state === "進めている") walk(node.plan, depth + 1);
      } else if (node.type === "item") {
        const { item } = node;
        const how = item.definition.how;
        rows.push({
          kind: how.type === "decision" ? "decision" : "item",
          id: item.id,
          title: how.type === "decision" ? how.question : item.definition.title,
          depth,
          turn: turns.get(item.id) ?? null,
          completes: item.definition.completes,
          how: how.type,
          options: how.type === "decision" ? how.options.map((option) => option.label) : [],
          chosen: item.chosen ?? null,
          added: item.addedFrom !== null,
          decision:
            how.type === "decision"
              ? {
                  kind: how.kind,
                  howToCheck: how.howToCheck,
                  compared: how.recommendation !== undefined,
                  recommendation: how.recommendation ?? null,
                  options: how.options.map((option) => ({ label: option.label, gains: option.gains ?? [], costs: option.costs ?? [], unclear: option.unclear ?? [], then: thenOf(option) })),
                }
              : null,
          condition: how.type === "condition" ? { label: how.label, observed: item.observed ?? "まだ" } : null,
          due: item.definition.due,
        });
      }
    }
  };
  walk(plan, 0);
  return rows;
}

const toView = (task: Task, number: number | null, p: Prioritization | undefined, facts: ReadonlyArray<SourceItem>, agentRunViews: TaskView["agentRuns"], processing: BusyKind | null = null): TaskView => ({
  id: task.id,
  number,
  title: task.title,
  brief: task.brief,
  status: task.status,
  completion: task.completion,
  closure: task.closure,
  due: task.due,
  mark: markOf(task),
  priority: priorityOf(p),
  facts: facts.map(factViewOf),
  plan: task.plan === null ? null : planRowsOf(task.plan),
  effects: task.plan === null ? [] : effectsOf(task.plan).map((effect) => ({ id: effect.id, title: effect.title, target: effect.subject.uri, operation: effect.operation, checked: effect.checked, delivery: effect.delivery })),
  agentRuns: agentRunViews,
  recurringDraft: task.recurringDraft,
  processing,
  history: task.history,
  createdAt: task.createdAt,
});

const toCard = (task: Task, number: number | null, p: Prioritization | undefined, facts: ReadonlyArray<SourceItem>, working: boolean, processing: BusyKind | null): BoardCard => ({
  id: task.id,
  number,
  title: task.title,
  status: task.status,
  mark: markOf(task),
  due: task.due?.text ?? null,
  blocksOthers: task.blocksOthers,
  priority: priorityOf(p),
  sources: [...new Set(facts.map((fact) => sourceOf(fact.uri)))],
  working,
  processing,
});

const failed = (reason: string): Reply<never> => ({ ok: false, reason });

/**
 * 画面からの操作を、ユーザーの操作として Task に当てて保存する。断られた理由は spec の文のまま返す。
 * 完了したときにすること・書き込みの頼みはまだないので、complete・dismiss・reopen にはそれがない前提を渡す（Completion Effect の縦の一本で、実際の状態に置き換える）。
 */
export class TaskService extends Context.Service<
  TaskService,
  {
    command(command: Command): Effect.Effect<Reply<TaskView>>;
    board(): Effect.Effect<Reply<ReadonlyArray<BoardCard>>>;
    task(id: string): Effect.Effect<Reply<TaskView>>;
    onChanged(listener: (taskId: string) => void): Effect.Effect<void>;
    /** 開いている Task の優先度を、今日の日付で決め直す（日が変わったとき・起動したとき） */
    refreshAll(): Effect.Effect<void>;
    /** ほかの口（取り込み・提案）で Task が変わったことを、画面に知らせる */
    notify(taskId: string): Effect.Effect<void>;
  }
>()("live-todo/desktop/TaskService") {
  static readonly layer = Layer.effect(
    TaskService,
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const priorities = yield* PrioritizationStore;
      const items = yield* SourceItemStore;
      const prioritizer = yield* Prioritizer;
      const planner = yield* Planner;
      const ids = yield* TaskIds;
      const docs = yield* DocumentStore;
      const busy = yield* Effect.serviceOption(TaskBusy);
      const later = laterOf(yield* Effect.serviceOption(Later), busyDuring(busy));
      /** 画面の操作のあとに、AI に頼む処理を後から行う（task.spec: 画面の操作は AI の答えを待たない）。終わったら画面に知らせる */
      const afterward = (id: string, effect: Effect.Effect<unknown, unknown>) =>
        later.run(
          [id],
          "計画",
          effect.pipe(
            Effect.asVoid,
            Effect.catchCause((cause) => Effect.logWarning("後から行う処理ができなかった").pipe(Effect.annotateLogs({ taskId: id, cause: String(cause) }))),
            Effect.ensuring(Effect.suspend(() => notify(id))),
          ),
        );
      const ai = yield* AiServices;
      const improvement = yield* ImprovementLog;
      const notify = (id: string) => Effect.sync(() => listeners.forEach((listener) => listener(id)));
      const viewOf = (task: Task) =>
        Effect.gen(function* () {
          const p = yield* priorities.find(task.id);
          const facts = yield* items.findMany(task.sourceItemIds);
          const runs = yield* agentRuns.all().pipe(Effect.provideService(DocumentStore, docs));
          const numbers = yield* store.numbersOf([task.id]);
          const processing = Option.isSome(busy) ? ((yield* busy.value.current).get(task.id) ?? null) : null;
          return toView(task, numbers.get(task.id) ?? null, Option.getOrUndefined(p), facts, runsOfTask(runs, task.id), processing);
        });
      const listeners: Array<(taskId: string) => void> = [];
      // 優先度を後から決めた（Prioritizer.deferred）ときも、画面に知らせる
      yield* prioritizer.onJudged((id) => listeners.forEach((listener) => listener(id)));
      const saved = (updated: Option.Option<Task>) =>
        Effect.gen(function* () {
          if (Option.isNone(updated)) return failed(NOT_FOUND);
          yield* notify(updated.value.id);
          return { ok: true, value: yield* viewOf(updated.value) } as Reply<TaskView>;
        });

      // 優先度を決め直して出来事を足し、Task と一緒に保存する（spec の links: Task の操作 → 優先度）
      const apply = (id: string, change: (task: Task) => Effect.Effect<Task, { readonly reason: string }>) =>
        store.update(id, (task) => Effect.flatMap(change(task), prioritizer.refresh)).pipe(
          Effect.matchEffect({ onFailure: (error) => ("reason" in error ? Effect.succeed(failed(error.reason)) : Effect.fail(error)), onSuccess: saved }),
        );

      // 優先度の操作は Prioritizer が優先度を保存し、出来事を足した Task を返す
      const applyPriority = (id: string, change: (task: Task) => Effect.Effect<Task, { readonly reason: string } | { readonly _tag: "StoreCorrupted" }>) =>
        store.update(id, change).pipe(
          Effect.matchEffect({ onFailure: (error) => Effect.succeed(failed("reason" in error ? error.reason : "保存した Task を読めませんでした")), onSuccess: saved }),
        );

      // 計画は Planner が保存するので、ここでは読み直して知らせるだけ
      const afterPlan = (id: string) =>
        Effect.gen(function* () {
          const found = yield* store.find(id);
          if (Option.isNone(found)) return failed(NOT_FOUND);
          yield* notify(id);
          return { ok: true, value: yield* viewOf(found.value) } as Reply<TaskView>;
        });

      /** 外した事実に書き込む完了したときにすることを取りやめる（Decisions を通さない。完了待ちでは計画を直せないので、先に外す） */
      const withdrawEffectsOn = (task: Task, uri: string | null) =>
        Effect.gen(function* () {
          if (task.plan === null || uri === null) return task;
          let plan = task.plan;
          for (const effect of effectsOf(plan).filter((e) => e.subject.uri === uri)) {
            const withdrawn = yield* withdrawEffect(effect, { kind: "app" }).pipe(Effect.option);
            if (Option.isSome(withdrawn)) plan = replaceEffect(plan, withdrawn.value);
          }
          return plan === task.plan ? task : yield* noteEffects(task, { kind: "app" }, plan, "取りやめた");
        });

      /**
       * 事実が外れたことを Task が受け取る（task.spec の detachFact → receive）。Decisions で計画を見直す必要があるかを見て、要るなら Generation が計画を直す。
       * 迷った・書けなかった・AI に届かなかったら、黙って変えずに「確かめる」を書く（fail closed）。計画を直せるのは、やること の Task だけ。
       */
      const replanAfterDetach = (taskId: string, detached: SourceItem, cause: string) =>
        Effect.gen(function* () {
          const found = yield* store.find(taskId);
          if (Option.isNone(found) || found.value.status !== "やること" || found.value.plan === null) return;
          const unsure = store.update(taskId, (latest) => Effect.flatMap(Effect.orDie(receive(latest, { kind: "agent" }, "事実", { brief: DETACH_UNSURE }, cause)), prioritizer.refresh));
          const decisions = yield* ai.decisions;
          const generation = yield* ai.generation;
          if (Option.isNone(decisions) || Option.isNone(generation)) return yield* unsure;
          const material = taskMaterialOf(found.value, yield* items.findMany(found.value.sourceItemIds));
          const asked = yield* decisions.value.ask(detachNeedsReplanQuestion, { task: material, detached: factMaterialOf(detached) }).pipe(Effect.option);
          if (Option.isNone(asked)) return yield* unsure;
          const verdict = interpretDetach(asked.value.answers);
          if (verdict === "そのまま") return;
          if (verdict === "迷った") return yield* unsure;
          const written = yield* generation.value
            .write(rewriteTaskWriting, { task: material, arrival: { kind: "事実が外れた", fact: factMaterialOf(detached), changedLines: [], agentOutcome: null } })
            .pipe(Effect.option);
          if (Option.isNone(written) || written.value.answer._tag === "Unanswered" || written.value.answer.value.plan === null) return yield* unsure;
          const rewritten = written.value.answer.value;
          yield* store.update(taskId, (latest) => Effect.flatMap(Effect.orDie(receive(latest, { kind: "agent" }, "事実", { title: rewritten.title, brief: rewritten.brief }, cause)), prioritizer.refresh));
          const adopted = yield* planner.adopt(taskId, rewritten.plan!);
          if (!adopted.ok) yield* store.update(taskId, (latest) => (latest.brief === DETACH_UNSURE ? Effect.succeed(latest) : Effect.flatMap(Effect.orDie(receive(latest, { kind: "agent" }, "事実", { brief: DETACH_UNSURE }, `${cause}:plan`)), prioritizer.refresh)));
        });

      const detachOne = (taskId: string, sourceItemId: string) =>
        Effect.gen(function* () {
          const found = yield* store.find(taskId);
          if (Option.isNone(found)) return failed(NOT_FOUND);
          if (!found.value.sourceItemIds.includes(sourceItemId)) return failed("この Task の事実ではありません");
          const detached = yield* items.find(sourceItemId);
          const uri = Option.isSome(detached) ? detached.value.uri : null;
          const cause = `detach:${sourceItemId}:${found.value.history.length}`;
          const reply = yield* apply(taskId, (task) => Effect.flatMap(withdrawEffectsOn(task, uri), (withdrawn) => detachFact(withdrawn, user, sourceItemId)));
          if (!reply.ok) return reply;
          yield* improvement.append({ type: "correction", action: "事実を外した", sourceItemIds: [sourceItemId], taskId });
          // どの Task にも残らない事実は、どうするかをユーザーに決めてもらう（routing.spec の removeTask）
          const routing = yield* routings.find(sourceItemId).pipe(Effect.provideService(DocumentStore, docs));
          if (Option.isSome(routing)) {
            const remaining = (yield* store.listHolding(sourceItemId)).length > 0 ? "ほかの Task に残る" : "どの Task にも残らない";
            const next = yield* removeTask(routing.value, user, remaining).pipe(Effect.option);
            if (Option.isSome(next)) yield* routings.save({ ...next.value, id: sourceItemId }).pipe(Effect.provideService(DocumentStore, docs));
          }
          if (Option.isSome(detached)) yield* afterward(taskId, replanAfterDetach(taskId, detached.value, cause));
          return yield* afterPlan(taskId);
        });

      const ending = <A, E, R>(id: string, op: Effect.Effect<Reply<A>, E, R>) =>
        Effect.tap(op, (reply) => (reply.ok ? withdrawProposalsOfEnded(store, id).pipe(Effect.provideService(DocumentStore, docs)) : Effect.void));

      const completionFacts = (task: Task) => ({ effects: effectsFact(task), added: "足した項目はすべて済んだ" }) as const;

      const command = (input: Command): Effect.Effect<Reply<TaskView>> =>
        Effect.gen(function* () {
          switch (input._tag) {
            case "CreateTask": {
              const id = yield* ids.next;
              return yield* create({ id, title: input.title, brief: input.brief, actor: user, origin: "手で足した" }).pipe(
                Effect.tap((task) => store.save(task)),
                Effect.matchEffect({ onFailure: (error) => Effect.succeed(failed(error.reason)), onSuccess: (task) => apply(task.id, Effect.succeed) }),
              );
            }
            case "CompleteTask":
              return yield* ending(input.id, apply(input.id, (task) => complete(task, user, "自分で完了にした", completionFacts(task))));
            case "SplitOut": {
              const split = yield* splitTaskOut({ store, prioritizer, ids }, input);
              if (!split.ok) return split;
              yield* notify(input.id);
              return yield* saved(yield* store.find(split.value));
            }
            case "MergeInto": {
              const [from, into] = [yield* store.find(input.id), yield* store.find(input.into)];
              if (Option.isNone(from) || Option.isNone(into)) return failed(NOT_FOUND);
              const working = (yield* agentRuns.all().pipe(Effect.provideService(DocumentStore, docs))).some((run) => run.taskId === input.id && isActiveRun(run));
              const aiWork = working ? "作業中" : "作業していない";
              const merged = yield* mergeInto(from.value, user, aiWork, input.into).pipe(Effect.result);
              if (merged._tag === "Failure") return failed(merged.failure.reason);
              // まとめ先が受け取ってから、この Task を終える（先に終えると、まとめ先が受け取れなかったときに項目が宙に浮くため）
              const absorbed = yield* store.update(input.into, (task) => Effect.flatMap(absorbMerged(task, user, from.value), prioritizer.refresh)).pipe(Effect.result);
              if (absorbed._tag === "Failure") return "reason" in absorbed.failure ? failed(absorbed.failure.reason) : yield* Effect.fail(absorbed.failure);
              yield* notify(input.into);
              return yield* ending(input.id, apply(input.id, (task) => mergeInto(task, user, aiWork, input.into)));
            }
            case "DismissTask":
              return yield* ending(input.id, apply(input.id, (task) => Effect.flatMap(dismiss(task, user, "自分で片付けた", inFlightOf(task)), withdrawEffects)));
            case "ReopenTask": {
              const reply = yield* apply(input.id, (task) => reopen(task, user, inFlightOf(task)));
              // やり直したら、計画を立て直す（前の Action Item は済んだまま残るので、そのままでは二度と自動で終わらないため。task.spec）
              if (!reply.ok) return reply;
              const reopened = yield* store.find(input.id);
              if (Option.isSome(reopened) && reopened.value.plan !== null) yield* afterward(input.id, planner.revise(reopened.value));
              return yield* afterPlan(input.id);
            }
            case "RevisePlan": {
              const found = yield* store.find(input.id);
              if (Option.isNone(found)) return failed(NOT_FOUND);
              // 書けなかった・AI に届かなかったことは、Planner が今の状況に書く（画面は待たない）
              yield* afterward(input.id, planner.revise(found.value));
              return yield* afterPlan(input.id);
            }
            case "DetachFact":
              return yield* detachOne(input.id, input.sourceItemId);
            case "PlanAction": {
              const reply = yield* planner.act(input.id, input.action);
              return reply.ok ? yield* afterPlan(input.id) : failed(reply.reason);
            }
            case "SetDue":
              return yield* apply(input.id, (task) => setDue(task, user, input.due));
            case "DefineCompletion":
              return yield* apply(input.id, (task) => defineCompletionByHand(task, user));
            case "ViewTask":
              return yield* apply(input.id, (task) => view(task, user));
            case "SetPriority":
              return yield* applyPriority(input.id, (task) => prioritizer.setByUser(task, input.level));
            case "ClearPriority":
              return yield* applyPriority(input.id, (task) => prioritizer.clearByUser(task));
            case "Hurry":
              return yield* applyPriority(input.id, (task) => prioritizer.hurry(task, input.level));
          }
        }).pipe(Effect.catchTag("StoreCorrupted", () => Effect.succeed(failed("保存した Task を読めませんでした"))));

      const board = () =>
        Effect.gen(function* () {
          const tasks = yield* store.listForBoard();
          const byTask = new Map((yield* priorities.all()).map((p) => [p.taskId, p]));
          const facts = new Map((yield* items.findMany([...new Set(tasks.flatMap((task) => task.sourceItemIds))])).map((item) => [item.id, item]));
          const factsOf = (task: Task) => task.sourceItemIds.flatMap((id) => (facts.has(id) ? [facts.get(id)!] : []));
          const numbers = yield* store.numbersOf(tasks.map((task) => task.id));
          const working = new Set((yield* agentRuns.all().pipe(Effect.provideService(DocumentStore, docs))).filter(isActiveRun).map((run) => run.taskId));
          const processing = Option.isSome(busy) ? yield* busy.value.current : new Map<string, BusyKind>();
          return { ok: true, value: tasks.map((task) => toCard(task, numbers.get(task.id) ?? null, byTask.get(task.id), factsOf(task), working.has(task.id), processing.get(task.id) ?? null)) } as Reply<ReadonlyArray<BoardCard>>;
        }).pipe(
          Effect.catchTag("StoreCorrupted", () => Effect.succeed(failed("保存した Task を読めませんでした"))),
        );

      const task = (id: string) =>
        store.find(id).pipe(
          Effect.flatMap((found) => (Option.isSome(found) ? Effect.map(viewOf(found.value), (value): Reply<TaskView> => ({ ok: true, value })) : Effect.succeed(failed(NOT_FOUND)))),
          Effect.catchTag("StoreCorrupted", () => Effect.succeed(failed("保存した Task を読めませんでした"))),
        );

      const onChanged = (listener: (taskId: string) => void) => Effect.sync(() => void listeners.push(listener));

      // 1 件読めなくても、それより後の Task は決め直す（ループ全体で受けると、壊れた 1 件で毎回そこから先が止まるため）
      const refreshOne = (id: string) =>
        Effect.gen(function* () {
          let changed = false;
          // 一覧を読んだあとに別の口で完了にした Task を、読んだときの写しで「やること」に戻さないよう、1 件ずつ読み直して決め直す
          yield* store.update(id, (task) =>
            task.status !== "やること"
              ? Effect.succeed(task)
              : Effect.map(prioritizer.refresh(task), (prioritized) => {
                  changed = prioritized !== task;
                  return prioritized;
                }),
          );
          if (changed) yield* notify(id);
        }).pipe(Effect.catchTag("StoreCorrupted", (error) => Effect.logWarning("優先度を決め直せない Task がある").pipe(Effect.annotateLogs({ taskId: error.taskId }))));

      const refreshAll = () =>
        Effect.gen(function* () {
          for (const listed of (yield* store.listForBoard()).filter((t) => t.status === "やること")) {
            yield* refreshOne(listed.id);
          }
        }).pipe(Effect.catchTag("StoreCorrupted", (error) => Effect.logWarning("優先度を決め直せない Task がある").pipe(Effect.annotateLogs({ taskId: error.taskId }))));

      return TaskService.of({ command, board, task, onChanged, refreshAll, notify });
    }),
  );
}
