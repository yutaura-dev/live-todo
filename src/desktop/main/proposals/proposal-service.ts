import { Context, Effect, Layer, Option } from "effect";
import { ImprovementLog } from "../improvement/improvement-log.js";
import { accept, decline, itemsOf, removeItem, sourcesOf, type TaskProposal } from "../../../domain/proposal/task-proposal.js";
import { routeByUser } from "../../../domain/routing/routing.js";
import { attachFact, create } from "../../../domain/task/task.js";
import { DocumentStore } from "../../../store/document-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import type { FactView, ProposalView, Reply } from "../../shared/api.js";
import { proposals, routings } from "../ingest/router.js";
import { factViewOf, planLinesOf } from "../materials.js";
import { Prioritizer } from "../prioritizer.js";
import { TaskIds } from "../task-service.js";
import { Planner } from "../plan/planner.js";
import { AiServices } from "../ai/ai-services.js";
import type { Decisions } from "../../../llm/decision/decisions.js";
import { splitTaskOut } from "../task-service.js";
import { addWorksToTarget } from "./add-to-target.js";
import { withdrawProposalsOfEnded } from "./withdraw-for-ended.js";
import { dropPlannedItems, mergeAddProposals } from "./tidy-add-proposals.js";
import { proposalWritesOrOwn } from "./proposal-writes.js";
import { Later, laterOf } from "../later.js";
import { busyDuring, TaskBusy } from "../task-busy.js";

const user = { kind: "user" } as const;


export type FactRouting = { _tag: "NewTask" } | { _tag: "Ignore" } | { _tag: "AttachTo"; taskId: string };

/** 提案を受け入れる・見送る、AI が決められなかった事実をユーザーが振り分ける */
export class ProposalService extends Context.Service<
  ProposalService,
  {
    list(): Effect.Effect<ReadonlyArray<ProposalView>, StoreCorrupted>;
    undecided(): Effect.Effect<ReadonlyArray<FactView>, StoreCorrupted>;
    accept(id: string): Effect.Effect<Reply<{ taskId: string }>, StoreCorrupted>;
    decline(id: string): Effect.Effect<Reply<null>, StoreCorrupted>;
    routeFact(sourceItemId: string, to: FactRouting): Effect.Effect<Reply<{ taskId: string | null }>, StoreCorrupted>;
    /** 足す提案の見直し案を寄せ先ごとに 1 つにまとめ、計画に入った項目を除く（ADR-0028。アプリを起動したとき。AI を待つので裏で呼ぶ） */
    tidyAddProposals(): Effect.Effect<void, StoreCorrupted>;
    /** 足す提案の見直し案から項目を外す（task-proposal.spec の removeItem） */
    removeItem(proposalId: string, itemId: string): Effect.Effect<Reply<null>, StoreCorrupted>;
  }
>()("live-todo/desktop/ProposalService") {
  static readonly layer = Layer.effect(
    ProposalService,
    Effect.gen(function* () {
      const tasks = yield* TaskStore;
      const items = yield* SourceItemStore;
      const prioritizer = yield* Prioritizer;
      const ids = yield* TaskIds;
      const docs = yield* DocumentStore;
      const improvement = yield* ImprovementLog;
      // Task を終えたときに取り下げる前からある提案を片付ける。読めない Task があっても起動は止めない
      yield* withdrawProposalsOfEnded(tasks).pipe(
        Effect.provideService(DocumentStore, docs),
        Effect.catchTag("StoreCorrupted", (error) => Effect.logWarning("寄せ先の Task を読めず、提案を取り下げられなかった").pipe(Effect.annotateLogs({ taskId: error.taskId }))),
      );
      const decidedOn = (proposal: { id: string; kind: string; targetTaskId: string | null; sourceItemIds: ReadonlyArray<string> }, action: "提案を受け入れた" | "提案を見送った", taskId: string | null) =>
        improvement.append({ type: "correction", action, sourceItemIds: proposal.sourceItemIds, taskId, proposal: { id: proposal.id, kind: proposal.kind, targetTaskId: proposal.targetTaskId } });
      const planner = yield* Planner;
      const ai = yield* AiServices;
      const later = laterOf(yield* Effect.serviceOption(Later), busyDuring(yield* Effect.serviceOption(TaskBusy)));
      /** 受け入れたあとに、AI に頼む処理を後から行う（task-proposal.spec の accept: 画面は AI を待たない） */
      const afterward = (taskId: string, effect: Effect.Effect<unknown, unknown>) =>
        later.run(
          [taskId],
          "計画",
          withDocs(effect).pipe(
            Effect.asVoid,
            Effect.catchCause((cause) => Effect.logWarning("受け入れた提案を後から当てられなかった").pipe(Effect.annotateLogs({ taskId, cause: String(cause) }))),
          ),
        );
      const writes = yield* proposalWritesOrOwn;
      const tidyAddProposals = () =>
        Effect.gen(function* () {
          // まとめるのに AI は要らないので、AI の設定がなくてもまとめる。読んでから書くので、振り分けの書き込みと重ねない
          yield* writes.exclusive(mergeAddProposals);
          const decisions = yield* ai.decisions;
          if (Option.isNone(decisions)) return;
          yield* dropPlannedItems({ store: tasks, items, decisions: decisions.value, exclusive: writes.exclusive });
        });

      const removeOne = (proposalId: string, itemId: string) =>
        Effect.gen(function* () {
          const found = yield* proposals.find(proposalId);
          if (Option.isNone(found)) return { ok: false, reason: "提案が見つかりません" } as const;
          const removed = yield* removeItem(found.value, user, itemId).pipe(Effect.option);
          if (Option.isNone(removed)) return { ok: false, reason: "提案中の足す提案のときだけ" } as const;
          yield* proposals.save(removed.value);
          if (removed.value.status === "見送った") yield* decidedOn(found.value, "提案を見送った", null);
          return { ok: true, value: null } as const;
        });

      const newTask = (input: { title: string; brief: string | null; sourceItemIds: ReadonlyArray<string>; origin: "提案を受け入れた" | "手で足した" }) =>
        Effect.gen(function* () {
          const task = yield* Effect.orDie(create({ id: yield* ids.next, title: input.title, brief: input.brief, actor: user, origin: input.origin, sourceItemIds: input.sourceItemIds }));
          yield* tasks.save(task);
          yield* tasks.save(yield* prioritizer.refresh(task));
          // 受け入れた Task は、計画を後から立てる（立てられなくても Task は残り、完了条件は未定のまま。今の状況にそう書く）
          if (input.origin === "提案を受け入れた") yield* afterward(task.id, Effect.flatMap(tasks.find(task.id), (found) => planner.revise(Option.getOrElse(found, () => task))));
          return task.id;
        });

      const attachTo = (taskId: string, sourceItemIds: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found)) return false;
          let task = found.value;
          for (const id of sourceItemIds) {
            const attached = yield* attachFact(task, user, id).pipe(Effect.option);
            if (Option.isNone(attached)) return false;
            task = attached.value;
          }
          yield* tasks.save(task);
          return true;
        });

      const list = () =>
        Effect.gen(function* () {
          const all = (yield* proposals.all()).filter((p) => p.status === "提案中" || p.status === "見送った");
          return yield* Effect.forEach(all, (p) =>
            Effect.gen(function* () {
              const facts = yield* items.findMany(p.sourceItemIds);
              const target = p.targetTaskId === null ? Option.none() : yield* tasks.find(p.targetTaskId);
              const numbers = Option.isSome(target) ? yield* tasks.numbersOf([target.value.id]) : new Map<string, number>();
              return {
                id: p.id,
                status: p.status,
                kind: p.kind,
                title: p.title,
                brief: p.brief,
                work: p.work == null ? null : { title: p.work.title, detail: p.work.detail },
                targetTaskId: p.targetTaskId,
                targetTitle: Option.isSome(target) ? target.value.title : null,
                targetNumber: Option.isSome(target) ? (numbers.get(target.value.id) ?? null) : null,
                targetPlan: Option.isSome(target) ? planLinesOf(target.value.plan).map((line) => ({ title: line.title, status: line.status, completes: line.completes })) : [],
                items: itemsOf(p).map((item) => ({ id: item.id, title: item.title, detail: item.detail })),
                facts: facts.map(factViewOf),
                createdAt: p.createdAt,
              } as ProposalView;
            }),
          );
        });

      const undecided = () =>
        Effect.gen(function* () {
          const waiting = (yield* routings.all()).filter((r) => r.status === "ユーザー待ち");
          return (yield* items.findMany(waiting.map((r) => r.sourceItemId))).map(factViewOf);
        });

      const acceptOne = (id: string) =>
        Effect.gen(function* () {
          const found = yield* proposals.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "提案が見つかりません" } as const;
          const accepted = yield* accept(found.value, user).pipe(Effect.option);
          if (Option.isNone(accepted)) return { ok: false, reason: "提案中のときだけ" } as const;
          const proposal = found.value;
          let taskId: string;
          if (proposal.kind === "新しい Task" || proposal.targetTaskId === null) {
            taskId = yield* newTask({ title: proposal.title, brief: proposal.brief, sourceItemIds: proposal.sourceItemIds, origin: "提案を受け入れた" });
          } else if (proposal.kind === "切り出す") {
            const itemIds = proposal.itemIds ?? [];
            // 切り出す項目を持たない（持たせる前に保存した）提案は、寄せ先の何を切り出すか当て推量しない
            if (itemIds.length === 0) return { ok: false, reason: "何を切り出すか分からない提案です。Task の画面から切り出してください" } as const;
            const split = yield* splitTaskOut({ store: tasks, prioritizer, ids }, { id: proposal.targetTaskId, itemIds, title: proposal.title });
            if (!split.ok) return split;
            taskId = split.value;
          } else {
            const target = yield* tasks.find(proposal.targetTaskId);
            if (Option.isNone(target) || target.value.status === "終わった") return { ok: false, reason: "寄せ先の Task が、もう開いていません" } as const;
            taskId = proposal.targetTaskId;
            yield* proposals.save(accepted.value);
            yield* decidedOn(proposal, "提案を受け入れた", taskId);
            // 寄せ先の計画に足すのは後から行う（足す作業の手間を Decisions に聞くので、画面を待たせない）
            yield* afterward(taskId, addToTargetLater(proposal, taskId));
            return { ok: true, value: { taskId } } as const;
          }
          yield* proposals.save(accepted.value);
          yield* decidedOn(proposal, "提案を受け入れた", taskId);
          return { ok: true, value: { taskId } } as const;
        });

      /**
       * 受け入れた足す提案を、寄せ先に足す。計画のない寄せ先には足す場所がないので、事実を持たせて計画を立て直す（新しい Task として受け入れたときと同じ）。
       * 受け入れたあと足すまでの間に寄せ先が終わっていたら、足すはずだった作業で新しい Task を作る（受け入れた作業を、黙って消さないため。task-proposal.spec の accept）
       */
      const addToTargetLater = (proposal: TaskProposal, targetTaskId: string) =>
        Effect.gen(function* () {
          const target = yield* tasks.find(targetTaskId);
          // 見直し案の項目を、それぞれの事実から足した項目として、まとめて 1 回で足す（ADR-0028。外した項目は残っていない）
          const works = itemsOf(proposal).map((item) => ({ title: item.title, sources: sourcesOf(item) }));
          let added = false;
          if (Option.isSome(target) && target.value.plan === null) {
            added = yield* attachTo(targetTaskId, proposal.sourceItemIds);
            if (added) yield* planner.revise(Option.getOrElse(yield* tasks.find(targetTaskId), () => target.value));
          } else if (Option.isSome(target)) {
            const attempt = (decisions: Decisions["Service"] | null) => addWorksToTarget({ store: tasks, items, prioritizer, ids }, { targetTaskId, works, actor: user, decisions });
            // ユーザーが決めた受け入れは、AI に届かなくても止めない（手間は重いほうに倒す。Decisions を渡さなければ聞かない）
            added = yield* attempt(Option.getOrNull(yield* ai.decisions)).pipe(Effect.catchTag("AiUnreachableError", () => attempt(null).pipe(Effect.catchTag("AiUnreachableError", Effect.die))));
          }
          // 足せなかったら、項目ごとに新しい Task を作る（計画への書き込みは 1 回なので、一部だけ足した計画は残らない）
          if (!added) for (const work of works) yield* newTask({ title: work.title, brief: proposal.brief, sourceItemIds: work.sources, origin: "提案を受け入れた" });
        });

      const declineOne = (id: string) =>
        Effect.gen(function* () {
          const found = yield* proposals.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "提案が見つかりません" } as const;
          const declined = yield* decline(found.value, user).pipe(Effect.option);
          if (Option.isNone(declined)) return { ok: false, reason: "提案中のときだけ" } as const;
          yield* proposals.save(declined.value);
          yield* decidedOn(found.value, "提案を見送った", null);
          return { ok: true, value: null } as const;
        });

      const routeFact = (sourceItemId: string, to: FactRouting) =>
        Effect.gen(function* () {
          const routing = yield* routings.find(sourceItemId);
          const item = yield* items.find(sourceItemId);
          if (Option.isNone(routing) || Option.isNone(item)) return { ok: false, reason: "事実が見つかりません" } as const;
          const outcome = to._tag === "Ignore" ? "対象外" : to._tag === "NewTask" ? "新しい Task を作る" : "既存の Task の事実にする";
          const next = yield* routeByUser(routing.value, user, outcome).pipe(Effect.option);
          if (Option.isNone(next)) return { ok: false, reason: "自動の振り分けのあとだけ" } as const;
          let taskId: string | null = null;
          if (to._tag === "NewTask") taskId = yield* newTask({ title: item.value.latest.title, brief: null, sourceItemIds: [sourceItemId], origin: "手で足した" });
          if (to._tag === "AttachTo") {
            if (!(yield* attachTo(to.taskId, [sourceItemId]))) return { ok: false, reason: "その Task は、もう開いていません" } as const;
            taskId = to.taskId;
          }
          yield* routings.save({ ...next.value, id: sourceItemId });
          yield* improvement.append({ type: "correction", action: "事実を振り分けた", sourceItemIds: [sourceItemId], taskId, routedTo: outcome });
          return { ok: true, value: { taskId } } as const;
        });

      const withDocs = <A, E>(effect: Effect.Effect<A, E, DocumentStore>) => Effect.provideService(effect, DocumentStore, docs);
      return ProposalService.of({
        list: () => withDocs(list()),
        undecided: () => withDocs(undecided()),
        tidyAddProposals: () => withDocs(tidyAddProposals()),
        removeItem: (proposalId, itemId) => withDocs(removeOne(proposalId, itemId)),
        accept: (id) => withDocs(acceptOne(id)),
        decline: (id) => withDocs(declineOne(id)),
        routeFact: (id, to) => withDocs(routeFact(id, to)),
      });
    }),
  );
}
