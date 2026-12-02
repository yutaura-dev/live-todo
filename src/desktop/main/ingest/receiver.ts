import { hasCompletionCriteria } from "../../../domain/plan/plan.js";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { factChanged } from "../../../domain/routing/routing.js";
import { autoAccept, itemsOf, repropose, sourcesOf, type TaskProposal, withdrawFor } from "../../../domain/proposal/task-proposal.js";
import type { SourceItem } from "../../../domain/source-item/source-item.js";
import { create, dismiss, receive, type Task } from "../../../domain/task/task.js";
import {
  arrivalImpactQuestion,
  factRequestsWorkQuestion,
  interpretArrivalImpact,
  routingBand,
  workNeedsNewActionQuestion,
  workOutlivesTaskQuestion,
} from "../../../llm/decision/questions/index.js";
import type { AiUnreachableError } from "../../../llm/shared/errors.js";
import { rewriteTaskWriting } from "../../../llm/generation/writings/index.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { factContentOf, factMaterialOf, taskMaterialOf } from "../materials.js";
import { withYou, You } from "../you.js";
import { inFlightOf, TaskIds, withdrawEffects } from "../task-service.js";
import { withdrawProposalsOfEnded } from "../proposals/withdraw-for-ended.js";
import { Planner } from "../plan/planner.js";
import { busyDuring, TaskBusy } from "../task-busy.js";
import { Prioritizer } from "../prioritizer.js";
import { addWorkToTarget } from "../proposals/add-to-target.js";
import type { PlanDraft } from "../../../llm/generation/writings/index.js";
import { proposals, routings } from "./router.js";

const agent = { kind: "agent" } as const;
const sync = { kind: "sync" } as const;
const UNSURE = "判定できなかった事実の変化がある。確かめる";
// どの列へ変えるかを決める口が spec にまだない（task.spec の questions）。決まるまでは列を変えず、ユーザーに確かめてもらう
const STATE_UNSURE = "事実の変化で、この Task をやる必要が変わったかもしれない。確かめる";

export type ReceiveResult = { changedTaskIds: ReadonlyArray<string>; reroute: boolean };

/**
 * 持ち主の Task が受け取れなかった（AI に届かなかった・AI 設定がない）事実。次の同期で受け取り直す。
 * DocumentStore には消す口がないので、受け取れたら pending を false にして残す。
 */
export const pendingReceipts = documentsOf("pending-receipt", Schema.Struct({ id: Schema.String, pending: Schema.Boolean }));

/**
 * 事実が変わったのを、持ち主の Task が受け取る（task.spec の receive と判断表「届いたものを、どの使い道で Task の言葉にするか」）。
 * まず Decisions で効くかを見て、効くときだけ Generation が書き直す。迷ったら黙って変えず「確かめる」を書く（fail closed）。
 * 持ち主の Task がすべて終わっていたら・対象外にした事実なら、振り分けをやり直す（routing.spec の factChanged）。
 */
export class Receiver extends Context.Service<
  Receiver,
  {
    receive(item: SourceItem): Effect.Effect<ReceiveResult, StoreCorrupted>;
    /** 前に受け取れなかった事実を、今の姿で受け取り直す */
    receivePending(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
  }
>()("live-todo/desktop/Receiver") {
  static readonly layer = Layer.effect(
    Receiver,
    Effect.gen(function* () {
      const tasks = yield* TaskStore;
      const ai = yield* AiServices;
      const prioritizer = yield* Prioritizer;
      const docs = yield* DocumentStore;
      const items = yield* SourceItemStore;
      const planner = yield* Planner;
      const ids = yield* TaskIds;
      const during = busyDuring(yield* Effect.serviceOption(TaskBusy));

      /** 提案を自動で受け入れたあとに、Task を作る・寄せ先の計画に足す（task-proposal.spec の autoAccept のつながり） */
      const applyAccepted = (proposal: TaskProposal, work: { title: string; detail: string }, sources?: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          if (proposal.kind === "新しい Task" || proposal.targetTaskId === null) {
            const created = yield* Effect.orDie(create({ id: yield* ids.next, title: proposal.title, brief: proposal.brief, actor: agent, origin: "事実から自動で作った", sourceItemIds: proposal.sourceItemIds }));
            yield* tasks.save(created);
            yield* tasks.save(yield* prioritizer.refresh(created));
            yield* planner.revise(Option.getOrElse(yield* tasks.find(created.id), () => created));
            return true;
          }
          const rated = yield* decisionsOrNull;
          // 自動で受け入れるのは AI が判定したときだけなので、手間を聞けないなら足さずに提案のまま置く
          if (rated === null) return false;
          return yield* addWorkToTarget({ store: tasks, items, prioritizer, ids }, { proposal, targetTaskId: proposal.targetTaskId, work, actor: agent, decisions: rated, ...(sources === undefined ? {} : { sources }) });
        });

      const decisionsOrNull = Effect.map(ai.decisions, Option.getOrNull);

      /**
       * 提案に事実の変化を伝える（routing.spec の factChanged → repropose・task-proposal.spec の autoAccept・withdraw）。
       * もう行動を求めないなら取り下げ、提案を生んだ判定をし直して自動の閾値を超えたら、提案中なら受け入れ、見送ったならもう一度提案する。
       * 決められなかったら、提案はそのまま置く（黙って受け入れも取り下げもしない。fail closed）。
       */
      const reviewProposals = (item: SourceItem): Effect.Effect<boolean, AiUnreachableError | StoreCorrupted, DocumentStore> =>
        Effect.gen(function* () {
          const held = (yield* proposals.all()).filter((p) => p.sourceItemIds.includes(item.id) && (p.status === "提案中" || p.status === "見送った") && p.kind !== "切り出す");
          if (held.length === 0) return true;
          const save = (next: Effect.Effect<TaskProposal, unknown>) => Effect.flatMap(Effect.option(next), (saved) => (Option.isSome(saved) ? proposals.save(saved.value) : Effect.void));
          if (item.presence !== "あり") {
            for (const proposal of held) yield* save(withdrawFor(proposal, agent, item.id));
            return true;
          }
          const decisions = yield* decisionsOrNull;
          if (decisions === null) return false;
          const content = withYou(factContentOf(item), yield* (yield* You).linesFor(item.uri));
          const asks = yield* decisions.ask(factRequestsWorkQuestion, { fact: content });
          const requests = routingBand(factRequestsWorkQuestion, asks.answers.requestsWork);
          if (requests === "低い") {
            for (const proposal of held) yield* save(withdrawFor(proposal, agent, item.id));
            return true;
          }
          if (requests !== "高い") return true;
          for (const held1 of held) {
            // 足す提案の見直し案は、変わった事実から出た項目ごとに判定し直す（ほかの事実の項目は巻き込まない。ADR-0028）
            const targets = held1.kind === "既存の Task に足す" ? itemsOf(held1).filter((entry) => sourcesOf(entry).includes(item.id)) : [null];
            for (const entry of targets) {
              const proposal = held1.kind === "既存の Task に足す" ? Option.getOrElse(yield* proposals.find(held1.id), () => held1) : held1;
              const work = entry !== null ? { title: entry.title, detail: entry.detail } : (proposal.work ?? { title: proposal.title, detail: proposal.brief });
              let confident = false;
              if (proposal.kind === "新しい Task") {
                const needs = yield* decisions.ask(workNeedsNewActionQuestion, { work: { ...work, due: null }, fact: content });
                confident = routingBand(workNeedsNewActionQuestion, needs.answers.needsAction) === "高い";
              } else if (proposal.targetTaskId !== null) {
                const target = yield* tasks.find(proposal.targetTaskId);
                // 完了条件が未定の寄せ先には、判定 2 に答えられないので自動では足さない（routing.spec の判定 2）
                if (Option.isSome(target) && target.value.status === "やること" && target.value.plan !== null && (target.value.completion !== "未定" || hasCompletionCriteria(target.value.plan))) {
                  const material = taskMaterialOf(target.value, yield* items.findMany(target.value.sourceItemIds));
                  const outlives = yield* decisions.ask(workOutlivesTaskQuestion, { work: { ...work, due: null }, task: material });
                  confident = routingBand(workOutlivesTaskQuestion, outlives.answers.outlives) === "低い";
                }
              }
              if (!confident) continue;
              if (proposal.status === "見送った") {
                yield* save(repropose(proposal, agent));
                continue;
              }
              const accepted = yield* autoAccept(proposal, agent, "閾値を超えた", entry?.id).pipe(Effect.option);
              if (Option.isNone(accepted)) continue;
              if (yield* applyAccepted(proposal, work, entry === null ? undefined : sourcesOf(entry))) yield* proposals.save(accepted.value);
            }
          }
          return true;
        });

      const translate = (task: Task, item: SourceItem, cause: string) =>
        Effect.gen(function* () {
          const decisions = yield* ai.decisions;
          const generation = yield* ai.generation;
          if (Option.isNone(decisions) || Option.isNone(generation)) return null;
          const last = item.history.at(-1);
          const changedLines = (last?.changes ?? []).map((change) => ({
            before: change.before === null ? null : `${change.key ?? change.field}: ${change.before}`,
            after: change.after === null ? null : `${change.key ?? change.field}: ${change.after}`,
          }));
          const presenceLine =
            last?.kind === "removed" ? [{ before: "Source に: ある", after: "Source に: 見えなくなった" }] : last?.kind === "restored" ? [{ before: "Source に: 見えなくなった", after: "Source に: ある" }] : [];
          const lines = [...changedLines, ...presenceLine];
          const fact = withYou(factMaterialOf(item), yield* (yield* You).linesFor(item.uri));
          const held = yield* items.findMany(task.sourceItemIds);
          const material = taskMaterialOf(task, held);
          // 効くかの判定には、Task が持つ事実の開く先も渡す（届いた事実が、Task が扱う PR そのものか、同じ作者の別の PR かを見分けるため。見分けられずに別の PR のマージで Task を終えていた）
          const asked = yield* decisions.value.ask(arrivalImpactQuestion, { task: taskMaterialOf(task, held, { withUrls: true }), arrival: "事実が変わった", fact, changedLines: lines });
          const impact = interpretArrivalImpact(asked.answers);
          const only = (next: Task) => ({ task: next, plan: null as PlanDraft | null });
          if (impact === "関係ない") return only(task);
          if (impact === "迷った") return only(yield* Effect.orDie(receive(task, agent, "事実", { brief: UNSURE }, cause)));
          if (impact === "やることがなくなった") {
            // 書き込みを頼んで結果を待っているなどで終えられなければ、今までどおり確かめてもらう（task.spec の receive）
            const closed = yield* dismiss(task, agent, "もう要らなくなった", inFlightOf(task), cause).pipe(Effect.flatMap(withdrawEffects), Effect.option);
            if (Option.isSome(closed)) return only(closed.value);
            return only(yield* Effect.orDie(receive(task, agent, "事実", { brief: STATE_UNSURE }, cause)));
          }
          if (impact === "列・終わり方が変わる") return only(yield* Effect.orDie(receive(task, agent, "事実", { brief: STATE_UNSURE }, cause)));
          const written = yield* generation.value.write(rewriteTaskWriting, { task: material, arrival: { kind: "事実が変わった", fact, changedLines: lines, agentOutcome: null } });
          if (written.answer._tag === "Unanswered") return only(yield* Effect.orDie(receive(task, agent, "事実", { brief: UNSURE }, cause)));
          const received = yield* Effect.orDie(receive(task, agent, "事実", { title: written.answer.value.title, brief: written.answer.value.brief }, cause));
          return { task: received, plan: written.answer.value.plan };
        });

      const deliverTo = (item: SourceItem) =>
        Effect.gen(function* () {
          const routing = yield* routings.find(item.id);
          if (Option.isNone(routing)) return { changedTaskIds: [], reroute: false, missed: false };
          // ボードに出ない Task も数える。やらないことにした Task だけが持つ事実を、提案だけが持つ事実と取り違えて捨てないため
          // 提案を受け入れる前に数える（受け入れてできた・足した Task は、この変化からできたので、同じ変化を受け取り直させない）
          const owners = yield* tasks.listHolding(item.id);
          let missed = false;
          if (routing.value.status === "振り分けた") {
            // AI に届かなかったら、あとで受け取り直す（提案の判定は、何度し直しても同じところに落ち着く）
            const reviewed = yield* reviewProposals(item).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(false)));
            if (!reviewed) missed = true;
          }
          // 完了待ちは終わっていない（routing.spec の「すべて終わった」に入れると、振り分け直して同じ件の Task をもう 1 つ作る）
          const open = owners.filter((task) => task.status !== "終わった");
          // 持ち主の Task がない「振り分けた」事実は、提案だけが持っている。すべて終わったとして振り分け直すと、変わるたびに同じ事実から提案を重ねて作る
          if (owners.length === 0 && routing.value.status === "振り分けた") return { changedTaskIds: [], reroute: false, missed };
          const next = yield* Effect.orDie(factChanged(routing.value, sync, open.length > 0 ? "開いている Task がある" : "持ち主の Task がすべて終わった"));
          if (next.status !== routing.value.status) {
            yield* routings.save({ ...next, id: item.id });
            return { changedTaskIds: [], reroute: next.status === "未振り分け", missed: false };
          }
          if (routing.value.status !== "振り分けた") return { changedTaskIds: [], reroute: false, missed: false };
          const cause = `activity:${item.id}:${item.history.length - 1}`;
          const changed: string[] = [];
          for (const task of open) {
            if (task.history.some((activity) => activity.cause === cause)) continue;
            // AI に届かなかったら、今回は受け取らずに残しておく（事実が変わらないと次の同期で届かないので、receivePending で受け取り直す）
            const after = yield* during([task.id], "振り分け", translate(task, item, cause)).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(null)));
            if (after === null) missed = true;
            if (after === null || after.task === task) continue;
            yield* tasks.save(yield* prioritizer.refresh(after.task));
            if (after.task.status === "終わった") yield* withdrawProposalsOfEnded(tasks, task.id);
            if (after.plan !== null) yield* planner.adopt(task.id, after.plan);
            changed.push(task.id);
          }
          return { changedTaskIds: changed, reroute: false, missed };
        });

      const receiveItem = (item: SourceItem) =>
        Effect.gen(function* () {
          const { missed, ...result } = yield* deliverTo(item);
          const pending = yield* pendingReceipts.find(item.id);
          if (missed || Option.isSome(pending)) yield* pendingReceipts.save({ id: item.id, pending: missed });
          return result as ReceiveResult;
        });

      const receivePending = () =>
        Effect.gen(function* () {
          const changed: string[] = [];
          for (const entry of (yield* pendingReceipts.all()).filter((receipt) => receipt.pending)) {
            const item = yield* items.find(entry.id);
            if (Option.isNone(item)) continue;
            changed.push(...(yield* receiveItem(item.value)).changedTaskIds);
          }
          return changed;
        });

      return Receiver.of({
        receive: (item) => receiveItem(item).pipe(Effect.provideService(DocumentStore, docs)),
        receivePending: () => receivePending().pipe(Effect.provideService(DocumentStore, docs)),
      });
    }),
  );
}
