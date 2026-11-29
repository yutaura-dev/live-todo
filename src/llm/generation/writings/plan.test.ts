import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { answered, unanswered } from "../../shared/answer.js";
import { generationTest } from "../test-double.js";
import { draftPlanInSteps, type PlanStep } from "./plan.js";

const input = {
  task: {
    id: "task-1",
    title: "README を直す",
    brief: "誤字の指摘が来ている",
    status: "open",
    completion: { type: "manual" },
    due: null,
    blocksOthers: false,
    plan: [],
    facts: [],
  },
  facts: [],
  catalog: { operations: [], conditions: [] },
  direction: null,
} as never;

const steps: PlanStep[] = [
  { title: "誤字を直す", due: null, completes: true, by: "人", catalogName: null, waitsFor: [] },
];
const plan = { type: "serial" as const, items: [{ type: "item" as const, title: "誤字を直す", due: null, completes: true, how: { type: "human" as const, place: null } }] };

describe("計画を段階に分けて書く", () => {
  it.effect("手順の一覧を先に書かせ、その一覧を添えて計画の木を書かせる", () => {
    const gen = generationTest({
      "plan.steps": () => answered({ steps }),
      "plan.draft-from-steps": () => answered({ plan }),
    });
    return Effect.gen(function* () {
      const result = yield* draftPlanInSteps(input);

      assert.deepStrictEqual(gen.calls.map((c) => c.purpose), ["plan.steps", "plan.draft-from-steps"]);
      assert.deepStrictEqual((gen.calls[1]?.input as { steps: unknown }).steps, steps);
      assert.deepStrictEqual(result.answer, answered({ plan }));
    }).pipe(Effect.provide(gen.layer));
  });

  it.effect("手順の一覧が書けなければ、計画の木は書かせずに書けなかったを返す", () => {
    const gen = generationTest({ "plan.steps": () => unanswered("Invalid") });
    return Effect.gen(function* () {
      const result = yield* draftPlanInSteps(input);

      assert.deepStrictEqual(gen.calls.map((c) => c.purpose), ["plan.steps"]);
      assert.strictEqual(result.answer._tag, "Unanswered");
    }).pipe(Effect.provide(gen.layer));
  });
});
