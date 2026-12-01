import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import * as TaskSpec from "../../../specs/task.spec.ts";
import { capture } from "../../domain/source-item/source-item.js";
import { complete, create, revisePlan } from "../../domain/task/task.js";
import { fromDrafts, itemsOf } from "../../domain/plan/plan.js";
import { route, startRouting } from "../../domain/routing/routing.js";
import { classified, decisionsTest, probability } from "../../llm/decision/test-double.js";
import { blocksOthersQuestion, detachNeedsReplanQuestion, itemEffortQuestion, priorityLevelQuestion } from "../../llm/decision/questions/index.js";
import { generationTest } from "../../llm/generation/test-double.js";
import { planWriting } from "../../llm/generation/writings/index.js";
import { answered, unanswered } from "../../llm/shared/answer.js";
import { AiUnreachableError } from "../../llm/shared/errors.js";
import { StoreDatabase } from "../../store/database.js";
import { DocumentStore } from "../../store/document-store.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { TaskStore } from "../../store/task-store.js";
import { AiServices } from "./ai/ai-services.js";
import { routings } from "./ingest/router.js";
import { Later } from "./later.js";
import { Planner } from "./plan/planner.js";
import { Calendar, Prioritizer } from "./prioritizer.js";
import { TaskBusy } from "./task-busy.js";
import { sequentialIds, TaskService } from "./task-service.js";

const draft = { plan: { type: "serial" as const, items: [{ type: "item" as const, title: "直す", due: null, completes: true, how: { type: "human" as const, place: null } }] } };
type Scripts = { decisions?: Parameters<typeof decisionsTest>[0]; generation?: Parameters<typeof generationTest>[0] };
/** 後から行う処理を fork する組み立て（画面から使うのと同じ） */
const layerWith = (scripts: Scripts) => {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const d = decisionsTest({
    [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }),
    [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
    [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.85, normal: 0.05, hard: 0.05, tedious: 0.05 }) }),
    ...scripts.decisions,
  });
  const g = generationTest({ [planWriting.purpose]: () => answered(draft), ...scripts.generation });
  const ai = AiServices.fromContext.pipe(Layer.provide(Layer.merge(d.layer, g.layer)));
  const busy = TaskBusy.layer;
  const later = Later.forked.pipe(Layer.provideMerge(busy));
  const core = Layer.mergeAll(Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" }))), sequentialIds("x"), later).pipe(Layer.provideMerge(stores));
  return TaskService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));
};
const gate = () => {
  const reached = Deferred.makeUnsafe<void>();
  const open = Deferred.makeUnsafe<void>();
  return {
    wait: <A>(value: A) =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reached, undefined);
        yield* Deferred.await(open);
        return value;
      }),
    reached: Deferred.await(reached),
    open: Deferred.succeed(open, undefined),
  };
};

const seed = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
  yield* (yield* TaskStore).save(yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した" }));
});
const t1 = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});
const processingOf = Effect.gen(function* () {
  const board = yield* (yield* TaskService).board();
  return board.ok ? board.value.find((card) => card.id === "t1")?.processing : null;
});

describe("画面の操作は、AI の答えを待たずに返す（task.spec）", () => {
  it.effect(specOf(TaskSpec.revisePlan) + "（計画を立て直すと、計画ができるのを待たずに返し、その間は処理中（計画）と見せる）", () => {
    const g = gate();
    return Effect.gen(function* () {
      yield* seed;
      const reply = yield* (yield* TaskService).command({ _tag: "RevisePlan", id: "t1" });
      assert.isTrue(reply.ok);
      yield* g.reached;
      assert.strictEqual((yield* t1).plan, null);
      assert.strictEqual(yield* processingOf, "計画");
      // Task の画面にも出す（計画を考えている間に、もう一度頼まないように）
      const viewed = yield* (yield* TaskService).task("t1");
      assert.strictEqual(viewed.ok ? viewed.value.processing : viewed, "計画");
      yield* g.open;
      yield* (yield* Later).whenIdle;
      assert.deepStrictEqual(itemsOf((yield* t1).plan!).map((item) => item.definition.title), ["直す"]);
      assert.strictEqual(yield* processingOf, null);
    }).pipe(Effect.provide(layerWith({ generation: { [planWriting.purpose]: () => g.wait(answered(draft)) } })));
  });

  it.effect(specOf(TaskSpec.noteAiFailed) + "（計画を立て直すときに AI に届かなかったら、今の状況にそう書く）", () =>
    Effect.gen(function* () {
      yield* seed;
      assert.isTrue((yield* (yield* TaskService).command({ _tag: "RevisePlan", id: "t1" })).ok);
      yield* (yield* Later).whenIdle;
      assert.strictEqual((yield* t1).brief, "計画を立てられなかった。もう一度頼む");
    }).pipe(Effect.provide(layerWith({ generation: { [planWriting.purpose]: () => Effect.fail(new AiUnreachableError({ role: "Generation", purpose: "x", reason: "Network" })) } }))));

  it.effect(specOf(TaskSpec.reopen) + "（やり直すと、計画を立て直すのを待たずに、やることに戻して返す）", () => {
    const g = gate();
    return Effect.gen(function* () {
      yield* seed;
      const store = yield* TaskStore;
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "前の手順", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => "p1");
      yield* store.save(yield* complete(yield* revisePlan(yield* t1, { kind: "agent" }, plan), { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      const reply = yield* (yield* TaskService).command({ _tag: "ReopenTask", id: "t1" });
      assert.deepStrictEqual(reply.ok ? reply.value.status : reply, "やること");
      yield* g.reached;
      assert.strictEqual(yield* processingOf, "計画");
      yield* g.open;
      yield* (yield* Later).whenIdle;
      assert.include(itemsOf((yield* t1).plan!).map((item) => item.definition.title), "直す");
    }).pipe(Effect.provide(layerWith({ generation: { [planWriting.purpose]: () => g.wait(answered(draft)) } })));
  });

  it.effect(specOf(TaskSpec.detachFact) + "（事実を外すことは先に保存して返し、計画の見直しは後から行う）", () => {
    const g = gate();
    return Effect.gen(function* () {
      yield* seed;
      const item = yield* capture({ id: "s1", uri: "github://me@github.com/acme/app/pull/42", url: null, stream: "通知", snapshot: { title: "s1", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
      yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "s1" });
      yield* routings.save({ ...(yield* route(yield* startRouting("s1", { kind: "sync" }), { kind: "agent" }, "既存の Task の事実にする", "j")), id: "s1" });
      const store = yield* TaskStore;
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => "p1");
      yield* store.save(yield* revisePlan({ ...(yield* t1), sourceItemIds: ["s1"] }, { kind: "agent" }, plan));
      const reply = yield* (yield* TaskService).command({ _tag: "DetachFact", id: "t1", sourceItemId: "s1" });
      assert.isTrue(reply.ok);
      yield* g.reached;
      assert.deepStrictEqual((yield* t1).sourceItemIds, []);
      yield* g.open;
      yield* (yield* Later).whenIdle;
    }).pipe(Effect.provide(layerWith({ decisions: { [detachNeedsReplanQuestion.purpose]: () => g.wait({ step0: probability(0.1), step1: probability(0.1) }) } })));
  });
});
