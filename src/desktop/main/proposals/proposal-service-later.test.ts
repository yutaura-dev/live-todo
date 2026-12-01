import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import * as ProposalSpec from "../../../../specs/task-proposal.spec.ts";
import { propose } from "../../../domain/proposal/task-proposal.js";
import { capture } from "../../../domain/source-item/source-item.js";
import { appendItem, fromDrafts, itemsOf } from "../../../domain/plan/plan.js";
import { create, dismiss } from "../../../domain/task/task.js";
import { classified, decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { blocksOthersQuestion, itemEffortQuestion, priorityLevelQuestion } from "../../../llm/decision/questions/index.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { planWriting } from "../../../llm/generation/writings/index.js";
import { answered, unanswered } from "../../../llm/shared/answer.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { proposals } from "../ingest/router.js";
import { Later } from "../later.js";
import { Planner } from "../plan/planner.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { TaskBusy } from "../task-busy.js";
import { sequentialIds } from "../task-service.js";
import { ProposalService } from "./proposal-service.js";

const draft = { plan: { type: "serial" as const, items: [{ type: "item" as const, title: "PR を読む", due: null, completes: true, how: { type: "human" as const, place: null } }] } };
const easy = () => ({ effort: classified({ easy: 0.85, normal: 0.05, hard: 0.05, tedious: 0.05 }) });
type Scripts = { decisions?: Parameters<typeof decisionsTest>[0]; generation?: Parameters<typeof generationTest>[0] };
/** 後から行う処理を fork する組み立て（画面から使うのと同じ） */
const layerWith = (scripts: Scripts = {}) => {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const d = decisionsTest({
    [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }),
    [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
    [itemEffortQuestion.purpose]: easy,
    ...scripts.decisions,
  });
  const g = generationTest({ [planWriting.purpose]: () => answered(draft), ...scripts.generation });
  const ai = AiServices.fromContext.pipe(Layer.provide(Layer.merge(d.layer, g.layer)));
  const later = Later.forked.pipe(Layer.provideMerge(TaskBusy.layer));
  const core = Layer.mergeAll(Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" }))), sequentialIds("t"), ai, later).pipe(Layer.provideMerge(stores));
  return ProposalService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));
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

const planned = appendItem(fromDrafts({ type: "serial", items: [] }, () => "").plan, { id: "i0", status: "まだ", definition: { title: "原因を調べる", effort: "normal", due: null, completes: false, how: { type: "human" } }, addedFrom: null, chosen: null });
const seed = (kind: "新しい Task" | "既存の Task に足す") =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const item = yield* capture({ id: "s1", uri: "github://me@github.com/acme/app/pull/42", url: null, stream: "通知", snapshot: { title: "Fix login", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
    yield* (yield* TaskStore).save(yield* create({ id: "t0", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した", plan: planned }));
    yield* proposals.save(
      yield* propose(
        { id: "p1", kind, title: "PR #42 をレビューする", brief: "頼まれた", targetTaskId: kind === "新しい Task" ? null : "t0", sourceItemId: "s1", judgment: "j", work: { title: "PR #42 をレビューする", detail: "頼まれた" } },
        { kind: "agent" },
      ),
    );
  });
const statusOf = Effect.map(proposals.find("p1"), Option.map((p) => p.status));
const titlesOf = (id: string) =>
  Effect.gen(function* () {
    const found = yield* (yield* TaskStore).find(id);
    return Option.isSome(found) && found.value.plan !== null ? itemsOf(found.value.plan).map((item) => item.definition.title) : [];
  });

describe(specOf(ProposalSpec.accept) + "（受け入れたら、画面は AI を待たない）", () => {
  it.effect("足す提案は、すぐに受け入れたにして返し、寄せ先の計画に足すのは後から行う（その間は寄せ先を処理中にする）", () => {
    const g = gate();
    return Effect.gen(function* () {
      yield* seed("既存の Task に足す");
      const reply = yield* (yield* ProposalService).accept("p1");
      assert.deepStrictEqual(reply, { ok: true, value: { taskId: "t0" } });
      assert.deepStrictEqual(yield* statusOf, Option.some("受け入れた"));
      yield* g.reached;
      assert.deepStrictEqual([...(yield* (yield* TaskBusy).current)], [["t0", "計画"]]);
      yield* g.open;
      yield* (yield* Later).whenIdle;
      assert.deepStrictEqual(yield* titlesOf("t0"), ["原因を調べる", "PR #42 をレビューする"]);
    }).pipe(Effect.provide(layerWith({ decisions: { [itemEffortQuestion.purpose]: () => g.wait(easy()) } })));
  });

  it.effect("受け入れたあと足すまでの間に寄せ先の Task が終わったら、足すはずだった作業で新しい Task を作る", () => {
    const g = gate();
    return Effect.gen(function* () {
      yield* seed("既存の Task に足す");
      assert.isTrue((yield* (yield* ProposalService).accept("p1")).ok);
      yield* g.reached;
      const store = yield* TaskStore;
      yield* store.save(yield* dismiss(Option.getOrThrow(yield* store.find("t0")), { kind: "user" }, "自分で片付けた", "頼んだものはない"));
      yield* g.open;
      yield* (yield* Later).whenIdle;
      const created = (yield* store.listForBoard()).find((task) => task.id !== "t0");
      assert.deepStrictEqual(created && { title: created.title, facts: created.sourceItemIds, origin: created.history[0]?.cause }, { title: "PR #42 をレビューする", facts: ["s1"], origin: "提案を受け入れた" });
    }).pipe(Effect.provide(layerWith({ decisions: { [itemEffortQuestion.purpose]: () => g.wait(easy()) } })));
  });

  it.effect("受け入れる時点で寄せ先の Task が開いていなければ、受け入れない（提案中のまま）", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す");
      const store = yield* TaskStore;
      yield* store.save(yield* dismiss(Option.getOrThrow(yield* store.find("t0")), { kind: "user" }, "自分で片付けた", "頼んだものはない"));
      const reply = yield* (yield* ProposalService).accept("p1");
      assert.deepStrictEqual(reply, { ok: false, reason: "寄せ先の Task が、もう開いていません" });
      assert.deepStrictEqual(yield* statusOf, Option.some("提案中"));
    }).pipe(Effect.provide(layerWith())));

  it.effect("新しい Task の提案は、Task をその場で作って返し、計画は後から立てる", () => {
    const g = gate();
    return Effect.gen(function* () {
      yield* seed("新しい Task");
      const reply = yield* (yield* ProposalService).accept("p1");
      const taskId = reply.ok ? reply.value.taskId : "";
      assert.isTrue(Option.isSome(yield* (yield* TaskStore).find(taskId)));
      yield* g.reached;
      assert.deepStrictEqual(yield* titlesOf(taskId), []);
      yield* g.open;
      yield* (yield* Later).whenIdle;
      assert.deepStrictEqual(yield* titlesOf(taskId), ["PR を読む"]);
    }).pipe(Effect.provide(layerWith({ generation: { [planWriting.purpose]: () => g.wait(answered(draft)) } })));
  });
});
