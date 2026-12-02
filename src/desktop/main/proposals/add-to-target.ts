import { Effect, Option } from "effect";
import { appendItem } from "../../../domain/plan/plan.js";
import type { TaskProposal } from "../../../domain/proposal/task-proposal.js";
import { attachFact, type Actor, noteProgress } from "../../../domain/task/task.js";
import type { Decisions } from "../../../llm/decision/decisions.js";
import { interpretEffort, itemEffortQuestion } from "../../../llm/decision/questions/index.js";
import type { SourceItemStore } from "../../../store/source-item-store.js";
import type { TaskStore } from "../../../store/task-store.js";
import { taskMaterialOf } from "../materials.js";
import type { Prioritizer } from "../prioritizer.js";
import type { TaskIds } from "../task-service.js";

/**
 * 足す提案の作業を、寄せ先の計画に事実から足した項目として足す（task-proposal.spec の accept・autoAccept → task receive）。足せたかを返す。
 * 手間は Decisions に聞き、決まらなければ重いほうに倒す（すぐ済むと扱うと、優先度を低く見積もる）。
 * 見直し案の項目をいくつ足すときも、手間を先にすべて聞いてから、計画への書き込みは 1 回にする（途中で足せなくなったときに、一部だけ足した計画と提案中のままの提案が残り、もう一度受け入れると二重に入るため）
 */
export const addWorksToTarget = (
  deps: { readonly store: TaskStore["Service"]; readonly items: SourceItemStore["Service"]; readonly prioritizer: Prioritizer["Service"]; readonly ids: TaskIds["Service"] },
  input: {
    readonly targetTaskId: string;
    /** 足す作業と、それを求めている事実（1 つ目を、どの事実から足した項目かにする）。Task に持たせるのは、この事実だけ（まだ提案中の項目の事実は持たせない） */
    readonly works: ReadonlyArray<{ readonly title: string; readonly sources: ReadonlyArray<string> }>;
    readonly actor: Actor;
    readonly decisions: Decisions["Service"] | null;
  },
) =>
  Effect.gen(function* () {
    const { store, items, prioritizer, ids } = deps;
    const { works, actor } = input;
    const target = yield* store.find(input.targetTaskId);
    if (Option.isNone(target)) return false;
    const material = input.decisions === null ? null : taskMaterialOf(target.value, yield* items.findMany(target.value.sourceItemIds));
    const prepared: Array<{ title: string; sources: ReadonlyArray<string>; effort: "easy" | "normal" | "hard" | "tedious"; id: string }> = [];
    for (const work of works) {
      const effort = input.decisions === null || material === null ? "hard" : interpretEffort((yield* input.decisions.ask(itemEffortQuestion, { task: material, item: { title: work.title, how: "人がやる" } })).answers.effort);
      prepared.push({ title: work.title, sources: work.sources, effort: effort === "判断できなかった" ? "hard" : effort, id: yield* ids.next });
    }
    let added = false;
    yield* store
      .update(input.targetTaskId, (latest) =>
        Effect.gen(function* () {
          let next = latest;
          for (const id of new Set(prepared.flatMap((work) => work.sources))) next = yield* attachFact(next, actor, id);
          // 待つあいだに計画がなくなった寄せ先には足せない（受け入れずに提案のまま置く）
          if (next.plan === null) return latest;
          for (const work of prepared) {
            const sourceItemId = work.sources[0] ?? null;
            const plan = appendItem(next.plan!, { id: work.id, status: "まだ", definition: { title: work.title, effort: work.effort, due: null, completes: false, how: { type: "human" } }, addedFrom: sourceItemId, chosen: null });
            next = yield* noteProgress(next, actor, plan, sourceItemId ?? work.id);
          }
          added = true;
          return yield* prioritizer.refresh(next);
        }),
      )
      .pipe(Effect.option);
    return added;
  });

/** 作業を 1 つ足す（提案の事実をすべて Task に持たせる。新しい Task の提案と、項目を持たない足す提案のため） */
export const addWorkToTarget = (
  deps: Parameters<typeof addWorksToTarget>[0],
  input: { readonly proposal: TaskProposal; readonly targetTaskId: string; readonly work: { readonly title: string }; readonly actor: Actor; readonly decisions: Decisions["Service"] | null; readonly sources?: ReadonlyArray<string> },
) => addWorksToTarget(deps, { targetTaskId: input.targetTaskId, works: [{ title: input.work.title, sources: input.sources ?? input.proposal.sourceItemIds }], actor: input.actor, decisions: input.decisions });
