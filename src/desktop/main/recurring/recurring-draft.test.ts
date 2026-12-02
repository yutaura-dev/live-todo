import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import * as TaskSpec from "../../../../specs/task.spec.ts";
import { complete, create } from "../../../domain/task/task.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { recurringDraftWriting } from "../../../llm/generation/writings/index.js";
import { answered, unanswered, type Answer } from "../../../llm/shared/answer.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { RecurringService } from "./recurring-service.js";
import { Later } from "../later.js";
import { TaskBusy } from "../task-busy.js";

const monthly = {
  rule: { type: "毎月", day: 1 },
  advanceDays: 0,
  dueAfterDays: 5,
  template: [{ type: "item", title: "請求書を作って送る", due: null, completes: true, how: { type: "human", place: null } }],
};

function layerWith(draft: () => Answer<unknown> | Effect.Effect<Answer<unknown>>) {
  const g = generationTest({ [recurringDraftWriting.purpose]: draft });
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const ai = AiServices.fromContext.pipe(Layer.provide(g.layer));
  const calendar = Calendar.fixed({ today: "2026-11-29", timeZone: "Asia/Tokyo" });
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provideMerge(calendar));
  const core = Layer.mergeAll(prioritizer, sequentialIds("x")).pipe(Layer.provideMerge(stores));
  return { calls: g.calls, layer: RecurringService.layer.pipe(Layer.provideMerge(core)) };
}

const seed = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-29T00:00:00Z").epochMilliseconds);
  const store = yield* TaskStore;
  const before = yield* create({ id: "t0", title: "請求書を送る（10 月分）", actor: { kind: "user" }, origin: "手で足した" });
  yield* store.save(yield* complete(before, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
  yield* store.save(yield* create({ id: "t1", title: "請求書を送る（11 月分）", actor: { kind: "user" }, origin: "手で足した" }));
});
const taskOf = (id: string) => Effect.map(TaskStore, (store) => store).pipe(Effect.flatMap((store) => store.find(id)), Effect.map(Option.getOrThrow));

describe("Task から定期の Task の下書きを書く（task.spec の proposeRecurring）", () => {
  it.effect("頼まれたら、Generation が似た Task の終わった日を見て決まりの下書きを書き、Task に置く", () => {
    const { calls, layer } = layerWith(() => answered(monthly));
    return Effect.gen(function* () {
      yield* seed;
      const reply = yield* (yield* RecurringService).draftFrom("t1");
      assert.isTrue(reply.ok);
      assert.deepStrictEqual((yield* taskOf("t1")).recurringDraft, { title: "請求書を送る", schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: 5 }, steps: ["請求書を作って送る"] });
      assert.deepStrictEqual((calls[0]?.input as { similar: unknown }).similar, [{ title: "請求書を送る（10 月分）", closedAt: "2026-11-29T00:00:00.000Z" }]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(TaskSpec.noteAiFailed) + "（Generation が答えない・決まりの形になっていない下書きは置かず、今の状況にそう書く。fail closed）", () => {
    const refused = layerWith(() => unanswered("Refused"));
    const broken = layerWith(() => answered({ ...monthly, rule: { type: "毎月", day: 40 } }));
    const tryDraft = (layer: Layer.Layer<RecurringService | TaskStore>) =>
      Effect.gen(function* () {
        yield* seed;
        const reply = yield* (yield* RecurringService).draftFrom("t1");
        const task = yield* taskOf("t1");
        return [reply.ok, task.recurringDraft, task.brief];
      }).pipe(Effect.provide(layer));
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* tryDraft(refused.layer), [true, null, "定期の Task の下書きを作れなかった。もう一度頼む"]);
      assert.deepStrictEqual(yield* tryDraft(broken.layer), [true, null, "定期の Task の下書きを作れなかった。もう一度頼む"]);
    });
  });

  it.effect(specOf(TaskSpec.approveRecurring, "下書きがあるときだけ") + "（承認すると決まりを作り、下書きを消す）", () => {
    const { layer } = layerWith(() => answered(monthly));
    return Effect.gen(function* () {
      yield* seed;
      const recurring = yield* RecurringService;
      assert.deepStrictEqual(yield* recurring.approveDraft("t1", { title: "請求書を送る", note: "", steps: [], schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: null } }, "見送る"), { ok: false, reason: "下書きがあるときだけ" });
      yield* recurring.draftFrom("t1");
      const approved = yield* recurring.approveDraft("t1", { title: "請求書を送る", note: "先方の経理へ", steps: ["請求書を作って送る"], schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: 5 } }, "見送る");
      assert.isTrue(approved.ok);
      assert.strictEqual((yield* taskOf("t1")).recurringDraft, null);
      assert.deepStrictEqual((yield* recurring.list()).map((rule) => [rule.title, rule.note, rule.scheduleText]), [["請求書を送る", "先方の経理へ", "毎月 1 日"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("承認しても決まりを作れない中身（タイトルが空）なら、下書きは残す", () => {
    const { layer } = layerWith(() => answered(monthly));
    return Effect.gen(function* () {
      yield* seed;
      const recurring = yield* RecurringService;
      yield* recurring.draftFrom("t1");
      assert.deepStrictEqual(yield* recurring.approveDraft("t1", { title: " ", note: "", steps: [], schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: null } }, "見送る"), { ok: false, reason: "タイトルが要る" });
      assert.isNotNull((yield* taskOf("t1")).recurringDraft);
    }).pipe(Effect.provide(layer));
  });

  it.effect("見送ると、決まりを作らずに下書きを消す", () => {
    const { layer } = layerWith(() => answered(monthly));
    return Effect.gen(function* () {
      yield* seed;
      const recurring = yield* RecurringService;
      yield* recurring.draftFrom("t1");
      assert.isTrue((yield* recurring.dismissDraft("t1")).ok);
      assert.strictEqual((yield* taskOf("t1")).recurringDraft, null);
      assert.deepStrictEqual(yield* recurring.list(), []);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(TaskSpec.proposeRecurring) + "（頼んだ操作は、下書きができるのを待たずに返し、その間は処理中（下書き）と見せる）", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const { layer } = layerWith(() =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reached, undefined);
        yield* Deferred.await(gate);
        return answered(monthly);
      }),
    );
    return Effect.gen(function* () {
      yield* seed;
      assert.deepStrictEqual(yield* (yield* RecurringService).draftFrom("t1"), { ok: true, value: { taskId: "t1" } });
      yield* Deferred.await(reached);
      assert.deepStrictEqual([...(yield* (yield* TaskBusy).current)], [["t1", "下書き"]]);
      yield* Deferred.succeed(gate, undefined);
      yield* (yield* Later).whenIdle;
      assert.strictEqual((yield* taskOf("t1")).recurringDraft?.title, "請求書を送る");
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Later.forked), Layer.provideMerge(TaskBusy.layer))));
  });

  it.effect("下書きを書いているあいだに完了にした Task は、下書きを置いたあとも完了のまま", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const { layer } = layerWith(() =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reached, undefined);
        yield* Deferred.await(gate);
        return answered(monthly);
      }),
    );
    return Effect.gen(function* () {
      yield* seed;
      const drafting = yield* Effect.forkChild((yield* RecurringService).draftFrom("t1"));
      yield* Deferred.await(reached);
      yield* (yield* TaskStore).save(yield* complete(yield* taskOf("t1"), { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      yield* Deferred.succeed(gate, undefined);
      assert.isTrue((yield* Fiber.join(drafting)).ok);
      const task = yield* taskOf("t1");
      assert.deepStrictEqual({ status: task.status, draft: task.recurringDraft?.title }, { status: "終わった", draft: "請求書を送る" });
    }).pipe(Effect.provide(layer));
  });
});
