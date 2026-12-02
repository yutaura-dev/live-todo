import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import * as RoutingSpec from "../../../../specs/routing.spec.ts";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import {
  factBelongsToTaskQuestion,
  factRequestsWorkQuestion,
  factSameAsProposalQuestion,
  blockingNowQuestion,
  blocksOthersQuestion,
  itemEffortQuestion,
  priorityLevelQuestion,
  workAlreadyPlannedQuestion,
  workNeedsNewActionQuestion,
  workOutlivesTaskQuestion,
} from "../../../llm/decision/questions/index.js";
import { classified, decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { extractWorkWriting, proposalReasonWriting, taskDraftWriting } from "../../../llm/generation/writings/index.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { answered, unanswered } from "../../../llm/shared/answer.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { capture } from "../../../domain/source-item/source-item.js";
import { create, defineCompletionByHand, dismiss, receive, reopen, revisePlan, type Task } from "../../../domain/task/task.js";
import { fromDrafts, itemsOf } from "../../../domain/plan/plan.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { proposals, Router, routings } from "./router.js";
import { clearKeptInputsInStore, materialsOf } from "./decision-inputs.js";
import { improvementLogMemory } from "../improvement/improvement-log.js";
import { youMemory } from "../you.js";
import { TaskBusy } from "../task-busy.js";
import { decline, itemsOf as itemsOfProposal, propose, sourcesOf } from "../../../domain/proposal/task-proposal.js";

type Scripts = { decisions?: Parameters<typeof decisionsTest>[0]; generation?: Parameters<typeof generationTest>[0]; ai?: boolean };

const layerWith = (scripts: Scripts) => {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const fakeD = decisionsTest({
    [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }),
    [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
    // 計画にすでにあるかを確かめないテストでは、計画にない作業として先に進める
    [workAlreadyPlannedQuestion.purpose]: () => ({ planned: probability(0.05) }),
    ...scripts.decisions,
  });
  const fakeG = generationTest(scripts.generation ?? {});
  const improvement = improvementLogMemory();
  const ai = scripts.ai === false ? AiServices.fromContext : AiServices.fromContext.pipe(Layer.provide(Layer.merge(fakeD.layer, fakeG.layer)));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provideMerge(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  return { decisions: fakeD, generation: fakeG, improvement, layer: Router.layer.pipe(Layer.provideMerge(Layer.mergeAll(prioritizer, sequentialIds("x"), improvement.layer).pipe(Layer.provideMerge(stores)))) };
};

const work = { title: "PR #42 をレビューする", detail: "レビューを頼まれた", due: null };
const arrive = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
  const item = yield* capture(
    {
      id: "s1",
      uri: "github://me@github.com/acme/app/pull/42",
      url: "https://github.com/acme/app/pull/42",
      stream: "通知",
      snapshot: { title: "Fix login", author: "alice", fact: { trusted: [{ key: "種類", value: "PullRequest" }, { key: "あなたへのレビュー依頼", value: "あり" }], body: "見てください" }, sourceUpdatedAt: null },
    },
    { kind: "sync" },
  );
  yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: "pr42" });
  return item;
});
const existingTask = Effect.gen(function* () {
  const task = yield* create({ id: "t1", title: "ログインの不具合を直す", actor: { kind: "user" }, origin: "手で足した" });
  yield* (yield* TaskStore).save(task);
  return task;
});
const routingStatus = Effect.gen(function* () {
  return Option.map(yield* routings.find("s1"), (r) => r.status);
});
const allTasks = Effect.gen(function* () {
  return yield* (yield* TaskStore).listForBoard();
});

const otherFact = Effect.gen(function* () {
  const item = yield* capture(
    {
      id: "s0",
      uri: "github://me@github.com/acme/app/issues/7",
      url: "https://github.com/acme/app/issues/7",
      stream: "通知",
      snapshot: { title: "ログインできない", author: "bob", fact: { trusted: [{ key: "種類", value: "Issue" }], body: "直してください" }, sourceUpdatedAt: null },
    },
    { kind: "sync" },
  );
  yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: "issue7" });
  return item;
});

describe(specOf(RoutingSpec.route) + "（判定に渡す Task の材料）", () => {
  it.effect("判定 1・2 には、Task の題・今の状況に加えて、まだ済んでいない計画と完了条件、Task が持つ事実の見出しを渡す", () => {
    const { decisions, layer } = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }),
        [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.9, normal: 0.05, hard: 0.03, tedious: 0.02 }) }),
        [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
    });
    return Effect.gen(function* () {
      yield* otherFact;
      const store = yield* TaskStore;
      const task = yield* create({ id: "t1", title: "ログインの不具合を直す", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s0"] });
      let n = 0;
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => `p${++n}`);
      yield* store.save(yield* revisePlan(task, { kind: "agent" }, plan));
      yield* (yield* Router).route(yield* arrive);
      const material = (purpose: string) => (decisions.calls.find((call) => call.purpose === purpose)?.input as { task: { plan: unknown; facts: unknown } }).task;
      const expected = {
        plan: [{ title: "直す", status: "まだ", completes: true, effort: "easy", due: null, depth: 0 }],
        facts: [{ id: "s0", source: "github", kind: "Issue", title: "ログインできない" }],
      };
      // 判定 1 には、Task が持つ事実の識別子（開く先）も渡す（同じ件かを、別の PR・別のスレッドと見分けるため。routing.spec）
      assert.deepStrictEqual(
        { plan: material(factBelongsToTaskQuestion.purpose).plan, facts: material(factBelongsToTaskQuestion.purpose).facts },
        { ...expected, facts: [{ ...expected.facts[0], url: "https://github.com/acme/app/issues/7" }] },
      );
      assert.deepStrictEqual({ plan: material(workOutlivesTaskQuestion.purpose).plan, facts: material(workOutlivesTaskQuestion.purpose).facts }, expected);
    }).pipe(Effect.provide(layer));
  });
});

describe("Router（届いた事実を振り分ける）", () => {
  it.effect("既存の Task の事実にしたら、その Task の優先度を事実と一緒に決め直す（task.spec の attachFact → prioritization）", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* arrive);
      const task = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      assert.deepStrictEqual(task.sourceItemIds, ["s1"]);
      assert.isTrue(task.blocksOthers);
      assert.deepStrictEqual(Option.getOrNull(yield* (yield* PrioritizationStore).find("t1"))?.priority, { level: "今日中", reason: "他の人を止めている" });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.95) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }),
            [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.9) }),
            [blockingNowQuestion.purpose]: () => ({ now: probability(0.2) }),
          },
        }).layer,
      ),
    ));

  it.effect("開いている Task ごとの判定 1 は並べて聞く（Task の数だけ待ち時間が延びないように）", () => {
    const flight = { now: 0, max: 0 };
    const { layer } = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () =>
          Effect.gen(function* () {
            flight.max = Math.max(flight.max, ++flight.now);
            yield* Effect.sleep("1 second");
            flight.now--;
            return { belongs: probability(0.1) };
          }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }),
      },
    });
    return Effect.gen(function* () {
      const store = yield* TaskStore;
      for (const id of ["t1", "t2", "t3", "t4"]) yield* store.save(yield* create({ id, title: `Task ${id}`, actor: { kind: "user" }, origin: "手で足した" }));
      const fiber = yield* Effect.forkChild((yield* Router).route(yield* arrive));
      for (let i = 0; i < 5; i++) yield* TestClock.adjust("1 second");
      const routed = yield* Fiber.join(fiber);
      assert.deepStrictEqual([flight.max, routed.status], [4, "対象外"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("AI 設定がまだなら、AI を呼ばずに未振り分けのまま置く", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* routingStatus, Option.some("未振り分け"));
    }).pipe(Effect.provide(layerWith({ ai: false }).layer)));

  it.effect("作業を求め、行動が要る確信が高ければ、事実を持った Task を自動で作る", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      const [task] = (yield* allTasks) as Task[];
      assert.deepStrictEqual({ title: task?.title, facts: task?.sourceItemIds, origin: task?.history[0]?.cause, by: task?.history[0]?.by }, {
        title: "PR #42 をレビューする",
        facts: ["s1"],
        origin: "事実から自動で作った",
        by: "AI",
      });
      assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }),
            [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
          },
          generation: {
            [extractWorkWriting.purpose]: () => answered({ works: [work] }),
            [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "alice さんからレビューを頼まれた", due: null }),
          },
        }).layer,
      ),
    ));

  it.effect("行動が要るか迷ったら、Task は作らず、新しい Task の提案にする", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* allTasks, []);
      const [proposal] = yield* proposals.all();
      assert.deepStrictEqual({ kind: proposal?.kind, title: proposal?.title, brief: proposal?.brief, facts: proposal?.sourceItemIds }, {
        kind: "新しい Task",
        title: "PR #42 をレビューする",
        brief: "頼まれたが、もう誰かが見ているかもしれない",
        facts: ["s1"],
      });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.6) }) },
          generation: {
            [extractWorkWriting.purpose]: () => answered({ works: [work] }),
            [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "x", due: null }),
            [proposalReasonWriting.purpose]: () => answered({ brief: "頼まれたが、もう誰かが見ているかもしれない" }),
          },
        }).layer,
      ),
    ));

  it.effect("作業を求めず、どの Task にも関係しなければ、対象外にする（作業の切り出しは呼ばない）", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* routingStatus, Option.some("対象外"));
    }).pipe(Effect.provide(layerWith({ decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }) } }).layer)));

  it.effect("関係する開いた Task には緩めに紐づけ、作業を求めなければ事実として持たせる", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* arrive);
      const [task] = (yield* allTasks) as Task[];
      assert.deepStrictEqual(task?.sourceItemIds, ["s1"]);
      assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: { [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.5) }), [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }) },
        }).layer,
      ),
    ));

  it.effect("紐づけた Task の完了条件が未定なら、作業を自動では足さず、足す提案にする", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* arrive);
      const [proposal] = yield* proposals.all();
      assert.deepStrictEqual({ kind: proposal?.kind, target: proposal?.targetTaskId }, { kind: "既存の Task に足す", target: "t1" });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.1) }),
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [proposalReasonWriting.purpose]: () => answered({ brief: "この Task の続きに見える" }) },
        }).layer,
      ),
    ));

  it.effect("先に選んでから考える分かれ道が残っていても、計画に完了条件があれば、その完了条件と比べて作業を計画に足す（提案を溢れさせない）", () =>
    Effect.gen(function* () {
      const later = (label: string) => ({ label, then: { type: "planLater" as const, direction: label } });
      let n = 0;
      const { plan } = fromDrafts(
        {
          type: "serial",
          items: [
            { title: "どう進めるか決める", effort: "easy", due: null, completes: false, how: { type: "decision", kind: "選ぶ", question: "どう進めるか", howToCheck: null, options: [later("調べる"), later("聞く")] } },
            { title: "直したことを確かめる", effort: "easy", due: null, completes: true, how: { type: "human" } },
          ],
        },
        () => `p${++n}`,
      );
      const task = yield* create({ id: "t1", title: "ログインの不具合を直す", actor: { kind: "user" }, origin: "手で足した" });
      const planned = yield* revisePlan(task, { kind: "agent" }, plan);
      assert.strictEqual(planned.completion, "未定");
      yield* (yield* TaskStore).save(planned);
      yield* (yield* Router).route(yield* arrive);
      const titles = itemsOf(Option.getOrThrow(yield* (yield* TaskStore).find("t1")).plan!).map((item) => item.definition.title);
      assert.deepStrictEqual([titles.includes(work.title), (yield* proposals.all()).length], [true, 0]);
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.1) }),
            [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.9, normal: 0.05, hard: 0.03, tedious: 0.02 }) }),
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
        }).layer,
      ),
    ));

  it.effect("AI が答えなかったら、黙って決めずにユーザー待ちにする（fail closed）", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* routingStatus, Option.some("ユーザー待ち"));
      assert.deepStrictEqual(yield* allTasks, []);
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: unanswered("Refused") }) },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
        }).layer,
      ),
    ));

  it.effect("紐づけた Task で受けるかを AI が答えなかった作業は、新しい Task にせず、事実をユーザー待ちにする", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual((yield* allTasks).map((task) => task.id), ["t1"]);
      assert.deepStrictEqual(yield* proposals.all(), []);
      assert.deepStrictEqual(yield* routingStatus, Option.some("ユーザー待ち"));
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workOutlivesTaskQuestion.purpose]: () => ({ outlives: unanswered("Refused") }),
            [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }),
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [taskDraftWriting.purpose]: () => answered({ title: "x", brief: "x", due: null }) },
        }).layer,
      ),
    ));

  it.effect(specOf(RoutingSpec, { scenario: "AI が決められなかった事実は、ユーザーが決めるまでどこにも入れない" }) + ": ほかの作業から Task を作れそうでも、決められなかった作業があれば何も作らない", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* allTasks, []);
      assert.deepStrictEqual(yield* routingStatus, Option.some("ユーザー待ち"));
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workNeedsNewActionQuestion.purpose]: (input) => ({ needsAction: (input as { work: { title: string } }).work.title === "決められない作業" ? unanswered("Refused") : probability(0.95) }),
            [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
          },
          generation: {
            [extractWorkWriting.purpose]: () => answered({ works: [{ ...work, title: "決められない作業" }, work] }),
            [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "x", due: null }),
          },
        }).layer,
      ),
    ));

  it.effect("計画のない Task には、完了条件を手で決めてあっても作業を自動では足さず、足す提案にする", () =>
    Effect.gen(function* () {
      const task = yield* existingTask;
      yield* (yield* TaskStore).save(yield* defineCompletionByHand(task, { kind: "user" }));
      yield* (yield* Router).route(yield* arrive);
      const [proposal] = yield* proposals.all();
      assert.deepStrictEqual({ kind: proposal?.kind, target: proposal?.targetTaskId, title: proposal?.title }, { kind: "既存の Task に足す", target: "t1", title: "PR #42 をレビューする" });
      assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.1) }),
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [proposalReasonWriting.purpose]: () => answered({ brief: "この Task の続きに見える" }) },
        }).layer,
      ),
    ));

  const brokenThreeTimes = (reason: "InvalidResponse" | "Request" | "Unknown" | "Network" | "RateLimit") =>
    Effect.gen(function* () {
      const item = yield* arrive;
      const statuses: Array<Option.Option<string>> = [];
      for (let i = 0; i < 3; i++) {
        yield* (yield* Router).route(item);
        statuses.push(yield* routingStatus);
      }
      return statuses;
    }).pipe(
      Effect.provide(
        layerWith({ decisions: { [factRequestsWorkQuestion.purpose]: () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: "x", reason })) } }).layer,
      ),
    );

  it.effect(specOf(RoutingSpec.route) + "：AI の応答が同じ事実で 3 回続けて読めない形で返ったら、有料の呼び出しを繰り返さないよう、決められなかったとしてユーザー待ちにする", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* brokenThreeTimes("InvalidResponse"), [Option.some("未振り分け"), Option.some("未振り分け"), Option.some("ユーザー待ち")]);
    }));

  it.effect(specOf(RoutingSpec.route) + "：AI が入力を同じ事実で 3 回続けて受け付けなかったら、同じ入力では断られ続けるので、決められなかったとしてユーザー待ちにする", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* brokenThreeTimes("Request"), [Option.some("未振り分け"), Option.some("未振り分け"), Option.some("ユーザー待ち")]);
    }));

  it.effect(specOf(RoutingSpec.route) + "：理由の分からない断り（大きすぎる など）が同じ事実で 3 回続いても、決められなかったとしてユーザー待ちにする", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* brokenThreeTimes("Unknown"), [Option.some("未振り分け"), Option.some("未振り分け"), Option.some("ユーザー待ち")]);
    }));

  it.effect("通信の失敗のように AI に届かなかっただけなら、何回続いても未振り分けのまま次にやり直す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* brokenThreeTimes("Network"), [Option.some("未振り分け"), Option.some("未振り分け"), Option.some("未振り分け")]);
    }));

  it.effect("流量の制限で断られただけなら、何回続いても未振り分けのまま次にやり直す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* brokenThreeTimes("RateLimit"), [Option.some("未振り分け"), Option.some("未振り分け"), Option.some("未振り分け")]);
    }));

  it.effect("途中で AI に届かなかったら、何も書かずに未振り分けのまま次にやり直す", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* routingStatus, Option.some("未振り分け"));
      assert.deepStrictEqual(yield* allTasks, []);
      assert.deepStrictEqual(yield* proposals.all(), []);
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workNeedsNewActionQuestion.purpose]: () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: "x", reason: "Network" })),
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
        }).layer,
      ),
    ));

  it.effect("AI に聞いているあいだに同じ Task へ入った変更と出来事は、事実を紐づけて作業を足したあとも残る", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const { layer } = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(reached, undefined);
            yield* Deferred.await(gate);
            return { belongs: probability(0.9) };
          }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }),
        [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.9, normal: 0.05, hard: 0.03, tedious: 0.02 }) }),
        [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
    });
    return Effect.gen(function* () {
      const store = yield* TaskStore;
      const task = yield* existingTask;
      let n = 0;
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => `p${++n}`);
      yield* store.save(yield* revisePlan(task, { kind: "agent" }, plan));
      const item = yield* arrive;
      const routing = yield* Effect.forkChild((yield* Router).route(item));
      yield* Deferred.await(reached);
      const latest = Option.getOrThrow(yield* store.find("t1"));
      const fact = yield* receive(latest, { kind: "agent" }, "事実", { brief: "CI が通った" }, "fact:s0");
      yield* store.save({ ...fact, sourceItemIds: ["s0"] });
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(routing);
      const saved = Option.getOrThrow(yield* store.find("t1"));
      assert.deepStrictEqual(
        {
          brief: saved.brief,
          sourceItemIds: saved.sourceItemIds,
          items: itemsOf(saved.plan!).map((entry) => [entry.definition.title, entry.addedFrom]),
          factNoted: saved.history.some((activity) => activity.cause === "fact:s0"),
          addedNoted: saved.history.some((activity) => activity.changes.some((change) => change.field === "Action Item の進み" && change.target === "s1")),
        },
        { brief: "CI が通った", sourceItemIds: ["s0", "s1"], items: [["直す", null], ["PR #42 をレビューする", "s1"]], factNoted: true, addedNoted: true },
      );
    }).pipe(Effect.provide(layer));
  });
});

const noPriority = { [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }) };
/** 完了条件が決まっている計画を持つ Task（判定 2 で「寄せ先の完了条件: 決まっている」になる） */
const plannedTask = Effect.gen(function* () {
  const task = yield* existingTask;
  let n = 0;
  const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => `p${++n}`);
  yield* (yield* TaskStore).save(yield* revisePlan(task, { kind: "agent" }, plan));
});
const nothingWritten = Effect.gen(function* () {
  const task = Option.getOrUndefined(yield* (yield* TaskStore).find("t1"));
  return { status: Option.getOrNull(yield* routingStatus), tasks: (yield* allTasks).map((t) => t.id), facts: task?.sourceItemIds ?? null, proposals: (yield* proposals.all()).length };
});

describe(specOf(RoutingSpec, { scenario: "AI が決められなかった事実は、ユーザーが決めるまでどこにも入れない" }), () => {
  it.effect("判定 1 を AI が答えなかったら、ほかの判定が決まっても、紐づけずにユーザー待ちにする", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* nothingWritten, { status: "ユーザー待ち", tasks: ["t1"], facts: [], proposals: 0 });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: unanswered("Refused") }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }),
            ...noPriority,
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [taskDraftWriting.purpose]: () => answered({ title: "x", brief: "x", due: null }) },
        }).layer,
      ),
    ));

  it.effect("作業を求めるかを AI が答えなかったら、切り出しに進まず、対象外にもせずにユーザー待ちにする", () => {
    const { decisions, layer } = layerWith({ decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: unanswered("Refused") }) } });
    return Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* nothingWritten, { status: "ユーザー待ち", tasks: [], facts: null, proposals: 0 });
      assert.deepStrictEqual(decisions.calls.map((call) => call.purpose), [factRequestsWorkQuestion.purpose]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("Task の題と今の状況を書けなかったら、外の文の題のまま Task を作らず、ユーザー待ちにする", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* nothingWritten, { status: "ユーザー待ち", tasks: [], facts: null, proposals: 0 });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }) },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [taskDraftWriting.purpose]: () => unanswered("Invalid") },
        }).layer,
      ),
    ));

  it.effect("提案の理由を書けなかったら、外の文のまま提案せず、ユーザー待ちにする", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* nothingWritten, { status: "ユーザー待ち", tasks: [], facts: null, proposals: 0 });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.6) }) },
          generation: {
            [extractWorkWriting.purpose]: () => answered({ works: [work] }),
            [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "x", due: null }),
            [proposalReasonWriting.purpose]: () => unanswered("Refused"),
          },
        }).layer,
      ),
    ));

  it.effect("足す提案の理由を書けなかったら、紐づけもせずにユーザー待ちにする", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* nothingWritten, { status: "ユーザー待ち", tasks: ["t1"], facts: [], proposals: 0 });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.1) }),
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [proposalReasonWriting.purpose]: () => unanswered("Invalid") },
        }).layer,
      ),
    ));
});

describe(specOf(RoutingSpec.route) + "（事実から計画に足す Action Item の手間）", () => {
  const addedEffort = Effect.gen(function* () {
    const saved = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
    return itemsOf(saved.plan!).find((entry) => entry.addedFrom === "s1")?.definition.effort;
  });
  const layerFor = (effort: ReturnType<typeof classified> | ReturnType<typeof unanswered>) =>
    layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }),
        [itemEffortQuestion.purpose]: () => ({ effort }),
        ...noPriority,
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
    }).layer;

  it.effect("手間は Decisions に聞いて決める", () =>
    Effect.gen(function* () {
      yield* plannedTask;
      yield* (yield* Router).route(yield* arrive);
      assert.strictEqual(yield* addedEffort, "tedious");
    }).pipe(Effect.provide(layerFor(classified({ easy: 0.05, normal: 0.05, hard: 0.1, tedious: 0.8 })))));

  it.effect("手間が決まらなければ、重いほうに倒す（すぐ済むと扱うと、優先度を低く見積もる）", () =>
    Effect.gen(function* () {
      yield* plannedTask;
      yield* (yield* Router).route(yield* arrive);
      assert.strictEqual(yield* addedEffort, "hard");
    }).pipe(Effect.provide(layerFor(unanswered("Refused")))));
});

describe(specOf(RoutingSpec.route) + "（判断表 1〜3 をアプリで通す）", () => {
  it.effect("判定 1: 関係する確率が低い Task には紐づけない", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* nothingWritten, { status: "対象外", tasks: ["t1"], facts: [], proposals: 0 });
    }).pipe(
      Effect.provide(layerWith({ decisions: { [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.1) }), [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }) } }).layer),
    ));

  it.effect("判定 2: 完了したあとも残る作業は、紐づけた Task の計画に足さず、判定 3 で新しい Task にする", () =>
    Effect.gen(function* () {
      yield* plannedTask;
      yield* (yield* Router).route(yield* arrive);
      const tasks = yield* allTasks;
      const t1 = tasks.find((task) => task.id === "t1")!;
      assert.deepStrictEqual(
        { facts: t1.sourceItemIds, added: itemsOf(t1.plan!).some((entry) => entry.addedFrom === "s1"), created: tasks.filter((task) => task.id !== "t1").map((task) => [task.title, task.sourceItemIds]) },
        { facts: ["s1"], added: false, created: [["PR #42 をレビューする", ["s1"]]] },
      );
      assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.95) }),
            [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }),
            ...noPriority,
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "頼まれた", due: null }) },
        }).layer,
      ),
    ));

  it.effect("判定 2: 完了条件が決まっていても、残るかが中間なら、自動では足さずに足す提案にする", () =>
    Effect.gen(function* () {
      yield* plannedTask;
      yield* (yield* Router).route(yield* arrive);
      const [proposal] = yield* proposals.all();
      const t1 = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      assert.deepStrictEqual(
        { kind: proposal?.kind, target: proposal?.targetTaskId, brief: proposal?.brief, added: itemsOf(t1.plan!).some((entry) => entry.addedFrom === "s1") },
        { kind: "既存の Task に足す", target: "t1", brief: "この Task の続きかもしれない", added: false },
      );
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: {
            [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
            [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
            [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.5) }),
          },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [proposalReasonWriting.purpose]: () => answered({ brief: "この Task の続きかもしれない" }) },
        }).layer,
      ),
    ));

  it.effect("判定 3: 行動が要る確率が低ければ、Task も提案も作らず、対象外にする", () =>
    Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* nothingWritten, { status: "対象外", tasks: [], facts: null, proposals: 0 });
    }).pipe(
      Effect.provide(
        layerWith({
          decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.1) }) },
          generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
        }).layer,
      ),
    ));
});

describe(specOf(RoutingSpec.route) + "（同じ件の提案があれば、そこに事実を足す）", () => {
  const seeded = (status: "提案中" | "見送った") =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const proposed = yield* propose({ id: "p0", kind: "新しい Task", title: "PR #42 をレビューする", brief: "前の理由", targetTaskId: null, sourceItemId: "s1", judgment: "前の判定" }, { kind: "agent" });
      yield* proposals.save(status === "提案中" ? proposed : yield* decline(proposed, { kind: "user" }));
    });
  const layerFor = () =>
    layerWith({
      decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.6) }) },
      generation: {
        [extractWorkWriting.purpose]: () => answered({ works: [work] }),
        [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "x", due: null }),
        [proposalReasonWriting.purpose]: () => answered({ brief: "頼まれたかもしれない" }),
      },
    }).layer;

  it.effect("同じ事実からの同じ提案が提案中なら、新しい提案は作らず、そこに事実と判定を足す", () =>
    Effect.gen(function* () {
      yield* seeded("提案中");
      yield* (yield* Router).route(yield* arrive);
      const all = yield* proposals.all();
      assert.deepStrictEqual(all.map((p) => [p.id, p.status, p.sourceItemIds, p.judgment === "前の判定"]), [["p0", "提案中", ["s1"], false]]);
    }).pipe(Effect.provide(layerFor())));

  it.effect("同じ事実からの同じ提案を見送っていたら、同じ提案をまた出さない（見送った判断を残す）", () =>
    Effect.gen(function* () {
      yield* seeded("見送った");
      yield* (yield* Router).route(yield* arrive);
      const all = yield* proposals.all();
      assert.deepStrictEqual(all.map((p) => [p.id, p.status]), [["p0", "見送った"]]);
      assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
    }).pipe(Effect.provide(layerFor())));
});


describe(specOf(RoutingSpec.route) + "（別の事実から出た提案と同じ件かを、Decisions に聞く）", () => {
  const seededFrom = (input: { kind: "新しい Task" | "既存の Task に足す"; targetTaskId: string | null; status?: "提案中" | "見送った" }) =>
    Effect.gen(function* () {
      yield* otherFact;
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const proposed = yield* propose(
        { id: "p0", kind: input.kind, title: "ログインの直し方を相談する", brief: "前の理由", targetTaskId: input.targetTaskId, sourceItemId: "s0", judgment: "前の判定", work: { title: "相談する", detail: "直してほしい" } },
        { kind: "agent" },
      );
      yield* proposals.save(input.status === "見送った" ? yield* decline(proposed, { kind: "user" }) : proposed);
    });
  const newTaskLayer = (sameCase: Parameters<typeof decisionsTest>[0][string] | undefined) =>
    layerWith({
      decisions: {
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.6) }),
        ...(sameCase === undefined ? {} : { [factSameAsProposalQuestion.purpose]: sameCase }),
      },
      generation: {
        [extractWorkWriting.purpose]: () => answered({ works: [work] }),
        [taskDraftWriting.purpose]: () => answered({ title: "PR #42 をレビューする", brief: "x", due: null }),
        [proposalReasonWriting.purpose]: () => answered({ brief: "頼まれたかもしれない" }),
      },
    });
  const shape = Effect.map(proposals.all(), (all) => all.map((p) => [p.id, p.sourceItemIds]).sort());

  it.effect("同じ件かを聞いているあいだに、その提案が見送られたら、足さずに新しい提案として並べる", () => {
    let docs: DocumentStore["Service"] | undefined;
    const { layer } = newTaskLayer(() =>
      Effect.gen(function* () {
        // AI の答えを待つあいだに、ユーザーが提案を見送った
        const store = docs!;
        const current = Option.getOrThrow(yield* proposals.find("p0").pipe(Effect.provideService(DocumentStore, store)));
        yield* proposals.save(yield* Effect.orDie(decline(current, { kind: "user" }))).pipe(Effect.provideService(DocumentStore, store));
        return { sameCase: probability(0.9) };
      }).pipe(Effect.orDie),
    );
    return Effect.gen(function* () {
      docs = yield* DocumentStore;
      yield* seededFrom({ kind: "新しい Task", targetTaskId: null });
      yield* (yield* Router).route(yield* arrive);
      const all = (yield* proposals.all()).map((p) => [p.id, p.status, p.sourceItemIds] as const);
      assert.deepStrictEqual(all.find(([id]) => id === "p0"), ["p0", "見送った", ["s0"]]);
      assert.isTrue(all.some(([id, status, facts]) => id !== "p0" && status === "提案中" && facts.includes("s1")));
    }).pipe(Effect.provide(layer));
  });

  it.effect("並べて振り分けた 2 つの事実が同じ提案に足されても、どちらの事実も残る（書き込みを 1 件ずつにする）", () =>
    Effect.gen(function* () {
      yield* seededFrom({ kind: "新しい Task", targetTaskId: null });
      const first = yield* arrive;
      const { capturedAt: _capturedAt, ...snapshot } = first.latest;
      const second = yield* capture({ id: "s2", uri: "github://me@github.com/acme/app/pull/43", url: null, stream: "通知", snapshot }, { kind: "sync" });
      yield* (yield* SourceItemStore).save(second, { accountId: "github-work", externalId: "pr43" });
      const router = yield* Router;
      yield* Effect.all([router.route(first), router.route(second)], { concurrency: "unbounded" });
      assert.deepStrictEqual(Option.map(yield* proposals.find("p0"), (p) => [...p.sourceItemIds].sort()), Option.some(["s0", "s1", "s2"]));
    }).pipe(Effect.provide(newTaskLayer(() => ({ sameCase: probability(0.9) })).layer)));

  it.effect("同じ件だと確信が高ければ、新しい提案は作らず、その提案に事実と判定の記録を足す", () => {
    const { decisions, layer } = newTaskLayer(() => ({ sameCase: probability(0.9) }));
    return Effect.gen(function* () {
      yield* seededFrom({ kind: "新しい Task", targetTaskId: null });
      yield* (yield* Router).route(yield* arrive);
      const all = yield* proposals.all();
      assert.deepStrictEqual(all.map((p) => [p.id, p.status, p.sourceItemIds]), [["p0", "提案中", ["s0", "s1"]]]);
      assert.include(all[0]?.judgment, factSameAsProposalQuestion.purpose);
      const asked = decisions.calls.find((call) => call.purpose === factSameAsProposalQuestion.purpose)?.input as {
        work: { external: unknown };
        proposal: { kind: string; facts: ReadonlyArray<{ id: string }>; external: unknown };
      };
      assert.deepStrictEqual(
        { kind: asked.proposal.kind, facts: asked.proposal.facts.map((f) => f.id), external: asked.proposal.external, work: asked.work.external },
        {
          kind: "新しい Task",
          facts: ["s0"],
          external: [
            { field: "提案の題", text: "ログインの直し方を相談する" },
            { field: "提案の今の状況", text: "前の理由" },
            { field: "提案の作業", text: "相談する" },
            { field: "提案の作業の中身", text: "直してほしい" },
            { field: "もとの事実の題", text: "ログインできない" },
          ],
          work: [{ field: "作業", text: "PR #42 をレビューする" }, { field: "作業の中身", text: "レビューを頼まれた" }],
        },
      );
      assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
    }).pipe(Effect.provide(layer));
  });

  for (const [name, answer] of [
    ["迷った（中間）", () => ({ sameCase: probability(0.6) })],
    ["低い", () => ({ sameCase: probability(0.1) })],
    ["断られた", () => ({ sameCase: unanswered("Refused") })],
    ["AI に届かなかった", () => Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: factSameAsProposalQuestion.purpose, reason: "Network" }))],
  ] as const) {
    it.effect(`同じ件かを${name}ときは、別の提案として並べる（黙ってまとめない。fail closed）`, () =>
      Effect.gen(function* () {
        yield* seededFrom({ kind: "新しい Task", targetTaskId: null });
        yield* (yield* Router).route(yield* arrive);
        assert.deepStrictEqual(yield* shape, [["p0", ["s0"]], ["x1", ["s1"]]]);
        assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
      }).pipe(Effect.provide(newTaskLayer(answer).layer)));
  }

  it.effect("同じ事実から出た同じ題の提案には、聞かずに事実を足す", () => {
    const { decisions, layer } = newTaskLayer(() => ({ sameCase: probability(0.1) }));
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      yield* proposals.save(yield* propose({ id: "p0", kind: "新しい Task", title: "PR #42 をレビューする", brief: "前の理由", targetTaskId: null, sourceItemId: "s1", judgment: "前の判定" }, { kind: "agent" }));
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* shape, [["p0", ["s1"]]]);
      assert.isFalse(decisions.calls.some((call) => call.purpose === factSameAsProposalQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("種類が違う提案には聞かない（新しい Task の提案を、足す提案にまとめない）", () => {
    const { decisions, layer } = newTaskLayer(undefined);
    return Effect.gen(function* () {
      yield* seededFrom({ kind: "既存の Task に足す", targetTaskId: "t9" });
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* shape, [["p0", ["s0"]], ["x1", ["s1"]]]);
      assert.isFalse(decisions.calls.some((call) => call.purpose === factSameAsProposalQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("見送った提案には聞かない（提案中の提案だけに足す）", () => {
    const { decisions, layer } = newTaskLayer(undefined);
    return Effect.gen(function* () {
      yield* seededFrom({ kind: "新しい Task", targetTaskId: null, status: "見送った" });
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* shape, [["p0", ["s0"]], ["x1", ["s1"]]]);
      assert.isFalse(decisions.calls.some((call) => call.purpose === factSameAsProposalQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  const addLayer = (sameCase: Parameters<typeof decisionsTest>[0][string] | undefined) =>
    layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.1) }),
        ...(sameCase === undefined ? {} : { [factSameAsProposalQuestion.purpose]: sameCase }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [proposalReasonWriting.purpose]: () => answered({ brief: "この Task の続きに見える" }) },
    });

  it.effect("寄せ先が違う足す提案には聞かない（別の Task への足す提案にまとめない）", () => {
    const { decisions, layer } = addLayer(undefined);
    return Effect.gen(function* () {
      yield* existingTask;
      yield* seededFrom({ kind: "既存の Task に足す", targetTaskId: "t9" });
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* shape, [["p0", ["s0"]], ["x1", ["s1"]]]);
      assert.isFalse(decisions.calls.some((call) => call.purpose === factSameAsProposalQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("同じ寄せ先の足す提案と同じ件だと確信が高ければ、その提案に事実を足す", () =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* seededFrom({ kind: "既存の Task に足す", targetTaskId: "t1" });
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* shape, [["p0", ["s0", "s1"]]]);
    }).pipe(Effect.provide(addLayer(() => ({ sameCase: probability(0.85) })).layer)));
});

const savedTodo = (body: string, contextMark?: "取り直す" | "取れなかった") =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T06:00:00Z").epochMilliseconds);
    const item = yield* capture(
      {
        id: "s1",
        uri: "slack://acme.slack.com/archives/C1/p1764298800000100",
        url: "https://acme.slack.com/archives/C1/p1764298800000100",
        stream: "To-do・Saved",
        snapshot: {
          title: "#経理: 請求書の件",
          author: null,
          fact: {
            trusted: [{ key: "種類", value: "Slack のメッセージ" }, { key: "状態", value: "To-do" }, { key: "あなたが残した", value: "あり" }, ...(contextMark === undefined ? [] : [{ key: "前後の会話", value: contextMark }])],
            body,
          },
          sourceUpdatedAt: "2026-11-28T03:00:00.000Z",
        },
      },
      { kind: "sync" },
    );
    yield* (yield* SourceItemStore).save(item, { accountId: "slack-work", externalId: "C1:1764298800.000100" });
    return item;
  });
const factAt = (id: string, title: string, sourceUpdatedAt: string | null) =>
  Effect.gen(function* () {
    const item = yield* capture(
      { id, uri: `gmail://me@gmail.com/thread/${id}`, url: null, stream: "受信箱", snapshot: { title, author: "carol", fact: { trusted: [{ key: "種類", value: "メール" }], body: "" }, sourceUpdatedAt } },
      { kind: "sync" },
    );
    yield* (yield* SourceItemStore).save(item, { accountId: "gmail", externalId: id });
  });

describe(specOf(RoutingSpec.route) + "（自分で To-do・Saved にした事実は、どの Task の計画にも入らなければ Task にする）", () => {
  const todoWork = { title: "請求書を送る", detail: "To-do を付けたメッセージで頼まれた", due: null };
  const draft = { title: "請求書を送る", brief: "経理から頼まれた", due: null };

  it.effect("作業を求めているか・行動が要るかを問わずに、切り出した作業から Task を作る", () => {
    const { decisions, layer } = layerWith({
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [todoWork] }), [taskDraftWriting.purpose]: () => answered(draft) },
    });
    return Effect.gen(function* () {
      yield* (yield* Router).route(yield* savedTodo("【To-do を付けたメッセージ】U2: 請求書を送ってください"));
      assert.deepStrictEqual((yield* allTasks).map((task) => task.title), ["請求書を送る"]);
      const asked = decisions.calls.map((call) => call.purpose);
      assert.isFalse(asked.includes(factRequestsWorkQuestion.purpose));
      assert.isFalse(asked.includes(workNeedsNewActionQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("作業が 1 つも切り出せず、どの Task にも紐づかなくても、その To-do を 1 つの Task にする（備忘録の To-do も Task にする）", () => {
    const { generation, layer } = layerWith({
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [] }), [taskDraftWriting.purpose]: () => answered({ title: "請求の件を思い出す", brief: "あとで見返すために残した", due: null }) },
    });
    return Effect.gen(function* () {
      yield* (yield* Router).route(yield* savedTodo(""));
      assert.deepStrictEqual((yield* allTasks).map((task) => task.title), ["請求の件を思い出す"]);
      const drafted = generation.calls.find((call) => call.purpose === taskDraftWriting.purpose)?.input as { work: { title: string } };
      assert.strictEqual(drafted.work.title, "#経理: 請求書の件");
    }).pipe(Effect.provide(layer));
  });

  it.effect("To-do を付けたメッセージの前後 1 時間に Source で作られた・変わったほかの事実を、参考として渡す（Task には紐づけない）", () => {
    const { generation, layer } = layerWith({
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [todoWork] }), [taskDraftWriting.purpose]: () => answered(draft) },
    });
    return Effect.gen(function* () {
      yield* factAt("m1", "請求書の送り先について", "2026-11-28T03:40:00.000Z");
      yield* factAt("m2", "2 時間あとのメール", "2026-11-28T05:10:00.000Z");
      yield* factAt("m3", "時刻の分からないメール", null);
      yield* (yield* Router).route(yield* savedTodo(""));
      const nearbyOf = (purpose: string) => ((generation.calls.find((call) => call.purpose === purpose)?.input as { nearby?: ReadonlyArray<{ title: string }> }).nearby ?? []).map((fact) => fact.title);
      assert.deepStrictEqual(nearbyOf(extractWorkWriting.purpose), ["請求書の送り先について"]);
      assert.deepStrictEqual(nearbyOf(taskDraftWriting.purpose), ["請求書の送り先について"]);
      assert.deepStrictEqual((yield* allTasks).map((task) => task.sourceItemIds), [["s1"]]);
    }).pipe(Effect.provide(layer));
  });
});

describe(specOf(RoutingSpec.route) + "（もう完了にした To-do・Saved と、判定に添える自分の名前）", () => {
  const completedTodo = Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T06:00:00Z").epochMilliseconds);
    const item = yield* capture(
      {
        id: "s1",
        uri: "slack://acme.slack.com/archives/C1/p1764298800000100",
        url: "https://acme.slack.com/archives/C1/p1764298800000100",
        stream: "To-do・Saved",
        snapshot: {
          title: "#pj: @alice as GM cc @kenji",
          author: null,
          fact: { trusted: [{ key: "種類", value: "Slack のメッセージ" }, { key: "状態", value: "完了にした" }, { key: "あなたが残した", value: "あり" }], body: "" },
          sourceUpdatedAt: "2026-11-28T03:00:00.000Z",
        },
      },
      { kind: "sync" },
    );
    yield* (yield* SourceItemStore).save(item, { accountId: "slack-work", externalId: "C1:1764298800.000100" });
    return item;
  });

  it.effect("もう完了にした To-do・Saved からは、新しい Task を作らない（作業も切り出さない）", () => {
    const { generation, layer } = layerWith({ generation: { [extractWorkWriting.purpose]: () => answered({ works: [{ title: "GM として対応する", detail: "", due: null }] }) } });
    return Effect.gen(function* () {
      yield* (yield* Router).route(yield* completedTodo);
      assert.deepStrictEqual(yield* allTasks, []);
      assert.isFalse(generation.calls.some((call) => call.purpose === extractWorkWriting.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("判定に渡す事実には、その事実のアカウントでの自分の名前を、アプリが書く行として添える", () => {
    const { decisions, layer } = layerWith({
      decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }) },
    });
    return Effect.gen(function* () {
      yield* (yield* Router).route(yield* arrive);
      const asked = decisions.calls.find((call) => call.purpose === factRequestsWorkQuestion.purpose)?.input as { fact: { appLines: ReadonlyArray<string> } };
      assert.include(asked.fact.appLines, "あなたの GitHub での名前: @me");
    }).pipe(Effect.provide(Layer.merge(layer, youMemory({ "github://me@github.com": ["あなたの GitHub での名前: @me"] }))));
  });
});

describe("改善の記録（ADR-0026）: 判定をやり直せるよう、AI に渡した材料と答えの写しを手元に残す", () => {
  it.effect("振り分けで AI に渡した材料と答えを、問いの版と一緒に改善の記録に書く（同じ材料は 1 つだけ持つ）", () => {
    const { layer, improvement } = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.42) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }),
      },
    });
    return Effect.gen(function* () {
      yield* existingTask;
      yield* create({ id: "t2", title: "別の Task", actor: { kind: "user" }, origin: "手で足した" }).pipe(Effect.flatMap((task) => Effect.flatMap(TaskStore, (store) => store.save(task))));
      yield* (yield* Router).route(yield* arrive);
      const kept = improvement.entries.find((entry) => entry.type === "decision-input");
      assert.isDefined(kept);
      if (kept?.type !== "decision-input") return;
      assert.strictEqual(kept.sourceItemId, "s1");
      const calls = materialsOf(kept);
      assert.deepStrictEqual(calls.map((call) => [call.purpose, call.version]), [
        [factBelongsToTaskQuestion.purpose, factBelongsToTaskQuestion.version],
        [factBelongsToTaskQuestion.purpose, factBelongsToTaskQuestion.version],
        [factRequestsWorkQuestion.purpose, factRequestsWorkQuestion.version],
      ]);
      const first = calls[0]!.input as { fact: { title: string }; task: { title: string } };
      assert.deepStrictEqual([first.fact.title, first.task.title], ["Fix login", "ログインの不具合を直す"]);
      assert.deepStrictEqual(calls[0]!.answers, { belongs: { _tag: "Answered", probabilities: { true: 0.42 } } });
      // 2 つの Task への問いには同じ事実を渡すので、事実は 1 つだけ持つ
      assert.strictEqual(kept.calls[0]!.fields["fact"], kept.calls[1]!.fields["fact"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("前の版が DB に残した写しは、振り分けを始めるときに消す", () => {
    const stores = Layer.mergeAll(DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
    return Effect.gen(function* () {
      const docs = yield* DocumentStore;
      yield* docs.put("decision-input", "s1", "{}");
      yield* docs.put("routing", "s1", "{}");
      yield* clearKeptInputsInStore;
      assert.deepStrictEqual(yield* docs.list("decision-input"), []);
      assert.strictEqual((yield* docs.list("routing")).length, 1);
    }).pipe(Effect.provide(stores));
  });
});

describe("振り分けているあいだの処理中", () => {
const gated = () => {
  const reached = Deferred.makeUnsafe<void>();
  const gate = Deferred.makeUnsafe<void>();
  return { reached, gate, hold: <A>(value: A) => Effect.gen(function* () {
    yield* Deferred.succeed(reached, undefined);
    yield* Deferred.await(gate);
    return value;
  }) };
};
const busyNow = Effect.gen(function* () {
  return Object.fromEntries(yield* (yield* TaskBusy).current);
});

  it.effect("紐づけ先が決まってから書き終えるまで、紐づけた Task を振り分け中として見せる（紐づけ先を聞いているあいだは、開いている Task すべてに聞くので見せない）", () => {
    const asking = gated();
    const extracting = gated();
    const { layer } = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => asking.hold({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }),
        [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.9, normal: 0.05, hard: 0.03, tedious: 0.02 }) }),
      },
      generation: { [extractWorkWriting.purpose]: () => extracting.hold(answered({ works: [work] })) },
    });
    return Effect.gen(function* () {
      const task = yield* existingTask;
      let n = 0;
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => `p${++n}`);
      yield* (yield* TaskStore).save(yield* revisePlan(task, { kind: "agent" }, plan));
      const routing = yield* Effect.forkChild((yield* Router).route(yield* arrive));
      yield* Deferred.await(asking.reached);
      const whileAsking = yield* busyNow;
      yield* Deferred.succeed(asking.gate, undefined);
      yield* Deferred.await(extracting.reached);
      const whileExtracting = yield* busyNow;
      yield* Deferred.succeed(extracting.gate, undefined);
      yield* Fiber.join(routing);
      assert.deepStrictEqual([whileAsking, whileExtracting, yield* busyNow], [{}, { t1: "振り分け" }, {}]);
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(TaskBusy.layer))));
  });
});


describe(specOf(RoutingSpec.route) + "（新しい Task を作れるのは、自分宛ての事実だけ）", () => {
  const someoneElsesQuestion = Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const item = yield* capture(
      {
        id: "s1",
        uri: "slack://acme.slack.com/conversations/C1/1764298800.000100",
        url: "https://acme.slack.com/archives/C1/p1764298800000100",
        stream: "メンション・DM・返信",
        snapshot: {
          title: "#pj: 水曜日リセットでしたっけ？",
          author: "bob",
          fact: { trusted: [{ key: "種類", value: "Slack の会話" }, { key: "取り込んだわけ", value: "あなたが書いたスレッドへの返信" }, { key: "名指し", value: "なし" }], body: "bob: 水曜日リセットでしたっけ？" },
          sourceUpdatedAt: null,
        },
      },
      { kind: "sync" },
    );
    yield* (yield* SourceItemStore).save(item, { accountId: "slack-work", externalId: "C1:1764298800.000100" });
    return item;
  });

  it.effect("自分宛てでない事実は、行動が要る確信が高くても、Task も提案も作らず、どの Task にも関係しなければ対象外にする（AI に作業を聞かない）", () => {
    const { decisions, generation, layer } = layerWith({
      decisions: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.95) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }) },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [taskDraftWriting.purpose]: () => answered({ title: "リセット日を答える", brief: "x", due: null }) },
    });
    return Effect.gen(function* () {
      yield* (yield* Router).route(yield* someoneElsesQuestion);
      assert.deepStrictEqual(yield* allTasks, []);
      assert.deepStrictEqual(yield* proposals.all(), []);
      assert.deepStrictEqual(yield* routingStatus, Option.some("対象外"));
      const asked = [...decisions.calls, ...generation.calls].map((call) => call.purpose);
      assert.isFalse(asked.includes(factRequestsWorkQuestion.purpose));
      assert.isFalse(asked.includes(extractWorkWriting.purpose));
      assert.isFalse(asked.includes(workNeedsNewActionQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("自分宛てでない事実も、関係する開いた Task には紐づけ、その Task の計画に足す", () => {
    const { decisions, layer } = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }),
        [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.9, normal: 0.05, hard: 0.03, tedious: 0.02 }) }),
        [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }) },
    });
    return Effect.gen(function* () {
      const store = yield* TaskStore;
      const task = yield* create({ id: "t1", title: "ログインの不具合を直す", actor: { kind: "user" }, origin: "手で足した" });
      let n = 0;
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => `p${++n}`);
      yield* store.save(yield* revisePlan(task, { kind: "agent" }, plan));
      yield* (yield* Router).route(yield* someoneElsesQuestion);
      const saved = Option.getOrThrow(yield* store.find("t1"));
      assert.deepStrictEqual(saved.sourceItemIds, ["s1"]);
      assert.isTrue(itemsOf(saved.plan!).some((entry) => entry.addedFrom === "s1"));
      assert.deepStrictEqual((yield* allTasks).map((t) => t.id), ["t1"]);
      assert.isFalse(decisions.calls.some((call) => call.purpose === workNeedsNewActionQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("自分宛てでない事実から切り出した作業がどの Task の計画にも入らなければ、Task も提案も作らない", () => {
    const { decisions, layer } = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.95) }),
        [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [taskDraftWriting.purpose]: () => answered({ title: "x", brief: "x", due: null }) },
    });
    return Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* someoneElsesQuestion);
      assert.deepStrictEqual((yield* allTasks).map((t) => t.id), ["t1"]);
      assert.deepStrictEqual(yield* proposals.all(), []);
      assert.isFalse(decisions.calls.some((call) => call.purpose === workNeedsNewActionQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });
});

describe(specOf(RoutingSpec.route) + "（紐づけた Task の計画にすでにある作業は、足す提案にも計画の追加にもしない）", () => {
  // 2026-12-01 の実データ: Epic 規模の Task を話題にした事実から計画全体ぶんの作業が切り出され、計画の写しの「足す提案」が事実ごとに約 10 件できた
  const inPlan = ["成功基準を関係者と合意する", "入稿と承認の管理画面を作る"];
  const works = [
    { title: "関係者と成功基準をすり合わせる", detail: "スレッドで成功基準を詰めようと書かれた", due: null },
    { title: "入稿・承認の管理画面を実装する", detail: "スレッドで管理画面を作り始めてと書かれた", due: null },
    { title: "来週の定例の議事録を書く", detail: "スレッドで議事録を頼まれた", due: null },
  ];
  const notInPlan = "来週の定例の議事録を書く";

  const epicTask = (completion: "未定" | "まだ") =>
    Effect.gen(function* () {
      const task = yield* existingTask;
      let n = 0;
      const { plan } = fromDrafts(
        { type: "serial", items: [...inPlan.map((title) => ({ title, effort: "normal" as const, due: null, completes: false, how: { type: "human" as const } })), { title: "配信を始める", effort: "normal" as const, due: null, completes: completion !== "未定", how: { type: "human" as const } }] },
        () => `p${++n}`,
      );
      const planned = yield* revisePlan(task, { kind: "agent" }, plan);
      // 計画を持ちながら完了条件が未定の Task は、計画を立て直した Task を未定に戻して作る。完了条件の印の付いた行があると「決まっている」として扱うので、未定のときは印を付けない
      yield* (yield* TaskStore).save(completion === "未定" ? { ...planned, completion: "未定" } : planned);
    });

  const layerFor = (alreadyPlanned: Parameters<typeof decisionsTest>[0][string]) =>
    layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workAlreadyPlannedQuestion.purpose]: alreadyPlanned,
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.1) }),
        [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.1, normal: 0.8, hard: 0.05, tedious: 0.05 }) }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works }), [proposalReasonWriting.purpose]: () => answered({ brief: "この Task の続きに見える" }) },
    }).layer;
  // 計画にある作業だけ、計画にあると確信して答える AI
  const plannedByTitle = (input: unknown) => ({ planned: probability((input as { work: { title: string } }).work.title === notInPlan ? 0.05 : 0.95) });

  it.effect("完了条件が未定の Task でも、計画にすでにある作業は足す提案にせず、計画にない作業だけを足す提案にする", () =>
    Effect.gen(function* () {
      yield* epicTask("未定");
      yield* (yield* Router).route(yield* arrive);
      const t1 = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      assert.deepStrictEqual(
        { proposals: (yield* proposals.all()).map((p) => [p.kind, p.title, p.targetTaskId]), facts: t1.sourceItemIds },
        { proposals: [["既存の Task に足す", notInPlan, "t1"]], facts: ["s1"] },
      );
      assert.deepStrictEqual(yield* routingStatus, Option.some("振り分けた"));
    }).pipe(Effect.provide(layerFor(plannedByTitle))));

  it.effect("完了条件が決まった Task には、計画にすでにある作業を重ねて足さず、計画にない作業だけを足す", () =>
    Effect.gen(function* () {
      yield* epicTask("まだ");
      yield* (yield* Router).route(yield* arrive);
      const t1 = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      assert.deepStrictEqual(
        { added: itemsOf(t1.plan!).filter((entry) => entry.addedFrom === "s1").map((entry) => entry.definition.title), items: itemsOf(t1.plan!).length, proposals: (yield* proposals.all()).length },
        { added: [notInPlan], items: inPlan.length + 2, proposals: 0 },
      );
    }).pipe(Effect.provide(layerFor(plannedByTitle))));

  it.effect("計画にあるか迷った作業は、計画にないとして扱い、黙って捨てない（足す提案にする）", () =>
    Effect.gen(function* () {
      yield* epicTask("未定");
      yield* (yield* Router).route(yield* arrive);
      // 足す提案は寄せ先ごとに 1 つの見直し案にまとめる（ADR-0028）ので、迷った作業はすべて、その項目に並ぶ
      assert.deepStrictEqual((yield* proposals.all()).map((p) => itemsOfProposal(p).map((i) => i.title)), [works.map((w) => w.title)]);
    }).pipe(Effect.provide(layerFor(() => ({ planned: probability(0.5) })))));

  it.effect("計画にあるかを AI が答えなかったら、提案も追加もせずにユーザー待ちにする（fail closed）", () =>
    Effect.gen(function* () {
      yield* epicTask("未定");
      yield* (yield* Router).route(yield* arrive);
      assert.deepStrictEqual(yield* proposals.all(), []);
      assert.deepStrictEqual(yield* routingStatus, Option.some("ユーザー待ち"));
    }).pipe(Effect.provide(layerFor(() => ({ planned: unanswered("Refused") })))));
});

describe(specOf(RoutingSpec.route) + "（前後の会話を取れていない To-do からは、中身のない Task を作らない）", () => {
  // 2026-12-01 の実データ: 会話を取れなかった To-do から「保存したメッセージを確かめて対応する」という Task ができ、関係のない会話を 10 件吸い寄せた
  const scripts = {
    decisions: { [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }) },
    generation: { [extractWorkWriting.purpose]: () => answered({ works: [] }), [taskDraftWriting.purpose]: () => answered({ title: "保存したメッセージを確かめる", brief: "中身を確認できていない", due: null }) },
  };

  it.effect("取り込みが会話を取り直している To-do は、AI に聞かずに未振り分けのまま待つ（取れてから振り分ける）", () => {
    const { decisions, generation, layer } = layerWith(scripts);
    return Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* savedTodo("", "取り直す"));
      assert.deepStrictEqual(
        { status: yield* routingStatus, tasks: (yield* allTasks).map((task) => [task.id, task.sourceItemIds]), calls: decisions.calls.length + generation.calls.length },
        { status: Option.some("未振り分け"), tasks: [["t1", []]], calls: 0 },
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("取り直しても会話を取れなかった To-do は、Task も作らず紐づけもせずに、ユーザー待ちにする（fail closed）", () => {
    const { decisions, layer } = layerWith(scripts);
    return Effect.gen(function* () {
      yield* existingTask;
      yield* (yield* Router).route(yield* savedTodo("", "取れなかった"));
      assert.deepStrictEqual(
        { status: yield* routingStatus, tasks: (yield* allTasks).map((task) => [task.id, task.sourceItemIds]), calls: decisions.calls.length },
        { status: Option.some("ユーザー待ち"), tasks: [["t1", []]], calls: 0 },
      );
    }).pipe(Effect.provide(layer));
  });
});

describe(specOf(RoutingSpec.route) + "（足す提案は、寄せ先の Task ごとに 1 つの見直し案にまとめる。ADR-0028）", () => {
  const seededAdd = (options: { removed?: ReadonlyArray<string> } = {}) =>
    Effect.gen(function* () {
      yield* existingTask;
      yield* otherFact;
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const proposed = yield* propose(
        { id: "p0", kind: "既存の Task に足す", title: "原因を調べる", brief: "前の理由", targetTaskId: "t1", sourceItemId: "s0", judgment: "前の判定", work: { title: "原因を調べる", detail: "直してほしい" } },
        { kind: "agent" },
      );
      yield* proposals.save({ ...proposed, removedWorks: (options.removed ?? []).map((title) => ({ title, detail: "" })) });
    });
  const layerFor = (planned: (titles: ReadonlyArray<string>, work: string) => number) => {
    const built = layerWith({
      decisions: {
        [factBelongsToTaskQuestion.purpose]: () => ({ belongs: probability(0.9) }),
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }),
        [workAlreadyPlannedQuestion.purpose]: (input) => {
          const { work, task } = input as { work: { title: string }; task: { plan: ReadonlyArray<{ title: string }> } };
          return { planned: probability(planned(task.plan.map((line) => line.title), work.title)) };
        },
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.1) }),
        [factSameAsProposalQuestion.purpose]: () => ({ sameCase: probability(0.1) }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [work] }), [proposalReasonWriting.purpose]: () => answered({ brief: "この Task の続きに見える" }) },
    });
    return built;
  };
  // 計画か見直し案（外した作業を含む）に同じ題があれば、計画にあると答える AI
  const byTitle = (titles: ReadonlyArray<string>, work: string) => (titles.includes(work) ? 0.95 : 0.05);

  it.effect("同じ寄せ先に提案中の足す提案があれば、新しい提案を作らずに、その見直し案の項目に作業と事実を足す（別の事実から出た提案と同じ件かは聞かない）", () => {
    const { decisions, layer } = layerFor(byTitle);
    return Effect.gen(function* () {
      yield* seededAdd();
      yield* (yield* Router).route(yield* arrive);
      const all = yield* proposals.all();
      assert.deepStrictEqual(
        all.map((p) => ({ id: p.id, facts: p.sourceItemIds, items: itemsOfProposal(p).map((i) => [i.title, i.sourceItemId]) })),
        [{ id: "p0", facts: ["s0", "s1"], items: [["原因を調べる", "s0"], ["PR #42 をレビューする", "s1"]] }],
      );
      assert.isFalse(decisions.calls.some((call) => call.purpose === factSameAsProposalQuestion.purpose));
    }).pipe(Effect.provide(layer));
  });

  it.effect("見直し案の項目と同じ作業を求める事実は、その項目の事実として足す（もとの事実が片付いても、作業を黙って消さない）", () => {
    const { layer } = layerFor(byTitle);
    return Effect.gen(function* () {
      yield* seededAdd();
      const p0 = Option.getOrThrow(yield* proposals.find("p0"));
      yield* proposals.save({ ...p0, items: [{ ...itemsOfProposal(p0)[0]!, title: "PR #42 をレビューする" }] });
      yield* (yield* Router).route(yield* arrive);
      const all = yield* proposals.all();
      assert.deepStrictEqual(all.map((p) => [p.id, p.sourceItemIds, itemsOfProposal(p).map((i) => [i.title, sourcesOf(i)])]), [["p0", ["s0", "s1"], [["PR #42 をレビューする", ["s0", "s1"]]]]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("見直し案に同じ題の項目があれば、AI が迷っても新しい項目にせず、その項目の事実として足す（決まった重複は機械的に防ぐ）", () => {
    const { layer } = layerFor(() => 0.5);
    return Effect.gen(function* () {
      yield* seededAdd();
      const p0 = Option.getOrThrow(yield* proposals.find("p0"));
      yield* proposals.save({ ...p0, items: [{ ...itemsOfProposal(p0)[0]!, title: "PR #42 をレビューする" }] });
      yield* (yield* Router).route(yield* arrive);
      const all = yield* proposals.all();
      assert.deepStrictEqual(all.map((p) => itemsOfProposal(p).map((i) => [i.title, sourcesOf(i)])), [[["PR #42 をレビューする", ["s0", "s1"]]]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("見直し案の項目や、ユーザーが外した作業と同じ作業は、項目に足さない（計画にあるかの問いに、まとめて聞く）", () => {
    const { layer } = layerFor(byTitle);
    return Effect.gen(function* () {
      yield* seededAdd({ removed: ["PR #42 をレビューする"] });
      yield* (yield* Router).route(yield* arrive);
      const all = yield* proposals.all();
      assert.deepStrictEqual(all.map((p) => [p.id, itemsOfProposal(p).map((i) => i.title)]), [["p0", ["原因を調べる"]]]);
      assert.deepStrictEqual(Option.getOrThrow(yield* (yield* TaskStore).find("t1")).sourceItemIds, ["s1"]);
    }).pipe(Effect.provide(layer));
  });
});

describe(specOf(RoutingSpec.route) + "（やらないことにした Task と同じ件の事実）", () => {
  const prFact = Effect.gen(function* () {
    const item = yield* capture(
      {
        id: "s0",
        uri: "github://me@github.com/acme/app/pull/42",
        url: "https://github.com/acme/app/pull/42",
        stream: "通知",
        snapshot: { title: "Fix login", author: "alice", fact: { trusted: [{ key: "種類", value: "PullRequest" }], body: "見てください" }, sourceUpdatedAt: null },
      },
      { kind: "sync" },
    );
    yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: "pr42" });
  });
  const declinedHolding = (facts: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      yield* prFact;
      const task = yield* create({ id: "t1", title: "PR #42 をレビューする", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s0", ...facts] });
      yield* (yield* TaskStore).save(yield* dismiss(task, { kind: "user" }, "自分で片付けた", "頼んだものはない"));
    });
  const declinedTask = declinedHolding([]);
  const reminder = (numbers: ReadonlyArray<number>, id = "s1") =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const item = yield* capture(
        {
          id,
          uri: `slack://acme.slack.com/conversations/C1/${id}`,
          url: null,
          stream: "inbox",
          snapshot: {
            title: "#dev: Pending review on acme/app · Manage reminder",
            author: "GitHub",
            fact: { trusted: [{ key: "種類", value: "メッセージ" }, { key: "取り込んだわけ", value: "あなたへのメンション" }], body: ["GitHub: Pending review on acme/app · Manage reminder", "", ...numbers.map((n) => `[#${n}] PR ${n}`)].join("\n") },
            sourceUpdatedAt: null,
          },
        },
        { kind: "sync" },
      );
      yield* (yield* SourceItemStore).save(item, { accountId: "slack-acme", externalId: `inbox:C1:${id}` });
      return item;
    });
  const review = (n: number) => ({ title: `PR #${n} をレビューする`, detail: "レビュー待ちのリマインダー", due: null });
  const scripts = (works: ReadonlyArray<ReturnType<typeof review>>) =>
    layerWith({
      decisions: {
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.99) }),
        [workOutlivesTaskQuestion.purpose]: (input) => ({ outlives: probability((input as { work: { title: string } }).work.title.includes("#42") ? 0.05 : 0.95) }),
        [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.99) }),
      },
      generation: {
        [extractWorkWriting.purpose]: () => answered({ works }),
        [taskDraftWriting.purpose]: (input) => answered({ title: (input as { work: { title: string } }).work.title, brief: "x", due: null }),
      },
    });

  it.effect("やらないことにした Task と同じ PR を指すリマインダーからは、同じ作業の Task を作らず、その Task の事実にするだけで戻さない", () => {
    const { layer } = scripts([review(42)]);
    return Effect.gen(function* () {
      yield* declinedTask;
      const before = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      const routed = yield* (yield* Router).route(yield* reminder([42]));
      const after = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      assert.deepStrictEqual(yield* allTasks, []);
      assert.deepStrictEqual({ status: after.status, facts: after.sourceItemIds, history: after.history.length }, { status: "終わった", facts: ["s0", "s1"], history: before.history.length });
      assert.deepStrictEqual({ status: routed.status, created: routed.createdTaskIds }, { status: "振り分けた", created: [] });
    }).pipe(Effect.provide(layer));
  });

  it.effect("リマインダーに並んだ別の PR の作業は、今までどおり新しい Task にする", () => {
    const { layer } = scripts([review(42), review(7)]);
    return Effect.gen(function* () {
      yield* declinedTask;
      yield* (yield* Router).route(yield* reminder([42, 7]));
      assert.deepStrictEqual((yield* allTasks).map((task) => task.title), ["PR #7 をレビューする"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("別の PR の作業については、やらないことにした Task と同じ作業かを AI に聞かない（作業の文に、一致した PR の番号が出てくるものだけ聞く）", () => {
    const { decisions, layer } = scripts([review(42), review(7), review(8)]);
    return Effect.gen(function* () {
      yield* declinedTask;
      yield* (yield* Router).route(yield* reminder([42, 7, 8]));
      const asked = decisions.calls.filter((call) => call.purpose === workOutlivesTaskQuestion.purpose).map((call) => (call.input as { work: { title: string } }).work.title);
      assert.deepStrictEqual(asked, ["PR #42 をレビューする"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("やらないことにした Task と同じ PR を指さない事実では、その Task について AI に聞かない（費用を増やさない）", () => {
    const { decisions, layer } = scripts([review(99)]);
    return Effect.gen(function* () {
      yield* declinedTask;
      yield* (yield* Router).route(yield* reminder([99]));
      assert.deepStrictEqual(decisions.calls.filter((call) => call.purpose === factBelongsToTaskQuestion.purpose || call.purpose === workOutlivesTaskQuestion.purpose), []);
      assert.deepStrictEqual((yield* allTasks).map((task) => task.title), ["PR #99 をレビューする"]);
    }).pipe(Effect.provide(layer));
  });

  const outlivesAsked = (calls: ReadonlyArray<{ purpose: string; input: unknown }>) =>
    calls.filter((call) => call.purpose === workOutlivesTaskQuestion.purpose).map((call) => (call.input as { work: { title: string } }).work.title);

  it.effect("振り分けをやり直すとき（やらないことにした Task がもう事実を持っている）も、別の PR の作業については聞かない", () => {
    const { decisions, layer } = scripts([review(42), review(7)]);
    return Effect.gen(function* () {
      yield* declinedHolding(["s1"]);
      yield* (yield* Router).route(yield* reminder([42, 7]));
      assert.deepStrictEqual(outlivesAsked(decisions.calls), ["PR #42 をレビューする"]);
      assert.deepStrictEqual((yield* allTasks).map((task) => task.title), ["PR #7 をレビューする"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("前に持たせたリマインダーに並んでいただけの別の PR は、やらないことにした Task と同じ PR とみなさない（一致を広げない）", () => {
    const { decisions, layer } = scripts([review(7)]);
    return Effect.gen(function* () {
      yield* reminder([42, 7], "s9");
      yield* declinedHolding(["s9"]);
      const item = yield* capture(
        {
          id: "s1",
          uri: "github://me@github.com/acme/app/pull/7",
          url: "https://github.com/acme/app/pull/7",
          stream: "通知",
          snapshot: { title: "Add tests", author: "bob", fact: { trusted: [{ key: "種類", value: "PullRequest" }, { key: "あなたへのレビュー依頼", value: "あり" }], body: "" }, sourceUpdatedAt: null },
        },
        { kind: "sync" },
      );
      yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: "pr7" });
      yield* (yield* Router).route(item);
      assert.deepStrictEqual(outlivesAsked(decisions.calls), []);
      assert.deepStrictEqual(Option.getOrThrow(yield* (yield* TaskStore).find("t1")).sourceItemIds, ["s0", "s9"]);
      assert.deepStrictEqual((yield* allTasks).map((task) => task.title), ["PR #7 をレビューする"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("作業の文に PR の番号がなければ（日数などの数字だけなら）、やらないことにした Task と同じ作業かを聞く", () => {
    const { decisions, layer } = layerWith({
      decisions: {
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.99) }),
        [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }),
        [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.99) }),
      },
      generation: {
        [extractWorkWriting.purpose]: () => answered({ works: [{ title: "Fix login のレビューを返す", detail: "2 days stale · Waiting on @me", due: null }] }),
        [taskDraftWriting.purpose]: () => answered({ title: "Fix login のレビューを返す", brief: "x", due: null }),
      },
    });
    return Effect.gen(function* () {
      yield* declinedTask;
      yield* (yield* Router).route(yield* reminder([42]));
      assert.deepStrictEqual(outlivesAsked(decisions.calls), ["Fix login のレビューを返す"]);
      assert.deepStrictEqual(yield* allTasks, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("AI を待つあいだにユーザーがその Task を戻していたら、書かずにユーザー待ちにする（捨てた作業がどこにも入らなくならないように）", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const { layer } = layerWith({
      decisions: {
        [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.99) }),
        [workOutlivesTaskQuestion.purpose]: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(reached, undefined);
            yield* Deferred.await(gate);
            return { outlives: probability(0.05) };
          }),
      },
      generation: { [extractWorkWriting.purpose]: () => answered({ works: [review(42)] }) },
    });
    return Effect.gen(function* () {
      yield* declinedTask;
      const store = yield* TaskStore;
      const fiber = yield* Effect.forkChild((yield* Router).route(yield* reminder([42])));
      yield* Deferred.await(reached);
      yield* store.save(yield* reopen(Option.getOrThrow(yield* store.find("t1")), { kind: "user" }, "頼んだものはない"));
      yield* Deferred.succeed(gate, undefined);
      const routed = yield* Fiber.join(fiber);
      assert.strictEqual(routed.status, "ユーザー待ち");
      assert.deepStrictEqual(Option.getOrThrow(yield* store.find("t1")).sourceItemIds, ["s0"]);
    }).pipe(Effect.provide(layer));
  });
});
