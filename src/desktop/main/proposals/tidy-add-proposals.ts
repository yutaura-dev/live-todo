import { Effect, Option } from "effect";
import { addFact, addItem, dropPlannedItem, itemsOf, type TaskProposal, withdraw } from "../../../domain/proposal/task-proposal.js";
import type { Decisions } from "../../../llm/decision/decisions.js";
import { routingBand, workAlreadyPlannedQuestion } from "../../../llm/decision/questions/index.js";
import type { SourceItemStore } from "../../../store/source-item-store.js";
import type { TaskStore } from "../../../store/task-store.js";
import { proposals } from "../ingest/router.js";
import { taskMaterialOf } from "../materials.js";

const agent = { kind: "agent" } as const;
const isOpenAdd = (p: TaskProposal) => p.kind === "既存の Task に足す" && p.status === "提案中" && p.targetTaskId !== null;

/**
 * 同じ寄せ先に提案中の足す提案が複数あれば、いちばん古い提案に項目と事実をまとめ、ほかを取り下げる（ADR-0028。1 つにまとめる前に保存した提案のため）。
 * 同じ題の項目は二度足さない。見送った提案は見ない（見送った判断を残す）
 */
export const mergeAddProposals = Effect.gen(function* () {
  const byTarget = new Map<string, TaskProposal[]>();
  for (const proposal of (yield* proposals.all()).filter(isOpenAdd).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    byTarget.set(proposal.targetTaskId!, [...(byTarget.get(proposal.targetTaskId!) ?? []), proposal]);
  }
  for (const [first, ...rest] of byTarget.values()) {
    if (first === undefined || rest.length === 0) continue;
    let kept = first;
    for (const other of rest) {
      for (const item of itemsOf(other)) {
        if (itemsOf(kept).some((held) => held.title === item.title)) continue;
        kept = yield* Effect.orDie(addItem(kept, agent, item, kept.judgment));
      }
      for (const id of other.sourceItemIds) kept = yield* Effect.orDie(addFact(kept, agent, id, kept.judgment));
      kept = { ...kept, removedWorks: [...(kept.removedWorks ?? []), ...(other.removedWorks ?? [])] };
      yield* proposals.save(yield* Effect.orDie(withdraw(other, agent)));
    }
    yield* proposals.save(kept);
  }
});

/**
 * 提案中の足す提案の項目のうち、寄せ先の計画にすでにある（または寄せ先の題そのものと同じ）と Decisions が確信したものを除く（task-proposal.spec の dropPlannedItem）。項目がなくなったら取り下げる。
 * 迷った・答えなかった・AI に届かなかった項目は残す（計画にない作業を黙って消さないため）
 */
export const dropPlannedItems = (deps: {
  readonly store: TaskStore["Service"];
  readonly items: SourceItemStore["Service"];
  readonly decisions: Decisions["Service"];
  /** 提案への書き込みを、振り分けと重ねない（ProposalWrites） */
  readonly exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
}) =>
  Effect.gen(function* () {
    for (const proposal of (yield* proposals.all()).filter(isOpenAdd)) {
      const target = yield* deps.store.find(proposal.targetTaskId!);
      if (Option.isNone(target) || target.value.status === "終わった") continue;
      const material = taskMaterialOf(target.value, yield* deps.items.findMany(target.value.sourceItemIds));
      // 寄せ先の題と計画が前に確かめたときと同じ項目は、聞き直さない（答えは変わらないのに、起動するたびに費用がかかるため）
      const fingerprint = JSON.stringify([material.title, material.plan.map((line) => [line.title, line.status])]);
      const planned: string[] = [];
      const checked: string[] = [];
      for (const item of itemsOf(proposal)) {
        if (item.plannedCheck === fingerprint) continue;
        const asked = yield* deps.decisions
          .ask(workAlreadyPlannedQuestion, { work: { title: item.title, detail: item.detail, due: null }, task: material })
          .pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(null)));
        // 届かなかった・答えなかった項目は覚えない（次に起動したときに聞き直す）
        if (asked === null) continue;
        const band = routingBand(workAlreadyPlannedQuestion, asked.answers.planned);
        if (band === "高い") planned.push(item.id);
        else if (band !== "判断できなかった") checked.push(item.id);
      }
      if (planned.length === 0 && checked.length === 0) continue;
      yield* deps.exclusive(
        Effect.gen(function* () {
          // AI を待つあいだに受け入れ・見送られていたら、ユーザーの決めたことを覆さない
          const latest = yield* proposals.find(proposal.id);
          if (Option.isNone(latest) || latest.value.status !== "提案中") return;
          // 確かめたことは提案の段階を変えないので、項目の印として直に書く
          let next: TaskProposal = { ...latest.value, items: itemsOf(latest.value).map((item) => (checked.includes(item.id) ? { ...item, plannedCheck: fingerprint } : item)) };
          for (const id of planned) next = yield* Effect.orDie(dropPlannedItem(next, agent, id));
          yield* proposals.save(next);
        }),
      );
    }
  });
