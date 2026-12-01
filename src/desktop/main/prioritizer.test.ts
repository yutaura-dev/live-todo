import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { blockingNowQuestion, blocksOthersQuestion, priorityLevelQuestion } from "../../llm/decision/questions/index.js";
import { capture, update } from "../../domain/source-item/source-item.js";
import * as TaskSpec from "../../../specs/task.spec.ts";
import { decisionsTest, probability } from "../../llm/decision/test-double.js";
import { unanswered } from "../../llm/shared/answer.js";
import { AiUnreachableError } from "../../llm/shared/errors.js";
import { type Definition, fromDrafts } from "../../domain/plan/plan.js";
import { attachFact, complete, create, revisePlan, setDue, type Task } from "../../domain/task/task.js";
import { StoreDatabase } from "../../store/database.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { TaskStore } from "../../store/task-store.js";
import * as Spec from "../../../specs/prioritization.spec.ts";
import { AiServices } from "./ai/ai-services.js";
import { Calendar, Prioritizer } from "./prioritizer.js";

const user = { kind: "user" } as const;
const base = Layer.mergeAll(PrioritizationStore.layer, TaskStore.layer, SourceItemStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const calendar = (today: string) => Calendar.fixed({ today, timeZone: "Asia/Tokyo" });
const withoutAi = (today = "2026-11-28") => Prioritizer.layer.pipe(Layer.provideMerge(base), Layer.provide(calendar(today)), Layer.provide(AiServices.fromContext));
const withAi = (script: Parameters<typeof decisionsTest>[0]) => {
  const fake = decisionsTest(script);
  return { fake, layer: Prioritizer.layer.pipe(Layer.provideMerge(base), Layer.provide(calendar("2026-11-28")), Layer.provide(AiServices.fromContext.pipe(Layer.provide(fake.layer)))) };
};

const saved = (task: Task) =>
  Effect.gen(function* () {
    yield* (yield* TaskStore).save(task);
    return task;
  });
const newTask = (due: string | null) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const task = yield* create({ id: "t1", title: "請求書を送る", actor: user, origin: "手で足した" });
    return yield* saved(due === null ? task : yield* setDue(task, user, { text: due, earliest: due, latest: due, precision: "日" }));
  });
const prioritizationOf = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* PrioritizationStore).find("t1"));
});

const withTediousItem = (task: Task) =>
  Effect.gen(function* () {
    const { plan } = fromDrafts({ type: "serial", items: [{ title: "請求書を作る", effort: "tedious", due: null, completes: true, how: { type: "human" } }] }, () => "t1-a1");
    return yield* saved(yield* revisePlan(task, { kind: "agent" }, plan));
  });
const withPlan = (task: Task, items: ReadonlyArray<Definition>) =>
  Effect.gen(function* () {
    let n = 0;
    const { plan } = fromDrafts({ type: "serial", items }, () => `t1-a${++n}`);
    return yield* saved(yield* revisePlan(task, { kind: "agent" }, plan));
  });
const waitFor = (expectedWait: { text: string; minDays: number; maxDays: number; businessDays: boolean } | null): Definition => ({
  title: "承認を待つ",
  effort: "easy",
  due: null,
  completes: false,
  how: { type: "condition", subjectUri: "github://me@github.com/acme/app/pull/42", name: "github.review_submitted", label: "レビューが付く", afterStart: true, expectedWait },
});
const due = (earliest: string, latest = earliest) => ({ text: earliest, earliest, latest, precision: "日" as const });

const snapshot = (review: string) => ({ title: "Fix login", author: "alice", fact: { trusted: [{ key: "種類", value: "PullRequest" }, { key: "レビュー", value: review }], body: "見てください" }, sourceUpdatedAt: null });
const withFact = (task: Task, id = "s1") =>
  Effect.gen(function* () {
    const item = yield* capture({ id, uri: `github://me@github.com/acme/app/pull/${id}`, url: null, stream: "通知", snapshot: snapshot("待っている") }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: id });
    return yield* saved(yield* attachFact(task, { kind: "agent" }, id));
  });
const changeFact = (id = "s1") =>
  Effect.gen(function* () {
    const store = yield* SourceItemStore;
    const item = Option.getOrThrow(yield* store.find(id));
    yield* store.save(yield* update(item, { kind: "sync" }, snapshot("もう見てもらった")), { accountId: "github-work", externalId: id });
  });
const undecidedLevels = () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") });

const refreshOn = (today: string, task: Task) =>
  Effect.gen(function* () {
    return yield* (yield* Prioritizer).refresh(task);
  }).pipe(Effect.provide(Layer.fresh(Prioritizer.layer).pipe(Layer.provide(calendar(today)), Layer.provide(AiServices.fromContext))));

describe("Prioritizer（Task の優先度を、規則か Decisions で決める）", () => {
  it.effect("期日が分かれば規則で決め、Decisions には聞かない。ラベルが変わったことを Task の出来事に残す", () => {
    const { fake, layer } = withAi({});
    return Effect.gen(function* () {
      const task = yield* (yield* Prioritizer).refresh(yield* newTask("2026-11-30T03:00:00.000Z"));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 2 日" });
      assert.deepStrictEqual(task.history.at(-1)?.changes, [{ field: "優先度", before: null, after: "3 日以内", target: null }]);
      assert.deepStrictEqual(fake.calls, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("期日を過ぎていれば、ラベルを決めずに期日の確認待ち（過ぎた）にし、今すぐの段の上に出す", () =>
    Effect.gen(function* () {
      yield* (yield* Prioritizer).refresh(yield* newTask("2026-11-26T03:00:00.000Z"));
      const p = yield* prioritizationOf;
      assert.deepStrictEqual({ status: p.status, priority: p.priority }, { status: "期日の確認待ち（過ぎた）", priority: { level: "今すぐ", reason: "期日を過ぎている" } });
    }).pipe(Effect.provide(withoutAi())));

  it.effect("期日がなければ、Decisions の答えのラベルにする", () => {
    const { layer } = withAi({
      [priorityLevelQuestion.purpose]: () => ({ now: probability(0.05), today: probability(0.05), within3: probability(0.05), within10: probability(0.9), within30: probability(0.95) }),
    });
    return Effect.gen(function* () {
      yield* (yield* Prioritizer).refresh(yield* newTask(null));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "10 日以内", reason: "判定した" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("Decisions に断られたら、低い優先度ではなくラベル未定にする（fail closed）", () => {
    const { layer } = withAi({ [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }) });
    return Effect.gen(function* () {
      const task = yield* (yield* Prioritizer).refresh(yield* newTask(null));
      assert.strictEqual((yield* prioritizationOf).status, "ラベル未定");
      assert.deepStrictEqual(task.history.at(-1)?.changes, [{ field: "優先度", before: null, after: "ラベル未定", target: null }]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.judge) + "（AI に届かず答えが返らなければ、低い優先度ではなくラベル未定にする。fail closed）", () => {
    const { layer } = withAi({
      [priorityLevelQuestion.purpose]: () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: priorityLevelQuestion.purpose, reason: "Network" })),
    });
    return Effect.gen(function* () {
      yield* (yield* Prioritizer).refresh(yield* newTask(null));
      assert.strictEqual((yield* prioritizationOf).status, "ラベル未定");
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.judge, "判定に渡した材料が今のものと同じときだけ（判定の間に材料が変わったら、答えを捨てて判定し直す）") + "（答えを待つ間に期日が付いたら、古い材料での答えを捨て、今の材料で決めたラベルのままにする）", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const { layer } = withAi({
      [priorityLevelQuestion.purpose]: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(reached, undefined);
          yield* Deferred.await(gate);
          return { now: probability(0.05), today: probability(0.05), within3: probability(0.05), within10: probability(0.9), within30: probability(0.95) };
        }),
    });
    return Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* newTask(null);
      const refreshing = yield* Effect.forkChild(prioritizer.refresh(task));
      yield* Deferred.await(reached);
      yield* prioritizer.refresh(yield* saved(yield* setDue(task, user, { text: "11/30", earliest: "2026-11-30T03:00:00.000Z", latest: "2026-11-30T03:00:00.000Z", precision: "日" })));
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(refreshing);
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 2 日" });
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.setByUser) + "（Decisions の答えを待つ間にユーザーが決めたら、答えが返ってもユーザーが決めたまま）", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const { layer } = withAi({
      [priorityLevelQuestion.purpose]: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(reached, undefined);
          yield* Deferred.await(gate);
          return { now: probability(0.05), today: probability(0.05), within3: probability(0.05), within10: probability(0.9), within30: probability(0.95) };
        }),
    });
    return Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* newTask(null);
      const refreshing = yield* Effect.forkChild(prioritizer.refresh(task));
      yield* Deferred.await(reached);
      yield* prioritizer.setByUser(task, "今すぐ");
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(refreshing);
      assert.deepStrictEqual(yield* prioritizationOf, { status: "ユーザーが決めた", taskId: "t1", priority: { level: "今すぐ", reason: "あなたが決めた" }, basisFingerprint: (yield* prioritizationOf).basisFingerprint, drivenByItemId: null });
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.judge) + "（一部の期限だけ答えが返らなければ、ラベル未定にする。fail closed）", () => {
    const { layer } = withAi({
      [priorityLevelQuestion.purpose]: () => ({ now: probability(0.05), today: unanswered("Refused"), within3: probability(0.9), within10: probability(0.9), within30: probability(0.95) }),
    });
    return Effect.gen(function* () {
      yield* (yield* Prioritizer).refresh(yield* newTask(null));
      assert.deepStrictEqual(yield* Effect.map(prioritizationOf, (p) => ({ status: p.status, priority: p.priority })), { status: "ラベル未定", priority: null });
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.judge) + "（他の人を止めている Task で、今すぐかの問いが AI に届かなければ、ラベル未定にせず今日中にする）", () => {
    const { layer } = withAi({
      [blockingNowQuestion.purpose]: () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: blockingNowQuestion.purpose, reason: "Network" })),
    });
    return Effect.gen(function* () {
      const task = yield* newTask(null);
      yield* (yield* Prioritizer).refresh(yield* saved({ ...task, blocksOthers: true }));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "今日中", reason: "他の人を止めている" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("ラベル未定の Task は、材料も日も変わらなければ、決め直すたびに Decisions を呼び直さない", () => {
    const { fake, layer } = withAi({ [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }) });
    return Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* prioritizer.refresh(yield* newTask(null));
      yield* prioritizer.refresh(task);
      yield* prioritizer.refresh(task);
      assert.strictEqual((yield* prioritizationOf).status, "ラベル未定");
      assert.strictEqual(fake.calls.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("AI 設定がまだなければ、Decisions には聞かずに未判定のまま置く", () =>
    Effect.gen(function* () {
      yield* (yield* Prioritizer).refresh(yield* newTask(null));
      assert.strictEqual((yield* prioritizationOf).status, "未判定");
    }).pipe(Effect.provide(withoutAi())));

  it.effect("他の人を止めている Task は、今すぐか今日中かだけを Decisions に聞く", () => {
    const { fake, layer } = withAi({ [blockingNowQuestion.purpose]: () => ({ now: probability(0.2) }) });
    return Effect.gen(function* () {
      const task = yield* newTask(null);
      yield* (yield* Prioritizer).refresh(yield* saved({ ...task, blocksOthers: true }));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "今日中", reason: "他の人を止めている" });
      assert.deepStrictEqual(fake.calls.map((call) => call.purpose), [blockingNowQuestion.purpose]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("ユーザーが決めたラベルは、期日が変わってもアプリが変えない", () =>
    Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* prioritizer.setByUser(yield* newTask(null), "今すぐ");
      yield* prioritizer.refresh(yield* saved(yield* setDue(task, user, { text: "来月", earliest: "2026-12-28T00:00:00.000Z", latest: "2026-12-28T00:00:00.000Z", precision: "日" })));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "今すぐ", reason: "あなたが決めた" });
    }).pipe(Effect.provide(withoutAi())));

  it.effect("ユーザーが外すと、アプリが決め直す", () =>
    Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* prioritizer.setByUser(yield* newTask("2026-11-30T03:00:00.000Z"), "今すぐ");
      yield* prioritizer.clearByUser(task);
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 2 日" });
    }).pipe(Effect.provide(withoutAi())));

  it.effect("Task が終わったら、決めるのをやめる", () =>
    Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* prioritizer.refresh(yield* newTask("2026-11-30T03:00:00.000Z"));
      yield* prioritizer.refresh(yield* complete(task, user, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      assert.strictEqual((yield* prioritizationOf).status, "決めるのをやめた");
    }).pipe(Effect.provide(withoutAi())));

  it.effect("日が変わったら、期日までの日数で決め直す", () =>
    Effect.gen(function* () {
      const task = yield* newTask("2026-12-10T03:00:00.000Z");
      yield* (yield* Prioritizer).refresh(task);
      assert.strictEqual((yield* prioritizationOf).priority?.level, "30 日以内");
      yield* Effect.gen(function* () {
        yield* (yield* Prioritizer).refresh(task);
      }).pipe(Effect.provide(Layer.fresh(Prioritizer.layer).pipe(Layer.provide(calendar("2026-12-08")), Layer.provide(AiServices.fromContext))));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 2 日" });
    }).pipe(Effect.provide(withoutAi())));

  it.effect(specOf(Spec.decideByRule) + "（期日まで 1 日で手間が 2 日なら、期日の確認待ち（過ぎそう）にする）", () =>
    Effect.gen(function* () {
      yield* (yield* Prioritizer).refresh(yield* withTediousItem(yield* newTask("2026-11-29T03:00:00.000Z")));
      const p = yield* prioritizationOf;
      assert.deepStrictEqual({ status: p.status, priority: p.priority }, { status: "期日の確認待ち（過ぎそう）", priority: { level: "今すぐ", reason: "期日まで 1 日で、手間が 2 日" } });
    }).pipe(Effect.provide(withoutAi())));

  it.effect(specOf(Spec.basisChanged) + "（日が変わって同じ期日の確認待ちに決め直したときは、Task の出来事を増やさない）", () =>
    Effect.gen(function* () {
      const first = yield* (yield* Prioritizer).refresh(yield* newTask("2026-11-26T03:00:00.000Z"));
      const next = yield* refreshOn("2026-11-29", first);
      assert.strictEqual((yield* prioritizationOf).status, "期日の確認待ち（過ぎた）");
      assert.strictEqual(next.history.length, first.history.length);
    }).pipe(Effect.provide(withoutAi())));

  it.effect(specOf(Spec.basisChanged) + "（期日の確認待ちが過ぎそうから過ぎたに移ったら、優先度の出来事を 1 件足す）", () =>
    Effect.gen(function* () {
      const first = yield* (yield* Prioritizer).refresh(yield* withTediousItem(yield* newTask("2026-11-29T03:00:00.000Z")));
      const next = yield* refreshOn("2026-11-30", first);
      assert.strictEqual(next.history.length, first.history.length + 1);
      assert.deepStrictEqual(next.history.at(-1)?.changes, [{ field: "優先度", before: "期日の確認待ち（過ぎそう）", after: "期日の確認待ち（過ぎた）", target: null }]);
    }).pipe(Effect.provide(withoutAi())));

  it.effect(specOf(Spec.decideByRule) + "（幅のある期日は、いちばん早い日ではなく真ん中を期日とみなす）", () =>
    Effect.gen(function* () {
      const task = yield* newTask(null);
      yield* (yield* Prioritizer).refresh(yield* saved(yield* setDue(task, user, { text: "来週中", earliest: "2026-11-29T03:00:00.000Z", latest: "2026-12-09T03:00:00.000Z", precision: "週" })));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "10 日以内", reason: "期日まで 6 日" });
    }).pipe(Effect.provide(withoutAi())));

  it.effect(specOf(Spec.decideByRule) + "（待つ条件の見込みを、期日までの余裕から引く）", () =>
    Effect.gen(function* () {
      const task = yield* newTask("2026-12-04T03:00:00.000Z");
      yield* (yield* Prioritizer).refresh(yield* withPlan(task, [waitFor({ text: "5 日ほど", minDays: 3, maxDays: 5, businessDays: false })]));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 6 日で、待つ見込みが 5 日" });
    }).pipe(Effect.provide(withoutAi())));

  it.effect(specOf(Spec.judge) + "（見込みの分からない待ちがあれば、期日があっても規則では決めず Decisions が判定する）", () => {
    const { fake, layer } = withAi({
      [priorityLevelQuestion.purpose]: () => ({ now: probability(0.05), today: probability(0.05), within3: probability(0.9), within10: probability(0.9), within30: probability(0.95) }),
    });
    return Effect.gen(function* () {
      const task = yield* newTask("2026-12-04T03:00:00.000Z");
      yield* (yield* Prioritizer).refresh(yield* withPlan(task, [waitFor(null)]));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "判定した" });
      assert.deepStrictEqual(fake.calls.map((call) => call.purpose), [priorityLevelQuestion.purpose]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(Spec.decideByRule) + "（まだの Action Item の期日のほうが余裕がなければ、その期日で決め、どの Action Item で決まったかを持つ）", () =>
    Effect.gen(function* () {
      const task = yield* newTask("2026-12-18T03:00:00.000Z");
      yield* (yield* Prioritizer).refresh(
        yield* withPlan(task, [
          { title: "申請を出す", effort: "normal", due: due("2026-11-30T03:00:00.000Z"), completes: false, how: { type: "human" } },
          { title: "報告する", effort: "easy", due: null, completes: true, how: { type: "human" } },
        ]),
      );
      const p = yield* prioritizationOf;
      assert.deepStrictEqual({ priority: p.priority, drivenByItemId: p.drivenByItemId }, { priority: { level: "3 日以内", reason: "「申請を出す」の期日まで 2 日で、手間が 1 日" }, drivenByItemId: "t1-a1" });
    }).pipe(Effect.provide(withoutAi())));
});

describe(specOf(TaskSpec.attachFact) + "（事実が付いた・変わったら、他の人を止めているかを Decisions が事実から判定し、優先度を決め直す）", () => {
  it.effect("止めていると判定したら Task に持たせ、今すぐか今日中かだけを聞く", () => {
    const { fake, layer } = withAi({ [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.9) }), [blockingNowQuestion.purpose]: () => ({ now: probability(0.2) }) });
    return Effect.gen(function* () {
      const task = yield* (yield* Prioritizer).refresh(yield* withFact(yield* newTask(null)));
      assert.isTrue(task.blocksOthers);
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "今日中", reason: "他の人を止めている" });
      assert.deepStrictEqual(fake.calls.map((call) => call.purpose), [blocksOthersQuestion.purpose, blockingNowQuestion.purpose]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("止めているかと優先度の判定に、Task の事実を渡す", () => {
    const { fake, layer } = withAi({ [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }), [priorityLevelQuestion.purpose]: undecidedLevels });
    return Effect.gen(function* () {
      const task = yield* (yield* Prioritizer).refresh(yield* withFact(yield* newTask(null)));
      assert.isFalse(task.blocksOthers);
      assert.deepStrictEqual(
        fake.calls.map((call) => (call.input as { facts: ReadonlyArray<{ id: string }> }).facts.map((fact) => fact.id)),
        [["s1"], ["s1"]],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("止めているかを迷ったら、止めているとみなす（後回しにしない。fail closed）", () => {
    const { layer } = withAi({ [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.45) }), [blockingNowQuestion.purpose]: () => ({ now: probability(0.2) }) });
    return Effect.gen(function* () {
      const task = yield* (yield* Prioritizer).refresh(yield* withFact(yield* newTask(null)));
      assert.isTrue(task.blocksOthers);
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "今日中", reason: "他の人を止めている" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("止めているかを断られたら、止めているとみなす（fail closed）", () => {
    const { layer } = withAi({ [blocksOthersQuestion.purpose]: () => ({ blocksOthers: unanswered("Refused") }), [blockingNowQuestion.purpose]: () => ({ now: probability(0.2) }) });
    return Effect.gen(function* () {
      const task = yield* (yield* Prioritizer).refresh(yield* withFact(yield* newTask(null)));
      assert.isTrue(task.blocksOthers);
    }).pipe(Effect.provide(layer));
  });

  it.effect("止めているかを聞く途中で AI に届かなければ、次に決め直すときに聞き直す", () => {
    let reachable = false;
    const { fake, layer } = withAi({
      [blocksOthersQuestion.purpose]: () =>
        reachable ? { blocksOthers: probability(0.9) } : Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: blocksOthersQuestion.purpose, reason: "Network" })),
      [priorityLevelQuestion.purpose]: undecidedLevels,
      [blockingNowQuestion.purpose]: () => ({ now: probability(0.2) }),
    });
    return Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const first = yield* prioritizer.refresh(yield* withFact(yield* newTask(null)));
      assert.isFalse(first.blocksOthers);
      reachable = true;
      const second = yield* prioritizer.refresh(first);
      assert.isTrue(second.blocksOthers);
      assert.strictEqual(fake.calls.filter((call) => call.purpose === blocksOthersQuestion.purpose).length, 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("事実が変わらなければ聞き直さず、事実が変わったら聞き直して優先度も決め直す", () => {
    const { fake, layer } = withAi({ [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }), [priorityLevelQuestion.purpose]: undecidedLevels });
    return Effect.gen(function* () {
      const prioritizer = yield* Prioritizer;
      const task = yield* prioritizer.refresh(yield* withFact(yield* newTask(null)));
      yield* prioritizer.refresh(task);
      assert.deepStrictEqual(fake.calls.map((call) => call.purpose), [blocksOthersQuestion.purpose, priorityLevelQuestion.purpose]);
      yield* changeFact();
      yield* prioritizer.refresh(task);
      assert.deepStrictEqual(fake.calls.map((call) => call.purpose), [blocksOthersQuestion.purpose, priorityLevelQuestion.purpose, blocksOthersQuestion.purpose, priorityLevelQuestion.purpose]);
    }).pipe(Effect.provide(layer));
  });
});

describe("日時として読めない期日（前の版が受け取ってしまった、日時が空の期日）", () => {
  const unreadable = { text: "作成から半年以内（作成日不明）", earliest: "", latest: "", precision: "月" as const };
  const tenDays = () => ({ now: probability(0.05), today: probability(0.05), within3: probability(0.05), within10: probability(0.9), within30: probability(0.95) });

  it.effect("Task の期日が読めなければ、期日なしとみなして Decisions が判定する（落ちずに優先度を決める）", () => {
    const { layer } = withAi({ [priorityLevelQuestion.purpose]: tenDays });
    return Effect.gen(function* () {
      const task = yield* newTask(null);
      yield* (yield* Prioritizer).refresh(yield* saved(yield* setDue(task, user, unreadable)));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "10 日以内", reason: "判定した" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("Action Item の期日が読めなければ、その期日はないものとみなし、読める期日で決める", () =>
    Effect.gen(function* () {
      const task = yield* newTask("2026-11-30T03:00:00.000Z");
      yield* (yield* Prioritizer).refresh(yield* withPlan(task, [{ title: "削除する", effort: "easy", due: unreadable, completes: true, how: { type: "human" } }]));
      assert.deepStrictEqual((yield* prioritizationOf).priority, { level: "3 日以内", reason: "期日まで 2 日" });
    }).pipe(Effect.provide(withoutAi())));
});
