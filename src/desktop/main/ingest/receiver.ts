import { Context, Effect, Layer, Option, Schema } from "effect";
import { factChanged } from "../../../domain/routing/routing.js";
import type { SourceItem } from "../../../domain/source-item/source-item.js";
import { receive, type Task } from "../../../domain/task/task.js";
import { arrivalImpactQuestion, interpretArrivalImpact } from "../../../llm/decision/questions/index.js";
import { rewriteTaskWriting } from "../../../llm/generation/writings/index.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { factMaterialOf, taskMaterialOf } from "../materials.js";
import { Planner } from "../plan/planner.js";
import { Prioritizer } from "../prioritizer.js";
import type { PlanDraft } from "../../../llm/generation/writings/index.js";
import { routings } from "./router.js";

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
          const fact = factMaterialOf(item);
          const material = taskMaterialOf(task, yield* items.findMany(task.sourceItemIds));
          const asked = yield* decisions.value.ask(arrivalImpactQuestion, { task: material, arrival: "事実が変わった", fact, changedLines: lines });
          const impact = interpretArrivalImpact(asked.answers);
          const only = (next: Task) => ({ task: next, plan: null as PlanDraft | null });
          if (impact === "関係ない") return only(task);
          if (impact === "迷った") return only(yield* Effect.orDie(receive(task, agent, "事実", { brief: UNSURE }, cause)));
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
          const owners = yield* tasks.listHolding(item.id);
          // 完了待ちは終わっていない（routing.spec の「すべて終わった」に入れると、振り分け直して同じ件の Task をもう 1 つ作る）
          const open = owners.filter((task) => task.status !== "終わった");
          // 持ち主の Task がない「振り分けた」事実は、提案だけが持っている。すべて終わったとして振り分け直すと、変わるたびに同じ事実から提案を重ねて作る
          if (owners.length === 0 && routing.value.status === "振り分けた") return { changedTaskIds: [], reroute: false, missed: false };
          const next = yield* Effect.orDie(factChanged(routing.value, sync, open.length > 0 ? "開いている Task がある" : "持ち主の Task がすべて終わった"));
          if (next.status !== routing.value.status) {
            yield* routings.save({ ...next, id: item.id });
            return { changedTaskIds: [], reroute: next.status === "未振り分け", missed: false };
          }
          if (routing.value.status !== "振り分けた") return { changedTaskIds: [], reroute: false, missed: false };
          const cause = `activity:${item.id}:${item.history.length - 1}`;
          const changed: string[] = [];
          let missed = false;
          for (const task of open) {
            if (task.history.some((activity) => activity.cause === cause)) continue;
            // AI に届かなかったら、今回は受け取らずに残しておく（事実が変わらないと次の同期で届かないので、receivePending で受け取り直す）
            const after = yield* translate(task, item, cause).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(null)));
            if (after === null) missed = true;
            if (after === null || after.task === task) continue;
            yield* tasks.save(yield* prioritizer.refresh(after.task));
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
