import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import * as RoutingSpec from "../../../../specs/routing.spec.ts";
import * as TaskSpec from "../../../../specs/task.spec.ts";
import * as ProposalSpec from "../../../../specs/task-proposal.spec.ts";
import {
  arrivalImpactQuestion,
  blocksOthersQuestion,
  factRequestsWorkQuestion,
  itemEffortQuestion,
  priorityLevelQuestion,
  workNeedsNewActionQuestion,
  workOutlivesTaskQuestion,
} from "../../../llm/decision/questions/index.js";
import { classified, decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { planWriting, rewriteTaskWriting } from "../../../llm/generation/writings/index.js";
import { generationTest } from "../../../llm/generation/test-double.js";
import { answered, unanswered } from "../../../llm/shared/answer.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { capture, remove, restore, update } from "../../../domain/source-item/source-item.js";
import { route, startRouting } from "../../../domain/routing/routing.js";
import { fromDrafts, itemsOf } from "../../../domain/plan/plan.js";
import { addItem, decline, itemsOf as itemsOfProposal, propose } from "../../../domain/proposal/task-proposal.js";
import { complete, create, dismiss, revisePlan, type Task } from "../../../domain/task/task.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Planner } from "../plan/planner.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { Receiver } from "./receiver.js";
import { TaskBusy } from "../task-busy.js";
import { proposals, routings } from "./router.js";

type Impact = { stateChanges: ReturnType<typeof probability> | ReturnType<typeof unanswered>; needsRewrite: ReturnType<typeof probability> | ReturnType<typeof unanswered> };
type Scripts = {
  impact?: (input: unknown) => Impact | Effect.Effect<Impact, AiUnreachableError>;
  rewrite?: () => ReturnType<typeof answered> | ReturnType<typeof unanswered>;
  extra?: Parameters<typeof decisionsTest>[0];
  plan?: () => ReturnType<typeof answered> | ReturnType<typeof unanswered>;
};
const layerWith = (scripts: Scripts) => {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const d = decisionsTest({
    [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }),
    ...(scripts.impact ? { [arrivalImpactQuestion.purpose]: (input) => scripts.impact!(input) } : {}),
    [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
    [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.05, normal: 0.85, hard: 0.05, tedious: 0.05 }) }),
    ...scripts.extra,
  });
  const g = generationTest({
    ...(scripts.rewrite ? { [rewriteTaskWriting.purpose]: () => scripts.rewrite!() } : {}),
    ...(scripts.plan ? { [planWriting.purpose]: () => scripts.plan!() } : {}),
  });
  const ai = AiServices.fromContext.pipe(Layer.provide(Layer.merge(d.layer, g.layer)));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  const core = Layer.mergeAll(prioritizer, sequentialIds("x")).pipe(Layer.provideMerge(stores));
  return Receiver.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));
};

const snapshot = (state: string) => ({ title: "Fix login", author: "alice", fact: { trusted: [{ key: "状態", value: state }], body: "" }, sourceUpdatedAt: null });
const seed = (taskOpen = true) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const item = yield* capture({ id: "s1", uri: "github://me@github.com/acme/app/pull/42", url: null, stream: "通知", snapshot: snapshot("開いている") }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
    const task = yield* create({ id: "t1", title: "PR #42 をレビューする", actor: { kind: "agent" }, origin: "事実から自動で作った", sourceItemIds: ["s1"] });
    yield* (yield* TaskStore).save(taskOpen ? task : yield* complete(task, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
    yield* routings.save({ ...(yield* route(yield* startRouting("s1", { kind: "sync" }), { kind: "agent" }, "既存の Task の事実にする", "j")), id: "s1" });
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T01:00:00Z").epochMilliseconds);
    return yield* update(item, { kind: "sync" }, snapshot("マージ済み"));
  });
const seedWithoutTask = (outcome: "提案にする" | "対象外") =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const item = yield* capture({ id: "s1", uri: "github://me@github.com/acme/app/pull/42", url: null, stream: "通知", snapshot: snapshot("開いている") }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
    yield* routings.save({ ...(yield* route(yield* startRouting("s1", { kind: "sync" }), { kind: "agent" }, outcome, "j")), id: "s1" });
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T01:00:00Z").epochMilliseconds);
    return yield* update(item, { kind: "sync" }, snapshot("マージ済み"));
  });
const task = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});

describe(specOf(TaskSpec.receive) + "（事実が変わったのを、持ち主の Task が受け取る）", () => {
  it.effect("関係ないと判定したら、Task は変えない", () =>
    Effect.gen(function* () {
      const item = yield* seed();
      const before = yield* task;
      yield* (yield* Receiver).receive(item);
      assert.strictEqual((yield* task).history.length, before.history.length);
    }).pipe(Effect.provide(layerWith({ impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.05) }) }))));

  it.effect("文章・計画が変わるなら、Generation が今の状況を書き直し、どの出来事から来たかを残す", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      const after = yield* task;
      assert.strictEqual(after.brief, "PR が merge された。確かめて閉じる");
      // 受け取ったあとに優先度も決め直すので、最後の出来事とは限らない
      assert.isTrue(after.history.some((activity) => activity.cause === "activity:s1:1"));
    }).pipe(
      Effect.provide(
        layerWith({
          impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }),
          rewrite: () => answered({ title: null, brief: "PR が merge された。確かめて閉じる", plan: null }),
        }),
      ),
    ));

  it.effect("迷ったら、黙って変えずに、今の状況に「確かめる」を書く（fail closed）", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      assert.strictEqual((yield* task).brief, "判定できなかった事実の変化がある。確かめる");
    }).pipe(Effect.provide(layerWith({ impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.5), needsRewrite: probability(0.05) }) }))));

  it.effect("Generation が書けなかったら、今の状況に「確かめる」を書く", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      assert.strictEqual((yield* task).brief, "判定できなかった事実の変化がある。確かめる");
    }).pipe(Effect.provide(layerWith({ impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }), rewrite: () => unanswered("Invalid") }))));

  it.effect("持ち主の Task がすべて終わっていたら、振り分けをやり直す（未振り分けに戻す）", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Receiver).receive(yield* seed(false));
      assert.deepStrictEqual(Option.map(yield* routings.find("s1"), (r) => r.status), Option.some("未振り分け"));
      assert.isTrue(result.reroute);
    }).pipe(Effect.provide(layerWith({}))));

  it.effect("効くかの判定には、Task が持つ事実の見出しと開く先を渡す（届いた事実が、Task が扱う PR そのものか、別の PR かを見分けるため）", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      assert.deepStrictEqual((seen as { task: { facts: unknown } }).task.facts, [{ id: "s1", source: "github", kind: "", title: "Fix login", url: null }]);
    }).pipe(
      Effect.provide(
        layerWith({
          impact: (input) => {
            seen = input;
            return { nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.05) };
          },
        }),
      ),
    ));

  it.effect("同じ出来事が 2 度届いても、反映は 1 回にする", () =>
    Effect.gen(function* () {
      const item = yield* seed();
      yield* (yield* Receiver).receive(item);
      const once = (yield* task).history.length;
      yield* (yield* Receiver).receive(item);
      assert.strictEqual((yield* task).history.length, once);
    }).pipe(
      Effect.provide(
        layerWith({
          impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }),
          rewrite: () => answered({ title: null, brief: "merge された", plan: null }),
        }),
      ),
    ));
});

describe(specOf(RoutingSpec.factChanged) + "（持ち主の Task・提案に変化を伝え、要るときだけ振り分け直す）", () => {
  it.effect("提案だけを持つ事実が変わっても、振り分け直さない（同じ事実から提案を重ねて作らない）", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Receiver).receive(yield* seedWithoutTask("提案にする"));
      assert.isFalse(result.reroute);
      assert.deepStrictEqual(Option.map(yield* routings.find("s1"), (r) => r.status), Option.some("振り分けた"));
    }).pipe(Effect.provide(layerWith({}))));

  it.effect("対象外にした事実が変わったら、振り分けをやり直す", () =>
    Effect.gen(function* () {
      const result = yield* (yield* Receiver).receive(yield* seedWithoutTask("対象外"));
      assert.isTrue(result.reroute);
      assert.deepStrictEqual(Option.map(yield* routings.find("s1"), (r) => r.status), Option.some("未振り分け"));
    }).pipe(Effect.provide(layerWith({}))));
});

describe(specOf(TaskSpec.receive) + "（受け取れなかった変化・また現れた事実）", () => {
  it.effect("AI に届かず受け取れなかった変化は、あとで受け取り直す", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      assert.strictEqual((yield* task).brief, null);
      yield* (yield* Receiver).receivePending();
      assert.strictEqual((yield* task).brief, "PR が merge された。確かめて閉じる");
    }).pipe(
      Effect.provide(
        (() => {
          let calls = 0;
          return layerWith({
            impact: () => {
              calls += 1;
              return calls === 1 ? Effect.fail(new AiUnreachableError({ role: "Decisions", purpose: "x", reason: "Network" })) : { nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) };
            },
            rewrite: () => answered({ title: null, brief: "PR が merge された。確かめて閉じる", plan: null }),
          });
        })(),
      ),
    ));

  it.effect("受け取り直したあとは、もう一度は受け取らない", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      const once = (yield* task).history.length;
      yield* (yield* Receiver).receivePending();
      assert.strictEqual((yield* task).history.length, once);
    }).pipe(
      Effect.provide(
        layerWith({
          impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }),
          rewrite: () => answered({ title: null, brief: "merge された", plan: null }),
        }),
      ),
    ));

  it.effect("また現れた事実は、Source にまたあることとして持ち主の Task が受け取る", () =>
    Effect.gen(function* () {
      const changed = yield* seed();
      const removed = yield* remove(changed, { kind: "sync" }, "範囲の外になった");
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T02:00:00Z").epochMilliseconds);
      const restored = yield* restore(removed, { kind: "sync" }, snapshot("マージ済み"));
      yield* (yield* Receiver).receive(restored);
      assert.deepStrictEqual((seen as { changedLines: unknown } | undefined)?.changedLines, [{ before: "Source に: 見えなくなった", after: "Source に: ある" }]);
      assert.strictEqual((yield* task).brief, "また開いた");
    }).pipe(
      Effect.provide(
        layerWith({
          impact: (input) => {
            seen = input;
            return { nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) };
          },
          rewrite: () => answered({ title: null, brief: "また開いた", plan: null }),
        }),
      ),
    ));
});
let seen: unknown;

describe(specOf(RoutingSpec.factChanged) + "（持ち主の Task は、ボードに出ないものも含めて数える）", () => {
  const seedWith = (close: (t: Task) => Effect.Effect<Task, unknown>) =>
    Effect.gen(function* () {
      const item = yield* seed();
      const store = yield* TaskStore;
      yield* store.save(yield* Effect.orDie(close(Option.getOrThrow(yield* store.find("t1")))));
      return item;
    });

  it.effect("持ち主が完了待ちの Task だけなら、すべて終わったとはみなさず、振り分け直さずに受け取る", () =>
    Effect.gen(function* () {
      const item = yield* seedWith((t) => complete(t, { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがある", added: "足した項目はすべて済んだ" }));
      const result = yield* (yield* Receiver).receive(item);
      assert.isFalse(result.reroute);
      assert.deepStrictEqual(Option.map(yield* routings.find("s1"), (r) => r.status), Option.some("振り分けた"));
      assert.strictEqual((yield* task).brief, "PR が merge された。確かめて閉じる");
    }).pipe(
      Effect.provide(
        layerWith({
          impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }),
          rewrite: () => answered({ title: null, brief: "PR が merge された。確かめて閉じる", plan: null }),
        }),
      ),
    ));

  it.effect("持ち主がやらないことにした Task だけなら、変化を黙って捨てず、振り分けをやり直す", () =>
    Effect.gen(function* () {
      const item = yield* seedWith((t) => dismiss(t, { kind: "user" }, "自分で片付けた", "頼んだものはない"));
      const result = yield* (yield* Receiver).receive(item);
      assert.isTrue(result.reroute);
      assert.deepStrictEqual(Option.map(yield* routings.find("s1"), (r) => r.status), Option.some("未振り分け"));
    }).pipe(Effect.provide(layerWith({}))));
});

describe(specOf(TaskSpec.receive) + "（やることがなくなった）", () => {
  it.effect("届いた事実でやることがなくなったと判定したら、もう要らなくなったとして終え（完了レーンに移る）、何を受けて終えたかを残す", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      const after = yield* task;
      assert.deepStrictEqual({ status: after.status, closure: after.closure }, { status: "終わった", closure: { outcome: "dismissed", reason: "もう要らなくなった" } });
      assert.match(after.history.at(-1)?.cause ?? "", /^activity:s1:/);
    }).pipe(Effect.provide(layerWith({ impact: () => ({ nothingLeft: probability(0.95), stateChanges: probability(0.95), needsRewrite: probability(0.9) }) }))));

  it.effect(specOf(ProposalSpec.withdraw) + ": もう要らなくなったとして終えたら、この Task を寄せ先にした提案を取り下げる", () =>
    Effect.gen(function* () {
      const item = yield* seed();
      yield* proposals.save(yield* propose({ id: "p1", kind: "既存の Task に足す", title: "告知する", brief: "頼まれた", targetTaskId: "t1", sourceItemId: "s9", judgment: "j" }, { kind: "agent" }));
      yield* (yield* Receiver).receive(item);
      assert.deepStrictEqual(Option.map(yield* proposals.find("p1"), (p) => p.status), Option.some("取り下げた"));
    }).pipe(Effect.provide(layerWith({ impact: () => ({ nothingLeft: probability(0.95), stateChanges: probability(0.95), needsRewrite: probability(0.9) }) }))));
});

describe(specOf(TaskSpec.receive) + "（列・終わり方が変わる・計画が変わる）", () => {
  it.effect("列・終わり方が変わると判定しても、どの列へ変えるかが決まらないので、列は変えずに今の状況に「確かめる」を書く（fail closed）", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      const after = yield* task;
      assert.deepStrictEqual({ status: after.status, brief: after.brief }, { status: "やること", brief: "事実の変化で、この Task をやる必要が変わったかもしれない。確かめる" });
    }).pipe(
      Effect.provide(
        layerWith({
          impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.95), needsRewrite: probability(0.9) }),
          rewrite: () => answered({ title: null, brief: "merge された", plan: null }),
        }),
      ),
    ));

  it.effect("書き直しで計画も変わるなら、Generation が書いた計画に立て直す（手間は Decisions に聞く）", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seed());
      const after = yield* task;
      assert.deepStrictEqual(
        { brief: after.brief, items: after.plan === null ? null : itemsOf(after.plan).map((entry) => [entry.definition.title, entry.definition.effort, entry.definition.completes]) },
        { brief: "差分が増えた。見直してからレビューする", items: [["増えた差分を読む", "normal", false], ["レビューを返す", "normal", true]] },
      );
    }).pipe(
      Effect.provide(
        layerWith({
          impact: () => ({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.9) }),
          rewrite: () =>
            answered({
              title: null,
              brief: "差分が増えた。見直してからレビューする",
              plan: {
                type: "serial",
                items: [
                  { type: "item", title: "増えた差分を読む", due: null, completes: false, how: { type: "human", place: null } },
                  { type: "item", title: "レビューを返す", due: null, completes: true, how: { type: "human", place: null } },
                ],
              },
            }),
        }),
      ),
    ));
});

describe(specOf(RoutingSpec.factChanged) + "（提案に変化を伝える）", () => {
  const seedProposal = (status: "提案中" | "見送った", kind: "新しい Task" | "既存の Task に足す" = "新しい Task") =>
    Effect.gen(function* () {
      const item = yield* seedWithoutTask("提案にする");
      const proposed = yield* propose(
        { id: "p1", kind, title: "PR #42 をレビューする", brief: "頼まれたかもしれない", targetTaskId: kind === "新しい Task" ? null : "t1", sourceItemId: "s1", judgment: "j", work: { title: "PR #42 をレビューする", detail: "レビューを頼まれた" } },
        { kind: "agent" },
      );
      yield* proposals.save(status === "提案中" ? proposed : yield* decline(proposed, { kind: "user" }));
      return item;
    });
  const proposalStatus = Effect.map(proposals.find("p1"), Option.map((p) => p.status));
  const scripted = (scripts: Parameters<typeof decisionsTest>[0]) => layerWith({ extra: scripts });

  it.effect(specOf(ProposalSpec.repropose) + ": 見送った提案の事実が、行動を求めるように変わったら、もう一度提案する", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seedProposal("見送った"));
      assert.deepStrictEqual(yield* proposalStatus, Option.some("提案中"));
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }) }))));

  it.effect(specOf(ProposalSpec.autoAccept) + ": 判定し直した確率が自動の閾値を超えたら、自動で受け入れて Task を作る", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seedProposal("提案中"));
      assert.deepStrictEqual(yield* proposalStatus, Option.some("受け入れた"));
      const [created] = yield* (yield* TaskStore).listForBoard();
      assert.deepStrictEqual({ title: created?.title, facts: created?.sourceItemIds, origin: created?.history[0]?.cause, by: created?.history[0]?.by }, { title: "PR #42 をレビューする", facts: ["s1"], origin: "事実から自動で作った", by: "AI" });
    }).pipe(
      Effect.provide(
        layerWith({
          extra: { [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.95) }) },
          plan: () => unanswered("Refused"),
        }),
      ),
    ));

  it.effect(specOf(ProposalSpec.autoAccept, "判定し直した確率が、自動の閾値を超えたときだけ") + ": まだ迷うなら、提案のまま置く", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seedProposal("提案中"));
      assert.deepStrictEqual(yield* proposalStatus, Option.some("提案中"));
      assert.deepStrictEqual(yield* (yield* TaskStore).listForBoard(), []);
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workNeedsNewActionQuestion.purpose]: () => ({ needsAction: probability(0.6) }) }))));

  it.effect(specOf(ProposalSpec.autoAccept) + ": 足す提案は、寄せ先の完了条件を満たしても残らないと判定し直したら、寄せ先の計画に足す", () =>
    Effect.gen(function* () {
      const item = yield* seedProposal("提案中", "既存の Task に足す");
      const store = yield* TaskStore;
      const t1 = yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した" });
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => "a1");
      yield* store.save(yield* revisePlan(t1, { kind: "agent" }, plan));
      yield* (yield* Receiver).receive(item);
      const after = Option.getOrThrow(yield* store.find("t1"));
      assert.deepStrictEqual(yield* proposalStatus, Option.some("受け入れた"));
      assert.deepStrictEqual(
        { facts: after.sourceItemIds, added: itemsOf(after.plan!).filter((entry) => entry.addedFrom === "s1").map((entry) => [entry.definition.title, entry.definition.effort]) },
        { facts: ["s1"], added: [["PR #42 をレビューする", "normal"]] },
      );
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }) }))));

  it.effect(specOf(ProposalSpec.autoAccept) + ": 寄せ先に先に選んでから考える分かれ道が残っていても、完了条件の印があれば判定し直して計画に足す", () =>
    Effect.gen(function* () {
      const item = yield* seedProposal("提案中", "既存の Task に足す");
      const store = yield* TaskStore;
      const t1 = yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した" });
      const later = (label: string) => ({ label, then: { type: "planLater" as const, direction: label } });
      let n = 0;
      const { plan } = fromDrafts(
        {
          type: "serial",
          items: [
            { title: "どう直すか決める", effort: "easy", due: null, completes: false, how: { type: "decision", kind: "選ぶ", question: "どう直すか", howToCheck: null, options: [later("調べる"), later("聞く")] } },
            { title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } },
          ],
        },
        () => `a${++n}`,
      );
      const planned = yield* revisePlan(t1, { kind: "agent" }, plan);
      assert.strictEqual(planned.completion, "未定");
      yield* store.save(planned);
      yield* (yield* Receiver).receive(item);
      assert.deepStrictEqual(yield* proposalStatus, Option.some("受け入れた"));
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }) }))));

  const seedTwoItems = Effect.gen(function* () {
    const item = yield* seedProposal("提案中", "既存の Task に足す");
    const store = yield* TaskStore;
    const t1 = yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した" });
    const { plan } = fromDrafts({ type: "serial", items: [{ title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => "a1");
    yield* store.save(yield* revisePlan(t1, { kind: "agent" }, plan));
    const first = Option.getOrThrow(yield* proposals.find("p1"));
    yield* proposals.save(yield* addItem(first, { kind: "agent" }, { id: "i9", title: "告知する", detail: "別の事実で頼まれた", sourceItemId: "s9" }, "j"));
    return item;
  });
  const remainingItems = Effect.map(proposals.find("p1"), Option.map((p) => [p.status, itemsOfProposal(p).map((i) => i.title)]));

  it.effect(specOf(ProposalSpec.autoAccept) + ": 足す提案の見直し案は、変わった事実から出た項目だけを判定し直して計画に足し、ほかの事実の項目は提案のまま置く（ADR-0028）", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seedTwoItems);
      const after = Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
      assert.deepStrictEqual(itemsOf(after.plan!).filter((entry) => entry.addedFrom !== null).map((entry) => [entry.definition.title, entry.addedFrom]), [["PR #42 をレビューする", "s1"]]);
      assert.deepStrictEqual(yield* remainingItems, Option.some(["提案中", ["告知する"]]));
      // まだ提案中の項目の事実（s9）は、ユーザーが受け入れるまで Task に持たせない
      assert.deepStrictEqual(after.sourceItemIds, ["s1"]);
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }) }))));

  it.effect(specOf(ProposalSpec.autoAccept) + ": 項目を持つ前に保存した足す提案は、2 件目以降の事実が変わっても判定し直す（提案の事実をすべて、その作業の事実として読む）", () =>
    Effect.gen(function* () {
      const item = yield* seedTwoItems;
      const p1 = Option.getOrThrow(yield* proposals.find("p1"));
      yield* proposals.save({ ...p1, items: null, sourceItemIds: ["s9", "s1"] });
      yield* (yield* Receiver).receive(item);
      assert.deepStrictEqual(yield* proposalStatus, Option.some("受け入れた"));
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.9) }), [workOutlivesTaskQuestion.purpose]: () => ({ outlives: probability(0.05) }) }))));

  it.effect(specOf(ProposalSpec.withdraw) + ": 足す提案の見直し案は、もう行動を求めなくなった事実から出た項目だけを除き、ほかの事実の項目は残す（ADR-0028）", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seedTwoItems);
      assert.deepStrictEqual(yield* remainingItems, Option.some(["提案中", ["告知する"]]));
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }) }))));

  it.effect(specOf(ProposalSpec.withdraw) + ": 事実がもう行動を求めなくなったら、提案を取り下げる", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seedProposal("見送った"));
      assert.deepStrictEqual(yield* proposalStatus, Option.some("取り下げた"));
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: probability(0.05) }) }))));

  it.effect(specOf(ProposalSpec.withdraw) + ": 元の項目がなくなったら、AI に聞かずに提案を取り下げる", () =>
    Effect.gen(function* () {
      const changed = yield* seedProposal("提案中");
      yield* (yield* Receiver).receive(yield* remove(changed, { kind: "sync" }, "範囲の外になった"));
      assert.deepStrictEqual(yield* proposalStatus, Option.some("取り下げた"));
    }).pipe(Effect.provide(layerWith({}))));

  it.effect("行動を求めるかを AI が答えなかったら、提案はそのまま置く（fail closed）", () =>
    Effect.gen(function* () {
      yield* (yield* Receiver).receive(yield* seedProposal("見送った"));
      assert.deepStrictEqual(yield* proposalStatus, Option.some("見送った"));
    }).pipe(Effect.provide(scripted({ [factRequestsWorkQuestion.purpose]: () => ({ requestsWork: unanswered("Refused") }) }))));
});

describe("事実の変化を受け取っているあいだの処理中", () => {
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

  it.effect("持ち主の Task が変化を受け取って判定しているあいだ、その Task を振り分け中として見せる", () => {
    const judging = gated();
    const layer = layerWith({ impact: () => judging.hold({ nothingLeft: probability(0.05), stateChanges: probability(0.05), needsRewrite: probability(0.05) }) }).pipe(Layer.provideMerge(TaskBusy.layer));
    return Effect.gen(function* () {
      const receiving = yield* Effect.forkChild((yield* Receiver).receive(yield* seed()));
      yield* Deferred.await(judging.reached);
      const during = yield* busyNow;
      yield* Deferred.succeed(judging.gate, undefined);
      yield* Fiber.join(receiving);
      assert.deepStrictEqual([during, yield* busyNow], [{ t1: "振り分け" }, {}]);
    }).pipe(Effect.provide(layer));
  });
});
