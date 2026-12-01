import { Effect, Option } from "effect";
import { withdraw } from "../../../domain/proposal/task-proposal.js";
import type { TaskStore } from "../../../store/task-store.js";
import { proposals } from "../ingest/router.js";

const agent = { kind: "agent" } as const;

/**
 * 終わった（やり終えた・やらないことにした・まとめた）Task を寄せ先にした提案（提案中・見送った）を取り下げる（task.spec の complete・dismiss・mergeInto → task-proposal の withdraw）。
 * taskId を渡さなければすべての提案を見る（起動したときの片付け）。終わったかは読み直して確かめるので、完了待ちに入っただけなら取り下げない
 */
export const withdrawProposalsOfEnded = (store: TaskStore["Service"], taskId?: string) =>
  Effect.gen(function* () {
    const held = (yield* proposals.all()).filter(
      (p) => p.targetTaskId !== null && (taskId === undefined || p.targetTaskId === taskId) && (p.status === "提案中" || p.status === "見送った"),
    );
    for (const proposal of held) {
      const target = yield* store.find(proposal.targetTaskId!);
      if (Option.isNone(target) || target.value.status !== "終わった") continue;
      const withdrawn = yield* withdraw(proposal, agent).pipe(Effect.option);
      if (Option.isSome(withdrawn)) yield* proposals.save(withdrawn.value);
    }
  });
