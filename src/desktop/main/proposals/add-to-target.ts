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
 * 手間は Decisions に聞き、決まらなければ重いほうに倒す（すぐ済むと扱うと、優先度を低く見積もる）
 */
export const addWorkToTarget = (
  deps: { readonly store: TaskStore["Service"]; readonly items: SourceItemStore["Service"]; readonly prioritizer: Prioritizer["Service"]; readonly ids: TaskIds["Service"] },
  input: { readonly proposal: TaskProposal; readonly targetTaskId: string; readonly work: { readonly title: string }; readonly actor: Actor; readonly decisions: Decisions["Service"] | null },
) =>
  Effect.gen(function* () {
    const { store, items, prioritizer, ids } = deps;
    const { proposal, work, actor } = input;
    const target = yield* store.find(input.targetTaskId);
    if (Option.isNone(target)) return false;
    const effort =
      input.decisions === null
        ? "hard"
        : interpretEffort(
            (yield* input.decisions.ask(itemEffortQuestion, { task: taskMaterialOf(target.value, yield* items.findMany(target.value.sourceItemIds)), item: { title: work.title, how: "人がやる" } })).answers.effort,
          );
    const itemId = yield* ids.next;
    let added = false;
    yield* store
      .update(input.targetTaskId, (latest) =>
        Effect.gen(function* () {
          let next = latest;
          for (const id of proposal.sourceItemIds) next = yield* attachFact(next, actor, id);
          // 待つあいだに計画がなくなった寄せ先には足せない（受け入れずに提案のまま置く）
          if (next.plan === null) return latest;
          const sourceItemId = proposal.sourceItemIds[0] ?? null;
          const plan = appendItem(next.plan, { id: itemId, status: "まだ", definition: { title: work.title, effort: effort === "判断できなかった" ? "hard" : effort, due: null, completes: false, how: { type: "human" } }, addedFrom: sourceItemId, chosen: null });
          const progressed = yield* prioritizer.refresh(yield* noteProgress(next, actor, plan, sourceItemId ?? itemId));
          added = true;
          return progressed;
        }),
      )
      .pipe(Effect.option);
    return added;
  });
