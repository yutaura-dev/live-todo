import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import * as RoutingSpec from "../../../specs/routing.spec.ts";
import * as TaskSpec from "../../../specs/task.spec.ts";
import { effectsOf, fromDrafts, itemsOf } from "../../domain/plan/plan.js";
import { route, startRouting } from "../../domain/routing/routing.js";
import { capture } from "../../domain/source-item/source-item.js";
import { create, revisePlan } from "../../domain/task/task.js";
import { classified, decisionsTest, probability } from "../../llm/decision/test-double.js";
import { blocksOthersQuestion, detachNeedsReplanQuestion, itemEffortQuestion, priorityLevelQuestion } from "../../llm/decision/questions/index.js";
import { generationTest } from "../../llm/generation/test-double.js";
import { rewriteTaskWriting } from "../../llm/generation/writings/index.js";
import { answered, unanswered } from "../../llm/shared/answer.js";
import { StoreDatabase } from "../../store/database.js";
import { DocumentStore } from "../../store/document-store.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { TaskStore } from "../../store/task-store.js";
import { AiServices } from "./ai/ai-services.js";
import { routings } from "./ingest/router.js";
import { Planner } from "./plan/planner.js";
import { Calendar, Prioritizer } from "./prioritizer.js";
import { sequentialIds, TaskService } from "./task-service.js";
import { improvementLogMemory } from "./improvement/improvement-log.js";

type Scripts = { decisions?: Parameters<typeof decisionsTest>[0]; generation?: Parameters<typeof generationTest>[0] };
const layerWith = (scripts: Scripts) => {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const d = decisionsTest({
    [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }),
    [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
    [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.85, normal: 0.05, hard: 0.05, tedious: 0.05 }) }),
    ...scripts.decisions,
  });
  const g = generationTest(scripts.generation ?? {});
  const ai = AiServices.fromContext.pipe(Layer.provide(Layer.merge(d.layer, g.layer)));
  const core = Layer.mergeAll(Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" }))), sequentialIds("x")).pipe(Layer.provideMerge(stores));
  return { decisions: d, layer: TaskService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core))))) };
};

const PR = "github://me@github.com/acme/app/pull/42";
/** t1 は事実 s0（Issue）と s1（PR）を持ち、計画には PR のレビューの手順と、PR にコメントする完了したときにすることがある */
const seed = (otherOwner = false) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const facts = yield* SourceItemStore;
    for (const [id, uri, kind] of [["s0", "github://me@github.com/acme/app/issues/7", "Issue"], ["s1", PR, "PullRequest"]] as const) {
      const item = yield* capture({ id, uri, url: null, stream: "通知", snapshot: { title: id, author: "alice", fact: { trusted: [{ key: "種類", value: kind }], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
      yield* facts.save(item, { accountId: "a", externalId: id });
      yield* routings.save({ ...(yield* route(yield* startRouting(id, { kind: "sync" }), { kind: "agent" }, "既存の Task の事実にする", "j")), id });
    }
    const store = yield* TaskStore;
    const task = yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s0", "s1"] });
    let n = 0;
    const { plan } = fromDrafts(
      {
        type: "serial",
        items: [
          { title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } },
          { title: "PR をレビューする", effort: "easy", due: null, completes: false, how: { type: "human" } },
          { kind: "completionEffect", title: "PR にコメントする", subjectUri: PR, operation: "github.comment", paramsJson: "{}" },
        ],
      },
      () => `a${++n}`,
    );
    yield* store.save(yield* revisePlan(task, { kind: "agent" }, plan));
    if (otherOwner) yield* store.save(yield* create({ id: "t2", title: "別の件", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s1"] }));
  });
const detach = Effect.gen(function* () {
  return yield* (yield* TaskService).command({ _tag: "DetachFact", id: "t1", sourceItemId: "s1" });
});
const t1 = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});
const step = (p: number) => ({ step0: probability(p), step1: probability(p) });

describe(specOf(TaskSpec.detachFact) + "（ユーザーが Task から事実を外す）", () => {
  it.effect("外すと、その事実に書き込む完了したときにすることを、Decisions を通さずに取りやめる", () => {
    const { decisions, layer } = layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => step(0.05) } });
    return Effect.gen(function* () {
      yield* seed();
      const reply = yield* detach;
      const after = yield* t1;
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(
        { facts: after.sourceItemIds, effects: effectsOf(after.plan!, { activeOnly: false }).map((effect) => [effect.title, effect.delivery]) },
        { facts: ["s0"], effects: [["PR にコメントする", "取りやめた"]] },
      );
      const asked = decisions.calls.find((call) => call.purpose === detachNeedsReplanQuestion.purpose)?.input as { task: { plan: ReadonlyArray<{ title: string }> } };
      assert.deepStrictEqual(asked.task.plan.map((line) => line.title), ["直す", "PR をレビューする"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("計画の見直しが要らないと判定したら、計画も今の状況も変えない", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* detach;
      const after = yield* t1;
      assert.deepStrictEqual({ brief: after.brief, items: itemsOf(after.plan!).map((item) => item.definition.title) }, { brief: null, items: ["直す", "PR をレビューする"] });
    }).pipe(Effect.provide(layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => step(0.05) } }).layer)));

  it.effect("計画の見直しが要ると判定したら、Generation が計画と今の状況を書き直す", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* detach;
      const after = yield* t1;
      assert.deepStrictEqual({ brief: after.brief, items: itemsOf(after.plan!).map((item) => item.definition.title) }, { brief: "PR は別の件だった。直すだけでよい", items: ["直す"] });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: { [detachNeedsReplanQuestion.purpose]: () => ({ step0: probability(0.05), step1: probability(0.9) }) },
          generation: {
            [rewriteTaskWriting.purpose]: () =>
              answered({ title: null, brief: "PR は別の件だった。直すだけでよい", plan: { type: "serial", items: [{ type: "item", title: "直す", due: null, completes: true, how: { type: "human", place: null } }] } }),
          },
        }).layer,
      ),
    ));

  it.effect("見直しが要るか迷ったら、黙って変えずに今の状況に「確かめる」を書く（fail closed）", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* detach;
      const after = yield* t1;
      assert.deepStrictEqual({ brief: after.brief, items: itemsOf(after.plan!).length }, { brief: "外した事実で、計画を見直す必要があるか分からなかった。確かめる", items: 2 });
    }).pipe(Effect.provide(layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => ({ step0: probability(0.05), step1: unanswered("Refused") }) } }).layer)));

  it.effect("見直しが要っても計画を書けなかったら、今の状況に「確かめる」を書く", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* detach;
      assert.strictEqual((yield* t1).brief, "外した事実で、計画を見直す必要があるか分からなかった。確かめる");
    }).pipe(
      Effect.provide(
        layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => step(0.9) }, generation: { [rewriteTaskWriting.purpose]: () => unanswered("Invalid") } }).layer,
      ),
    ));
});

describe(specOf(RoutingSpec.removeTask) + "（外した事実の振り分け）", () => {
  it.effect("どの Task にも残らなければ、事実をユーザー待ちにする", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* detach;
      assert.deepStrictEqual(Option.map(yield* routings.find("s1"), (r) => r.status), Option.some("ユーザー待ち"));
    }).pipe(Effect.provide(layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => step(0.05) } }).layer)));

  it.effect("ほかの Task に残るなら、振り分けたまま", () =>
    Effect.gen(function* () {
      yield* seed(true);
      yield* detach;
      assert.deepStrictEqual(Option.map(yield* routings.find("s1"), (r) => r.status), Option.some("振り分けた"));
    }).pipe(Effect.provide(layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => step(0.05) } }).layer)));
});

describe("改善の記録（ADR-0026）: ユーザーが AI の紐づけを直したことを残す", () => {
  it.effect("事実を外すと、どの Task から外したかを記録に書く", () => {
    const { layer } = layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => step(0.05) } });
    const improvement = improvementLogMemory();
    return Effect.gen(function* () {
      yield* seed();
      yield* detach;
      assert.deepStrictEqual(improvement.entries, [{ type: "correction", action: "事実を外した", sourceItemIds: ["s1"], taskId: "t1" }]);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(improvement.layer))));
  });

  it.effect("外せなかったら書かない", () => {
    const { layer } = layerWith({});
    const improvement = improvementLogMemory();
    return Effect.gen(function* () {
      yield* seed();
      yield* (yield* TaskService).command({ _tag: "DetachFact", id: "t1", sourceItemId: "nope" });
      assert.deepStrictEqual(improvement.entries, []);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(improvement.layer))));
  });
});
