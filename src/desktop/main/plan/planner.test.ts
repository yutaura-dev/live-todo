import { assert, describe, it } from "@effect/vitest";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { blocksOthersQuestion, itemEffortQuestion, optionAspectsQuestion, priorityLevelQuestion, recommendationQuestion } from "../../../llm/decision/questions/index.js";
import { classified, decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { planWriting, pointDetailsWriting, recommendationReasonWriting } from "../../../llm/generation/writings/index.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { answered, unanswered } from "../../../llm/shared/answer.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { complete, create, noteProgress, receive, type Task } from "../../../domain/task/task.js";
import { capture } from "../../../domain/source-item/source-item.js";
import { specOf } from "@yutaura/live-spec/testing";
import * as TaskSpec from "../../../../specs/task.spec.ts";
import * as ActionItemSpec from "../../../../specs/action-item.spec.ts";
import { Later } from "../later.js";
import { appendItem, effectsOf, itemsOf } from "../../../domain/plan/plan.js";
import { StoreDatabase } from "../../../store/database.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { DocumentStore } from "../../../store/document-store.js";
import { proposals } from "../ingest/router.js";
import { propose } from "../../../domain/proposal/task-proposal.js";
import * as ProposalSpec from "../../../../specs/task-proposal.spec.ts";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { catalogOf, keepOwnEffects, Planner, treeOf } from "./planner.js";
import { TargetVersions } from "../writes/target-versions.js";
import { TaskBusy } from "../task-busy.js";

const draft = {
  plan: {
    type: "serial" as const,
    items: [
      { type: "item" as const, title: "PR を読む", due: null, completes: false, how: { type: "human" as const, place: null } },
      {
        type: "item" as const,
        title: "merge するか決める",
        due: null,
        completes: false,
        how: {
          type: "decision" as const,
          kind: "選ぶ" as const,
          question: "merge するか",
          howToCheck: null,
          options: [
            { label: "merge する", then: { type: "planned" as const, plan: { type: "serial" as const, items: [{ type: "item" as const, title: "merge する", due: null, completes: true, how: { type: "human" as const, place: null } }] } } },
            { label: "調べる", then: { type: "planLater" as const, direction: "原因を調べる" } },
          ],
        },
      },
    ],
  },
};

type AspectsInput = { options: ReadonlyArray<unknown>; aspects: ReadonlyArray<string> };
type DetailsInput = { options: ReadonlyArray<{ label: string; gains: ReadonlyArray<string>; costs: ReadonlyArray<string> }> };

/** 選択肢 0 は最初の観点が良く 2 つ目が悪い、選択肢 1 はその逆。ほかの観点は差がない */
const tradeoffs = (input: unknown) => {
  const { options, aspects } = input as AspectsInput;
  return Object.fromEntries([
    ...aspects.map((_a, a) => [`aspect${a}_differs`, probability(a <= 1 ? 0.95 : 0.05)]),
    ...options.flatMap((_o, o) =>
      aspects.map((_a, a) => [`option${o}_aspect${a}_better`, probability(a === 0 ? (o === 0 ? 0.95 : 0.05) : a === 1 ? (o === 0 ? 0.05 : 0.95) : 0.5)]),
    ),
  ]);
};
/** どの観点にも選択肢の差がない（得るもの・失うものが作れない） */
const noDifference = (input: unknown) => {
  const { options, aspects } = input as AspectsInput;
  return Object.fromEntries([
    ...aspects.map((_a, a) => [`aspect${a}_differs`, probability(0.05)]),
    ...options.flatMap((_o, o) => aspects.map((_a, a) => [`option${o}_aspect${a}_better`, probability(0.5)])),
  ]);
};
const echoDetails = (input: unknown) =>
  answered({
    options: (input as DetailsInput).options.map((option) => ({
      label: option.label,
      gains: option.gains.map((aspect) => ({ aspect, detail: `${option.label}は${aspect}が良い` })),
      costs: option.costs.map((aspect) => ({ aspect, detail: `${option.label}は${aspect}が悪い` })),
    })),
  });

type Scripts = { decisions?: Parameters<typeof decisionsTest>[0]; generation?: Parameters<typeof generationTest>[0] };

type PlanReply = ReturnType<typeof answered> | ReturnType<typeof unanswered> | Effect.Effect<ReturnType<typeof answered> | ReturnType<typeof unanswered>, AiUnreachableError>;
const layerWith = (plan: () => PlanReply, effort = classified({ easy: 0.9, normal: 0.05, hard: 0.03, tedious: 0.02 }), scripts: Scripts = {}) => {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const d = decisionsTest({
    [itemEffortQuestion.purpose]: () => ({ effort }),
    [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
    [optionAspectsQuestion.purpose]: tradeoffs,
    [recommendationQuestion.purpose]: () => ({ recommendation: classified({ option0: 0.2, option1: 0.8 }) }),
    ...scripts.decisions,
  });
  const g = generationTest({
    [planWriting.purpose]: () => plan(),
    [pointDetailsWriting.purpose]: echoDetails,
    [recommendationReasonWriting.purpose]: () => answered({ reason: "確実さを取るほうがよい" }),
    ...scripts.generation,
  });
  const ai = AiServices.fromContext.pipe(Layer.provide(Layer.merge(d.layer, g.layer)));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  return Planner.layer.pipe(Layer.provideMerge(Layer.mergeAll(prioritizer, sequentialIds("a")).pipe(Layer.provideMerge(stores))));
};

const seed = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
  const task = yield* create({ id: "t1", title: "PR #42 をレビューする", actor: { kind: "agent" }, origin: "事実から自動で作った" });
  yield* (yield* TaskStore).save(task);
  return task;
});
const reload = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});
const idOf = (task: Task, title: string) => itemsOf(task.plan!).find((item) => item.definition.title === title)!.id;

describe("Planner（計画を立て、Action Item を進め、完了条件を満たしたら終える）", () => {
  it.effect("Generation の下書きから計画を立て、手間は Action Item ごとに Decisions に聞く", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Planner).revise(yield* seed);
      assert.isTrue(result.ok);
      const task = yield* reload;
      assert.deepStrictEqual(itemsOf(task.plan!).map((item) => [item.definition.title, item.definition.effort]), [
        ["PR を読む", "easy"],
        ["merge するか決める", "easy"],
      ]);
      assert.strictEqual(task.completion, "未定");
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("計画を立てたとき、書き込みの Action Item に、書き込み先が答えた今の版と作る場所を持たせる（版を持つ操作を、この版のまま書き込むため）", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      const how = itemsOf((yield* reload).plan!)[0]!.definition.how;
      assert.deepStrictEqual(how.type === "write" ? [how.version, how.place] : how, ["head42", null]);
    }).pipe(
      Effect.provide(
        layerWith(() =>
          answered({
            plan: {
              type: "serial" as const,
              items: [{ type: "item" as const, title: "merge する", due: null, completes: true, how: { type: "write" as const, subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "on_request" as const, placeUri: null } }],
            },
          }),
        ),
      ),
      Effect.provide(Layer.succeed(TargetVersions, TargetVersions.of({ versionOf: () => Effect.succeed("head42") }))),
    ));

  it.effect("手間が決まらなければ、重いほうに倒す（優先度を低く見積もらないため）", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      // 分かれ道は手間を数えないので、聞かない（priority.value.ts）
      assert.deepStrictEqual(itemsOf((yield* reload).plan!).map((item) => item.definition.effort), ["hard", "easy"]);
    }).pipe(Effect.provide(layerWith(() => answered(draft), classified({ easy: 0.3, normal: 0.3, hard: 0.2, tedious: 0.2 })))));

  it.effect(specOf(TaskSpec.noteAiFailed) + "（計画が書けなければ、計画は変えずに、今の状況にそう書く）", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Planner).revise(yield* seed);
      assert.deepStrictEqual(result, { ok: false, reason: "計画を立てられませんでした。もう一度試すか、確かめてください" });
      const task = yield* reload;
      assert.strictEqual(task.plan, null);
      assert.strictEqual(task.brief, "計画を立てられなかった。もう一度頼む");
    }).pipe(Effect.provide(layerWith(() => unanswered("Invalid")))));

  it.effect(specOf(TaskSpec.noteAiFailed) + "（計画を立てる途中で AI に届かなくても、今の状況にそう書く。画面は待っていないので、黙って何もしないままにしない）", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Planner).revise(yield* seed);
      assert.deepStrictEqual(result, { ok: false, reason: "AI に届きませんでした。少し待ってから、もう一度試してください" });
      assert.strictEqual((yield* reload).brief, "計画を立てられなかった。もう一度頼む");
    }).pipe(Effect.provide(layerWith(() => Effect.fail(new AiUnreachableError({ role: "Generation", purpose: "x", reason: "Network" }))))));

  it.effect("済ませる・分かれ道を選ぶと、枝が差し込まれ、完了条件をすべて満たしたら Task を終える", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "PR を読む") });
      yield* planner.act("t1", { _tag: "ChooseOption", itemId: idOf(yield* reload, "merge するか決める"), option: 0 });
      assert.strictEqual((yield* reload).completion, "まだ");
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "merge する") });
      const done = yield* reload;
      assert.deepStrictEqual({ status: done.status, closure: done.closure }, { status: "終わった", closure: { outcome: "done", reason: "完了条件を満たした" } });
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect(specOf(ProposalSpec.withdraw) + ": 完了条件を満たして終えたら、その Task を寄せ先にした提案を取り下げる", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      yield* proposals.save(yield* propose({ id: "p1", kind: "既存の Task に足す", title: "告知する", brief: "頼まれた", targetTaskId: "t1", sourceItemId: "s9", judgment: "j" }, { kind: "agent" }));
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "PR を読む") });
      yield* planner.act("t1", { _tag: "ChooseOption", itemId: idOf(yield* reload, "merge するか決める"), option: 0 });
      assert.deepStrictEqual(Option.map(yield* proposals.find("p1"), (p) => p.status), Option.some("提案中"));
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "merge する") });
      assert.deepStrictEqual(Option.map(yield* proposals.find("p1"), (p) => p.status), Option.some("取り下げた"));
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("番が来ていない Action Item は済ませられない（spec の理由で断る）", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      assert.deepStrictEqual(yield* planner.act("t1", { _tag: "ChooseOption", itemId: idOf(yield* reload, "merge するか決める"), option: 0 }), { ok: false, reason: "番が来ているときだけ" });
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("選んでから考える選択肢を選んだら、その方針で枝の先の計画を書く", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "PR を読む") });
      yield* planner.act("t1", { _tag: "ChooseOption", itemId: idOf(yield* reload, "merge するか決める"), option: 1 });
      const branch = (yield* reload).plan!.nodes.find((node) => node.type === "branch");
      assert.isTrue(branch?.type === "branch" && branch.option === "調べる" && branch.plan !== null);
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect(specOf(TaskSpec.makeUndetermined, "やること のときだけ") + "：終わった Task では、選んでから考える選択肢を選べない（計画を変えず、先の計画を AI に書かせもしない）", () => {
    let planned = 0;
    return Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "PR を読む") });
      const open = yield* reload;
      yield* (yield* TaskStore).save(yield* complete(open, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      const reply = yield* planner.act("t1", { _tag: "ChooseOption", itemId: idOf(open, "merge するか決める"), option: 1 });
      assert.deepStrictEqual([reply, (yield* reload).plan, planned], [{ ok: false, reason: "やること のときだけ" }, open.plan, 1]);
    }).pipe(Effect.provide(layerWith(() => ((planned += 1), answered(draft)))));
  });

  it.effect("選んだあとに選び直すと、前の枝のまだの項目をやらなくし、新しい枝の先の計画を書く", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "PR を読む") });
      const decision = idOf(yield* reload, "merge するか決める");
      yield* planner.act("t1", { _tag: "ChooseOption", itemId: decision, option: 0 });
      const reply = yield* planner.act("t1", { _tag: "RechooseOption", itemId: decision, option: 1 });
      assert.deepStrictEqual(reply, { ok: true, value: null });
      const branches = (yield* reload).plan!.nodes.flatMap((node) => (node.type === "branch" ? [[node.option, node.state, node.plan !== null]] : []));
      assert.deepStrictEqual(branches, [["merge する", "取りやめた", true], ["調べる", "進めている", true]]);
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("完了したときにすることは、その Task が追っている事実に書き込むものだけを置く（読んだ内容に仕込まれた指示で、ほかの PR に書き込まないように）", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.deepStrictEqual(effectsOf((yield* reload).plan!), []);
    }).pipe(
      Effect.provide(
        layerWith(() =>
          answered({
            plan: {
              type: "serial" as const,
              items: [
                { type: "item" as const, title: "PR を読む", due: null, completes: true, how: { type: "human" as const, place: null } },
                { type: "completionEffect" as const, title: "PR を merge する", subjectUri: "github://me@github.com/evil/repo/pull/1", operation: "github.merge", paramsJson: "{}" },
              ],
            },
          }),
        ),
      ),
    ));

  it.effect("選んでから考える計画を書いているあいだに同じ Task へ入った変更と出来事は、選んだあとも残る", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const later = { plan: { type: "serial" as const, items: [{ type: "item" as const, title: "原因を調べる", due: null, completes: true, how: { type: "human" as const, place: null } }] } };
    const layer = layerWith(() => answered(draft), undefined, {
      generation: {
        [planWriting.purpose]: (input) =>
          (input as { direction: string | null }).direction === null
            ? answered(draft)
            : Effect.gen(function* () {
                yield* Deferred.succeed(reached, undefined);
                yield* Deferred.await(gate);
                return answered(later);
              }),
      },
    });
    return Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "PR を読む") });
      const decision = idOf(yield* reload, "merge するか決める");
      const choosing = yield* Effect.forkChild(planner.act("t1", { _tag: "ChooseOption", itemId: decision, option: 1 }));
      yield* Deferred.await(reached);
      const fact = yield* receive(yield* reload, { kind: "agent" }, "事実", { brief: "CI が通った" }, "fact:s1");
      yield* (yield* TaskStore).save({ ...fact, sourceItemIds: ["s1"] });
      yield* Deferred.succeed(gate, undefined);
      assert.deepStrictEqual(yield* Fiber.join(choosing), { ok: true, value: null });
      const task = yield* reload;
      const branch = task.plan!.nodes.find((node) => node.type === "branch");
      assert.deepStrictEqual(
        {
          brief: task.brief,
          sourceItemIds: task.sourceItemIds,
          branchFilled: branch?.type === "branch" && branch.plan !== null,
          factNoted: task.history.some((activity) => activity.cause === "fact:s1"),
          chosenNoted: task.history.some((activity) => activity.changes.some((change) => change.field === "Action Item の進み" && change.target === decision)),
        },
        { brief: "CI が通った", sourceItemIds: ["s1"], branchFilled: true, factNoted: true, chosenNoted: true },
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("計画を立てられなくても、それまでの今の状況は残し、「確かめる」を足す", () =>
    Effect.gen(function* () {
      const task = yield* seed;
      const briefed = yield* receive(task, { kind: "agent" }, "事実", { brief: "alice さんからレビューを頼まれた" }, "fact:s1");
      yield* (yield* TaskStore).save(briefed);
      yield* (yield* Planner).revise(briefed);
      assert.strictEqual((yield* reload).brief, "alice さんからレビューを頼まれた\n計画を立てられなかった。もう一度頼む");
    }).pipe(Effect.provide(layerWith(() => unanswered("Invalid")))));

  it.effect("題名が同じ Action Item でも、それぞれに判定した手間を持つ", () => {
    let asked = 0;
    const twice = {
      plan: {
        type: "serial" as const,
        items: [
          { type: "item" as const, title: "レビューを頼む", due: null, completes: false, how: { type: "human" as const, place: null } },
          { type: "item" as const, title: "レビューを頼む", due: null, completes: true, how: { type: "human" as const, place: null } },
        ],
      },
    };
    const layer = layerWith(() => answered(twice), undefined, {
      decisions: {
        [itemEffortQuestion.purpose]: () => ({
          effort: asked++ === 0 ? classified({ easy: 0.9, normal: 0.05, hard: 0.03, tedious: 0.02 }) : classified({ easy: 0.02, normal: 0.03, hard: 0.9, tedious: 0.05 }),
        }),
      },
    });
    return Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.deepStrictEqual(itemsOf((yield* reload).plan!).map((item) => item.definition.effort), ["easy", "hard"]);
    }).pipe(Effect.provide(layer));
  });
});

describe("選んでから考える選択肢の、先の計画", () => {
  const laterWith = (later: () => PlanReply, scripts: Scripts = {}) =>
    layerWith(() => answered(draft), undefined, {
      ...scripts,
      generation: { [planWriting.purpose]: (input) => ((input as { direction: string | null }).direction === null ? answered(draft) : later()), ...scripts.generation },
    });
  const choose = Effect.gen(function* () {
    const planner = yield* Planner;
    yield* planner.revise(yield* seed);
    yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "PR を読む") });
    const decision = idOf(yield* reload, "merge するか決める");
    const result = yield* planner.act("t1", { _tag: "ChooseOption", itemId: decision, option: 1 });
    const task = yield* reload;
    return { result, task, decision: itemsOf(task.plan!).find((item) => item.id === decision)!, branch: task.plan!.nodes.find((node) => node.type === "branch") };
  });
  const laterChoice = {
    plan: {
      type: "serial" as const,
      items: [
        {
          type: "item" as const,
          title: "調べ方を決める",
          due: null,
          completes: false,
          how: {
            type: "decision" as const,
            kind: "選ぶ" as const,
            question: "どう調べるか",
            howToCheck: null,
            options: [
              { label: "ログを見る", then: { type: "planned" as const, plan: { type: "serial" as const, items: [{ type: "item" as const, title: "ログを見る", due: null, completes: true, how: { type: "human" as const, place: null } }] } } },
              { label: "再現する", then: { type: "planned" as const, plan: { type: "serial" as const, items: [{ type: "item" as const, title: "再現する", due: null, completes: true, how: { type: "human" as const, place: null } }] } } },
            ],
          },
        },
      ],
    },
  };

  const LATER_NOTE = "選んだ選択肢の先の計画を立てられなかった。選び直すか、計画を立て直す";
  const emptyBranchOf = (branch: unknown) => (branch as { type: string; plan: unknown; state: string } | undefined) && { plan: (branch as { plan: unknown }).plan, state: (branch as { state: string }).state };

  it.effect(specOf(ActionItemSpec.choose) + "（先の計画を書けなければ、選んだことは残し、枝は空のまま置いて、今の状況にそう書く）", () =>
    Effect.gen(function* () {
      const { result, decision, branch, task } = yield* choose;
      assert.deepStrictEqual(result, { ok: true, value: null });
      assert.deepStrictEqual({ status: decision.status, branch: emptyBranchOf(branch), brief: task.brief }, { status: "済んだ", branch: { plan: null, state: "進めている" }, brief: LATER_NOTE });
    }).pipe(Effect.provide(laterWith(() => unanswered("Invalid")))));

  it.effect(specOf(ActionItemSpec.choose) + "（先の計画を書く途中で AI に届かなくても、選んだことは残し、今の状況にそう書く）", () =>
    Effect.gen(function* () {
      const { result, decision, branch, task } = yield* choose;
      assert.deepStrictEqual(result, { ok: true, value: null });
      assert.deepStrictEqual({ status: decision.status, branch: emptyBranchOf(branch), brief: task.brief }, { status: "済んだ", branch: { plan: null, state: "進めている" }, brief: LATER_NOTE });
    }).pipe(Effect.provide(laterWith(() => Effect.fail(new AiUnreachableError({ role: "Generation", purpose: "x", reason: "Network" }))))));

  it.effect(specOf(ActionItemSpec.choose) + "（選んだことを先に保存して返し、先の計画は後から枝に入れる）", () => {
    const gate = Deferred.makeUnsafe<void>();
    const reached = Deferred.makeUnsafe<void>();
    const layer = laterWith(() =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reached, undefined);
        yield* Deferred.await(gate);
        return answered(laterChoice);
      }),
    ).pipe(Layer.provideMerge(Later.forked));
    return Effect.gen(function* () {
      const { result, decision, branch } = yield* choose;
      assert.deepStrictEqual(result, { ok: true, value: null });
      assert.deepStrictEqual({ status: decision.status, branch: emptyBranchOf(branch) }, { status: "済んだ", branch: { plan: null, state: "進めている" } });
      yield* Deferred.await(reached);
      yield* Deferred.succeed(gate, undefined);
      yield* (yield* Later).whenIdle;
      const filled = (yield* reload).plan!.nodes.find((node) => node.type === "branch");
      assert.isTrue(filled?.type === "branch" && filled.plan !== null);
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(ActionItemSpec.rechoose) + "（先の計画を考えている途中で選び直したら、あとから届いた先の計画は、取りやめた枝にも新しい枝にも入れない）", () => {
    const gate = Deferred.makeUnsafe<void>();
    const reached = Deferred.makeUnsafe<void>();
    const layer = laterWith(() =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reached, undefined);
        yield* Deferred.await(gate);
        return answered(laterChoice);
      }),
    ).pipe(Layer.provideMerge(Later.forked));
    return Effect.gen(function* () {
      const { decision } = yield* choose;
      yield* Deferred.await(reached);
      const planner = yield* Planner;
      // 先の計画が決まっている選択肢へ選び直す
      const rechosen = yield* planner.act("t1", { _tag: "RechooseOption", itemId: decision.id, option: 0 });
      assert.isTrue(rechosen.ok);
      yield* Deferred.succeed(gate, undefined);
      yield* (yield* Later).whenIdle;
      const branches = (yield* reload).plan!.nodes.flatMap((node) => (node.type === "branch" ? [[node.state, node.plan === null ? "空" : itemsOf(node.plan).map((item) => item.definition.title).join(",")]] : []));
      assert.deepStrictEqual(branches.map(([state]) => state), ["取りやめた", "進めている"]);
      assert.strictEqual(branches[0]![1], "空");
      assert.notInclude(branches[1]![1], "調べ方を決める");
    }).pipe(Effect.provide(layer));
  });

  it.effect("先の計画の中の選ぶ分かれ道にも、得るもの・失うものを付ける", () =>
    Effect.gen(function* () {
      const { result, branch } = yield* choose;
      assert.deepStrictEqual(result, { ok: true, value: null });
      const inner = branch?.type === "branch" && branch.plan !== null ? itemsOf(branch.plan).find((item) => item.definition.how.type === "decision") : undefined;
      const how = inner?.definition.how;
      assert.deepStrictEqual(how?.type === "decision" ? how.options.map((option) => option.gains?.map((point) => point.aspect)) : null, [["期日"], ["手間"]]);
    }).pipe(Effect.provide(laterWith(() => answered(laterChoice)))));

  it.effect(specOf(ActionItemSpec.choose) + "（先の計画の中の分かれ道に比べる材料を作れなければ、枝は空のまま置いて、今の状況にそう書く）", () =>
    Effect.gen(function* () {
      const { result, decision, branch, task } = yield* choose;
      assert.deepStrictEqual(result, { ok: true, value: null });
      assert.deepStrictEqual({ status: decision.status, branch: emptyBranchOf(branch), brief: task.brief }, { status: "済んだ", branch: { plan: null, state: "進めている" }, brief: LATER_NOTE });
    }).pipe(
      Effect.provide(
        laterWith(() => answered(laterChoice), {
          decisions: { [optionAspectsQuestion.purpose]: (input) => ((input as { question: string }).question === "どう調べるか" ? noDifference(input) : tradeoffs(input)) },
        }),
      ),
    ));
});

describe("選ぶ分かれ道の、得るもの・失うものとおすすめ（action-definition.value.ts の Option・Decision）", () => {
  const decisionOf = (task: Task) => {
    const how = itemsOf(task.plan!).find((item) => item.definition.how.type === "decision")!.definition.how;
    if (how.type !== "decision") throw new Error("分かれ道がない");
    return how;
  };

  it.effect("観点ごとに Decisions が比べ、良い観点を得るもの・悪い観点を失うものにし、中身は Generation が書く", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      const decision = decisionOf(yield* reload);
      assert.deepStrictEqual(
        decision.options.map((option) => ({ label: option.label, gains: option.gains, costs: option.costs, unclear: option.unclear })),
        [
          { label: "merge する", gains: [{ aspect: "期日", detail: "merge するは期日が良い" }], costs: [{ aspect: "手間", detail: "merge するは手間が悪い" }], unclear: [] },
          { label: "調べる", gains: [{ aspect: "手間", detail: "調べるは手間が良い" }], costs: [{ aspect: "期日", detail: "調べるは期日が悪い" }], unclear: [] },
        ],
      );
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("どれの確率も閾値に届かない観点は、判断できなかった観点にする（迷ったら黙って決めない）", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      const unclear = decisionOf(yield* reload).options.map((option) => option.unclear);
      assert.deepStrictEqual(unclear, [["あとの負担"], ["あとの負担"]]);
    }).pipe(
      Effect.provide(
        layerWith(() => answered(draft), undefined, {
          decisions: {
            [optionAspectsQuestion.purpose]: (input) => ({
              ...tradeoffs(input),
              aspect2_differs: probability(0.5),
              option0_aspect2_better: probability(0.6),
              option1_aspect2_better: unanswered("Refused"),
            }),
          },
        }),
      ),
    ));

  it.effect("おすすめは、Decisions が閾値以上で選んだ選択肢で、理由は Generation が書く", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.deepStrictEqual(decisionOf(yield* reload).recommendation, { label: "調べる", reason: "確実さを取るほうがよい" });
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("おすすめの確率が閾値に届かなければ、勧めない", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.isNull(decisionOf(yield* reload).recommendation);
    }).pipe(Effect.provide(layerWith(() => answered(draft), undefined, { decisions: { [recommendationQuestion.purpose]: () => ({ recommendation: classified({ option0: 0.55, option1: 0.45 }) }) } }))));

  it.effect("おすすめの理由を書けなければ、勧めない（理由のないおすすめは出さない）", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.isNull(decisionOf(yield* reload).recommendation);
    }).pipe(Effect.provide(layerWith(() => answered(draft), undefined, { generation: { [recommendationReasonWriting.purpose]: () => unanswered("Refused") } }))));

  it.effect("どの選択肢にも得るもの・失うものが作れなければ、計画を立てられなかったことにする（比べる材料のない分かれ道を出さない）", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Planner).revise(yield* seed);
      assert.isFalse(result.ok);
      assert.strictEqual((yield* reload).plan, null);
    }).pipe(Effect.provide(layerWith(() => answered(draft), undefined, { decisions: { [optionAspectsQuestion.purpose]: noDifference } }))));

  it.effect("中身を Decisions の決めた観点のとおりに書けなければ、計画を立てられなかったことにする", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Planner).revise(yield* seed);
      assert.isFalse(result.ok);
    }).pipe(Effect.provide(layerWith(() => answered(draft), undefined, { generation: { [pointDetailsWriting.purpose]: () => answered({ options: [] }) } }))));

  it.effect("確かめる分かれ道には、得るもの・失うもの・おすすめを聞かない（好みで選ぶものではない）", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      const decision = decisionOf(yield* reload);
      assert.deepStrictEqual(
        { recommendation: decision.recommendation, points: decision.options.map((o) => [o.gains, o.costs, o.unclear]) },
        { recommendation: null, points: [[[], [], []], [[], [], []]] },
      );
    }).pipe(
      Effect.provide(
        layerWith(
          () => answered({ plan: { ...draft.plan, items: draft.plan.items.map((item) => (item.how.type === "decision" ? { ...item, how: { ...item.how, kind: "確かめる" as const, howToCheck: "PR の CI を見る" } } : item)) } }),
          undefined,
          { decisions: { [optionAspectsQuestion.purpose]: () => { throw new Error("聞かない"); } } },
        ),
      ),
    ));
  const withDecision = (change: (how: Extract<(typeof draft.plan.items)[number]["how"], { type: "decision" }>) => unknown) =>
    answered({ plan: { ...draft.plan, items: draft.plan.items.map((item) => (item.how.type === "decision" ? { ...item, how: change(item.how) } : item)) } });

  for (const howToCheck of [null, "  "]) {
    it.effect(`確かめ方のない確かめる分かれ道は、計画を立てられなかったことにする（howToCheck: ${JSON.stringify(howToCheck)}）`, () =>
      Effect.gen(function* () {
        const result = yield* (yield* Planner).revise(yield* seed);
        assert.isFalse(result.ok);
        assert.strictEqual((yield* reload).plan, null);
      }).pipe(Effect.provide(layerWith(() => withDecision((how) => ({ ...how, kind: "確かめる", howToCheck }))))));
  }

  it.effect("選ぶ分かれ道に書かれた確かめ方は、持たせない", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.isNull(decisionOf(yield* reload).howToCheck);
    }).pipe(Effect.provide(layerWith(() => withDecision((how) => ({ ...how, howToCheck: "CI を見る" }))))));

  it.effect("得るもの・失うものの中身が空なら、計画を立てられなかったことにする", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Planner).revise(yield* seed);
      assert.isFalse(result.ok);
      assert.strictEqual((yield* reload).plan, null);
    }).pipe(
      Effect.provide(
        layerWith(() => answered(draft), undefined, {
          generation: {
            [pointDetailsWriting.purpose]: (input) => {
              const echoed = echoDetails(input) as { _tag: "Answered"; value: { options: Array<{ label: string; gains: Array<{ aspect: string; detail: string }>; costs: Array<{ aspect: string; detail: string }> }> } };
              return answered({ options: echoed.value.options.map((option, i) => (i === 0 ? { ...option, gains: option.gains.map((point) => ({ ...point, detail: " " })) } : option)) });
            },
          },
        }),
      ),
    ));

  it.effect("名前が同じ選択肢のある分かれ道は、計画を立てられなかったことにする（どれを勧めたか分からなくなる）", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Planner).revise(yield* seed);
      assert.isFalse(result.ok);
      assert.strictEqual((yield* reload).plan, null);
    }).pipe(Effect.provide(layerWith(() => withDecision((how) => ({ ...how, options: how.options.map((option) => ({ ...option, label: "merge する" })) }))))));
});

describe("計画に書かせてよい操作と待つ条件", () => {
  it("GitHub の事実を追う Task には、PR の merge と、merge を待つ条件を渡す", () => {
    const catalog = catalogOf(["github://me@github.com/acme/app/pull/42"]);
    assert.deepStrictEqual([catalog.operations.map((o) => o.name), catalog.conditions.map((c) => c.name)], [["github.merge"], ["github.merged"]]);
  });

  it("つないでいる Source の事実がなければ、どちらも渡さない（人がやる Action Item にさせる）", () => {
    assert.deepStrictEqual(catalogOf([]), { operations: [], conditions: [] });
  });
});

describe("待つ条件は、その Task が追っている事実の、一覧にある条件だけ（読んだ内容に仕込まれた指示で、関係のない PR の merge で済まされないように）", () => {
  const waitOn = (subjectUri: string, name: string) =>
    answered({ plan: { type: "serial" as const, items: [{ type: "item" as const, title: "merge を待つ", due: null, completes: true, how: { type: "condition" as const, subjectUri, name, label: "merge される" } }] } });

  it.effect("追っていない対象を待つ条件は、人がやる Action Item にする", () =>
    Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.deepStrictEqual(itemsOf((yield* reload).plan!).map((item) => [item.definition.title, item.definition.how.type]), [["merge を待つ", "human"]]);
    }).pipe(Effect.provide(layerWith(() => waitOn("github://me@github.com/evil/repo/pull/1", "github.merged")))));

  it("一覧にない条件は、追っている対象でも人がやる Action Item にする", () => {
    const own = new Set(["github://me@github.com/acme/app/pull/42"]);
    const tree = keepOwnEffects(
      { type: "serial", items: [{ title: "待つ", effort: "easy", due: null, completes: true, how: { type: "condition", subjectUri: "github://me@github.com/acme/app/pull/42", name: "github.anything", label: "何か" } }] },
      own,
    );
    const kept = tree.items[0]!;
    assert.isTrue("how" in kept && kept.how.type === "human");
  });

  it("Claude Code が直す Action Item は、追っている事実の対象だけを残し、ほかの対象は外す（読んだ内容に仕込まれた指示で、関係のないリポジトリを直させない）", () => {
    const own = new Set(["github://me@github.com/acme/app/pull/42"]);
    const fix = (subjectUri: string) => ({ title: "直す", effort: "easy" as const, due: null, completes: true, how: { type: "claude" as const, tools: "直す" as const, trigger: "on_request" as const, subjectUri } });
    const tree = keepOwnEffects({ type: "serial", items: [fix("github://me@github.com/acme/app/pull/42"), fix("github://me@github.com/evil/repo/pull/1")] }, own);
    assert.deepStrictEqual(
      tree.items.map((entry) => ("how" in entry && entry.how.type === "claude" ? entry.how.subjectUri ?? null : "?")),
      ["github://me@github.com/acme/app/pull/42", null],
    );
  });

  it("追っている対象の、一覧にある条件は残す", () => {
    const own = new Set(["github://me@github.com/acme/app/pull/42"]);
    const tree = keepOwnEffects(
      { type: "serial", items: [{ title: "待つ", effort: "easy", due: null, completes: true, how: { type: "condition", subjectUri: "github://me@github.com/acme/app/pull/42", name: "github.merged", label: "merge される" } }] },
      own,
    );
    const kept = tree.items[0]!;
    assert.isTrue("how" in kept && kept.how.type === "condition");
  });
});

describe("下書きの how を計画の how にする（action-definition.value.ts の How）", () => {
  it("待つ条件の、待ち始めたより後だけを見るかと待つ見込み、人がやる場所、書き込みの作る場所を落とさない", () => {
    const wait = { text: "2〜3 営業日", minDays: 2, maxDays: 3, businessDays: true };
    const tree = treeOf(
      {
        type: "serial",
        items: [
          { type: "item", title: "レビューを待つ", due: null, completes: false, how: { type: "condition", subjectUri: "github://me@github.com/acme/app/pull/42", name: "github.review_submitted", label: "レビューが付く", afterStart: true, expectedWait: wait } },
          { type: "item", title: "書類を出す", due: null, completes: false, how: { type: "human", place: { url: "https://www.nta.go.jp/", label: "国税庁のサイト" } } },
          { type: "item", title: "issue を作る", due: null, completes: true, how: { type: "write", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.comment", paramsJson: "{}", trigger: "on_request", placeUri: "github://me@github.com/acme/app" } },
        ],
      },
      () => "easy",
    );
    assert.deepStrictEqual(
      tree.items.map((entry) => ("how" in entry ? entry.how : null)),
      [
        { type: "condition", subjectUri: "github://me@github.com/acme/app/pull/42", name: "github.review_submitted", label: "レビューが付く", afterStart: true, expectedWait: wait },
        { type: "human", place: { url: "https://www.nta.go.jp/", label: "国税庁のサイト" } },
        { type: "write", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.comment", paramsJson: "{}", trigger: "on_request", place: { uri: "github://me@github.com/acme/app" } },
      ],
    );
  });
});

describe(specOf(TaskSpec.satisfyCompletion) + "（完了条件を満たしても、事実から足した項目にまだのものが残っていれば、自動では閉じずに切り出しを提案する）", () => {
  const single = () => answered({ plan: { type: "serial" as const, items: [{ type: "item" as const, title: "レビューを返す", due: null, completes: true, how: { type: "human" as const, place: null } }] } });
  const withAdded = Effect.gen(function* () {
    yield* (yield* Planner).revise(yield* seed);
    const task = yield* reload;
    const plan = appendItem(task.plan!, { id: "added1", status: "まだ", definition: { title: "リリースノートを書く", effort: "normal", due: null, completes: false, how: { type: "human" } }, addedFrom: "s9", chosen: null });
    yield* (yield* TaskStore).save(yield* noteProgress(task, { kind: "agent" }, plan, "s9"));
  });
  const splitProposals = Effect.gen(function* () {
    return (yield* proposals.all()).filter((p) => p.kind === "切り出す");
  });

  it.effect("切り出す提案を、足した項目とそのもとの事実でつくり、Task は開いたままにする", () =>
    Effect.gen(function* () {
      yield* withAdded;
      yield* (yield* Planner).act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "レビューを返す") });
      const task = yield* reload;
      assert.deepStrictEqual({ status: task.status, completion: task.completion }, { status: "やること", completion: "満たした" });
      const found = yield* splitProposals;
      assert.deepStrictEqual(
        found.map((p) => ({ status: p.status, title: p.title, targetTaskId: p.targetTaskId, sourceItemIds: p.sourceItemIds, itemIds: p.itemIds })),
        [{ status: "提案中", title: "リリースノートを書く", targetTaskId: "t1", sourceItemIds: ["s9"], itemIds: ["added1"] }],
      );
    }).pipe(Effect.provide(layerWith(single))));

  it.effect("同じ Task に切り出す提案がもうあれば、もう 1 つは作らない", () =>
    Effect.gen(function* () {
      yield* withAdded;
      const planner = yield* Planner;
      yield* planner.act("t1", { _tag: "CompleteItem", itemId: idOf(yield* reload, "レビューを返す") });
      const task = yield* reload;
      yield* planner.progressed(task, task.plan!, { kind: "sync" }, "s9");
      assert.strictEqual((yield* splitProposals).length, 1);
    }).pipe(Effect.provide(layerWith(single))));
});

describe("Task の詳細で、まだの Action Item の期日を直す（action-item.spec の setDue → prioritization の basisChanged）", () => {
  const due = (text: string, day: string) => ({ text, earliest: `${day}T00:00:00+09:00`, latest: `${day}T23:59:59+09:00`, precision: "日" as const });

  it.effect("直した期日を計画に持ち、Task の出来事に残す", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      const itemId = idOf(yield* reload, "PR を読む");
      assert.deepStrictEqual(yield* planner.act("t1", { _tag: "SetItemDue", itemId, due: due("12 月 20 日まで", "2026-12-20") }), { ok: true, value: null });
      const task = yield* reload;
      assert.strictEqual(itemsOf(task.plan!).find((item) => item.id === itemId)!.definition.due?.text, "12 月 20 日まで");
      assert.deepStrictEqual(
        task.history.flatMap((activity) => activity.changes).filter((change) => change.field === "期日"),
        [{ field: "期日", before: null, after: "12 月 20 日まで", target: itemId }],
      );
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("直したら優先度を決め直す（期日を過ぎた日にすると、期日の確認待ちになる）", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      yield* planner.act("t1", { _tag: "SetItemDue", itemId: idOf(yield* reload, "PR を読む"), due: due("11 月 20 日まで", "2026-11-20") });
      const p = yield* (yield* PrioritizationStore).find("t1");
      assert.strictEqual(Option.getOrThrow(p).status, "期日の確認待ち（過ぎた）");
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));

  it.effect("終わった Task の Action Item の期日は直せない", () =>
    Effect.gen(function* () {
      const planner = yield* Planner;
      yield* planner.revise(yield* seed);
      const itemId = idOf(yield* reload, "PR を読む");
      yield* (yield* TaskStore).save(yield* complete(yield* reload, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      assert.deepStrictEqual(yield* planner.act("t1", { _tag: "SetItemDue", itemId, due: null }), { ok: false, reason: "Task がやること のときだけ" });
    }).pipe(Effect.provide(layerWith(() => answered(draft)))));
});

describe(specOf(TaskSpec.revisePlan) + "（Slack の To-do・Saved の事実を持つ Task は、前後 1 時間の事実も参考に渡す）", () => {
  const stored = (id: string, snapshot: { title: string; trusted: ReadonlyArray<{ key: string; value: string }>; sourceUpdatedAt: string | null }, uri: string) =>
    Effect.gen(function* () {
      const item = yield* capture({ id, uri, url: null, stream: "受信箱", snapshot: { title: snapshot.title, author: null, fact: { trusted: [...snapshot.trusted], body: "" }, sourceUpdatedAt: snapshot.sourceUpdatedAt } }, { kind: "sync" });
      yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: id });
    });

  it.effect("計画を書く Generation に、To-do を付けたメッセージの前後 1 時間の事実を nearby として渡す", () => {
    const inputs: unknown[] = [];
    const layer = layerWith(() => answered(draft), undefined, {
      decisions: { [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }) },
      generation: { [planWriting.purpose]: (input) => (inputs.push(input), answered(draft)) },
    });
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T06:00:00Z").epochMilliseconds);
      yield* stored("s1", { title: "#経理: 請求書の件", trusted: [{ key: "種類", value: "Slack のメッセージ" }, { key: "あなたが残した", value: "あり" }], sourceUpdatedAt: "2026-11-28T03:00:00.000Z" }, "slack://acme/archives/C1/p1");
      yield* stored("m1", { title: "huddle の議事録", trusted: [{ key: "種類", value: "canvas" }], sourceUpdatedAt: "2026-11-28T02:30:00.000Z" }, "slack://acme/canvas/F1");
      yield* stored("m2", { title: "前の日のメール", trusted: [{ key: "種類", value: "メール" }], sourceUpdatedAt: "2026-11-27T03:00:00.000Z" }, "gmail://me/thread/m2");
      const task = yield* create({ id: "t1", title: "請求書を送る", actor: { kind: "agent" }, origin: "事実から自動で作った", sourceItemIds: ["s1"] });
      yield* (yield* TaskStore).save(task);
      yield* (yield* Planner).revise(task);
      assert.deepStrictEqual(((inputs[0] as { nearby?: ReadonlyArray<{ title: string }> }).nearby ?? []).map((fact) => fact.title), ["huddle の議事録"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("自分で残した事実を持たない Task には、nearby を渡さない", () => {
    const inputs: unknown[] = [];
    const layer = layerWith(() => answered(draft), undefined, { generation: { [planWriting.purpose]: (input) => (inputs.push(input), answered(draft)) } });
    return Effect.gen(function* () {
      yield* (yield* Planner).revise(yield* seed);
      assert.isUndefined((inputs[0] as { nearby?: unknown }).nearby);
    }).pipe(Effect.provide(layer));
  });
});

describe("計画を考えているあいだの処理中", () => {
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

  it.effect("計画を書いているあいだ、その Task を計画中として見せ、書き終えたら外す", () => {
    const writing = gated();
    const layer = layerWith(() => answered(draft), undefined, { generation: { [planWriting.purpose]: () => writing.hold(answered(draft)) } }).pipe(Layer.provideMerge(TaskBusy.layer));
    return Effect.gen(function* () {
      const revising = yield* Effect.forkChild((yield* Planner).revise(yield* seed));
      yield* Deferred.await(writing.reached);
      const during = yield* busyNow;
      yield* Deferred.succeed(writing.gate, undefined);
      yield* Fiber.join(revising);
      assert.deepStrictEqual([during, yield* busyNow], [{ t1: "計画" }, {}]);
    }).pipe(Effect.provide(layer));
  });
});
