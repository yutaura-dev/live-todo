import { assert, describe, it } from "@effect/vitest";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { propose } from "../../../domain/proposal/task-proposal.js";
import { route, startRouting } from "../../../domain/routing/routing.js";
import { capture } from "../../../domain/source-item/source-item.js";
import { complete, create, dismiss, mergeInto } from "../../../domain/task/task.js";
import { specOf } from "@yutaura/live-spec/testing";
import * as ProposalSpec from "../../../../specs/task-proposal.spec.ts";
import { addItem, decline, itemsOf as itemsOfProposal } from "../../../domain/proposal/task-proposal.js";
import { appendItem, fromDrafts, itemsOf } from "../../../domain/plan/plan.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { proposals, routings } from "../ingest/router.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds } from "../task-service.js";
import { ProposalService } from "./proposal-service.js";
import { ProposalWrites } from "./proposal-writes.js";
import { Planner } from "../plan/planner.js";
import { improvementLogMemory } from "../improvement/improvement-log.js";
import { blocksOthersQuestion, itemEffortQuestion, priorityLevelQuestion } from "../../../llm/decision/questions/index.js";
import { classified, decisionsTest, probability } from "../../../llm/decision/test-double.js";
import { unanswered } from "../../../llm/shared/answer.js";

const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const prioritizer = Prioritizer.layer.pipe(Layer.provide(AiServices.fromContext), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
const core = Layer.mergeAll(prioritizer, sequentialIds("t"), AiServices.fromContext).pipe(Layer.provideMerge(stores));
const layer = ProposalService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));

const planWith = (...items: ReadonlyArray<{ id: string; title: string; addedFrom: string | null }>) =>
  items.reduce(
    (plan, item) => appendItem(plan, { id: item.id, status: "まだ", definition: { title: item.title, effort: "normal", due: null, completes: false, how: { type: "human" } }, addedFrom: item.addedFrom, chosen: null }),
    fromDrafts({ type: "serial", items: [] }, () => "").plan,
  );

const seed = (kind: "新しい Task" | "既存の Task に足す", options: { planned?: boolean } = {}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const item = yield* capture(
      { id: "s1", uri: "github://me@github.com/acme/app/pull/42", url: "https://github.com/acme/app/pull/42", stream: "通知", snapshot: { title: "Fix login", author: "alice", fact: { trusted: [{ key: "状態", value: "開いている" }], body: "" }, sourceUpdatedAt: null } },
      { kind: "sync" },
    );
    yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
    yield* (yield* TaskStore).save(
      yield* create({ id: "t0", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した", ...(options.planned ? { plan: planWith({ id: "i0", title: "原因を調べる", addedFrom: null }) } : {}) }),
    );
    yield* proposals.save(
      yield* propose(
        { id: "p1", kind, title: "PR #42 をレビューする", brief: "頼まれた", targetTaskId: kind === "新しい Task" ? null : "t0", sourceItemId: "s1", judgment: "j", work: { title: "PR #42 をレビューする", detail: "頼まれた" } },
        { kind: "agent" },
      ),
    );
  });

describe("ProposalService（提案を受け入れる・見送る、決められなかった事実を振り分ける）", () => {
  it.effect("新しい Task の提案を受け入れると、事実を持った Task を「提案を受け入れた」で作る", () =>
    Effect.gen(function* () {
      yield* seed("新しい Task");
      const reply = yield* (yield* ProposalService).accept("p1");
      const task = Option.getOrThrow(yield* (yield* TaskStore).find(reply.ok ? reply.value.taskId : ""));
      assert.deepStrictEqual({ title: task.title, facts: task.sourceItemIds, origin: task.history[0]?.cause }, { title: "PR #42 をレビューする", facts: ["s1"], origin: "提案を受け入れた" });
      assert.deepStrictEqual(yield* (yield* ProposalService).list(), []);
    }).pipe(Effect.provide(layer)));

  it.effect("既存の Task に足す提案を受け入れると、寄せ先の Task に事実を持たせる", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す");
      yield* (yield* ProposalService).accept("p1");
      assert.deepStrictEqual(Option.getOrThrow(yield* (yield* TaskStore).find("t0")).sourceItemIds, ["s1"]);
    }).pipe(Effect.provide(layer)));

  it.effect("既存の Task に足す提案を受け入れると、寄せ先の計画に、提案の作業を事実から足した項目として足す", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      const reply = yield* (yield* ProposalService).accept("p1");
      assert.isTrue(reply.ok);
      const task = Option.getOrThrow(yield* (yield* TaskStore).find("t0"));
      const items = itemsOf(task.plan!, { activeOnly: true }).map((item) => ({ title: item.definition.title, addedFrom: item.addedFrom, status: item.status }));
      assert.deepStrictEqual(items, [
        { title: "原因を調べる", addedFrom: null, status: "まだ" },
        { title: "PR #42 をレビューする", addedFrom: "s1", status: "まだ" },
      ]);
    }).pipe(Effect.provide(layer)));

  it.effect("切り出す提案を受け入れると、寄せ先の Task から提案の項目を新しい Task に切り出す", () =>
    Effect.gen(function* () {
      yield* seed("新しい Task");
      yield* (yield* TaskStore).save(
        yield* create({ id: "t9", title: "リリースする", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s1"], plan: planWith({ id: "i1", title: "告知する", addedFrom: null }, { id: "i2", title: "PR #42 をレビューする", addedFrom: "s1" }) }),
      );
      yield* proposals.save(yield* propose({ id: "p2", kind: "切り出す", title: "PR #42 をレビューする", brief: "残っている", targetTaskId: "t9", sourceItemId: "s1", judgment: "j", itemIds: ["i2"] }, { kind: "agent" }));
      const reply = yield* (yield* ProposalService).accept("p2");
      assert.isTrue(reply.ok);
      const created = Option.getOrThrow(yield* (yield* TaskStore).find(reply.ok ? reply.value.taskId : ""));
      const source = Option.getOrThrow(yield* (yield* TaskStore).find("t9"));
      assert.deepStrictEqual(
        { title: created.title, facts: created.sourceItemIds, items: itemsOf(created.plan!).map((i) => i.id), left: itemsOf(source.plan!).map((i) => i.id) },
        { title: "PR #42 をレビューする", facts: ["s1"], items: ["i2"], left: ["i1"] },
      );
      assert.strictEqual(Option.getOrThrow(yield* proposals.find("p2")).status, "受け入れた");
    }).pipe(Effect.provide(layer)));

  it.effect("切り出す項目を持たない切り出す提案は、受け入れずに提案のまま置く（何を切り出すか分からないので）", () =>
    Effect.gen(function* () {
      yield* seed("新しい Task", { planned: true });
      yield* proposals.save(yield* propose({ id: "p3", kind: "切り出す", title: "残り", brief: "残っている", targetTaskId: "t0", sourceItemId: "s1", judgment: "j" }, { kind: "agent" }));
      const reply = yield* (yield* ProposalService).accept("p3");
      assert.deepStrictEqual(reply, { ok: false, reason: "何を切り出すか分からない提案です。Task の画面から切り出してください" });
      assert.strictEqual(Option.getOrThrow(yield* proposals.find("p3")).status, "提案中");
    }).pipe(Effect.provide(layer)));

  it.effect("見送った提案は、閉じた一覧に残す（もとの事実が開いている間は消さない）", () =>
    Effect.gen(function* () {
      yield* seed("新しい Task");
      yield* (yield* ProposalService).decline("p1");
      assert.deepStrictEqual((yield* (yield* ProposalService).list()).map((p) => p.status), ["見送った"]);
      assert.deepStrictEqual(yield* (yield* ProposalService).accept("p1"), { ok: false, reason: "提案中のときだけ" });
    }).pipe(Effect.provide(layer)));

  it.effect("AI が決められなかった事実を、ユーザーが新しい Task にする", () =>
    Effect.gen(function* () {
      yield* seed("新しい Task");
      yield* routings.save({ ...(yield* route(yield* startRouting("s1", { kind: "sync" }), { kind: "agent" }, "判断できなかった", "j")), id: "s1" });
      assert.deepStrictEqual((yield* (yield* ProposalService).undecided()).map((f) => f.id), ["s1"]);
      const reply = yield* (yield* ProposalService).routeFact("s1", { _tag: "NewTask" });
      assert.isTrue(reply.ok && reply.value.taskId !== null);
      assert.deepStrictEqual(yield* (yield* ProposalService).undecided(), []);
    }).pipe(Effect.provide(layer)));
});

describe("やらないことにした Task へは、提案の受け入れ・手の振り分けでは事実を持たせない（task.spec の attachFact）", () => {
  it.effect("計画のない寄せ先をやらないことにしたあとに足す提案を受け入れると、もう開いていないと断る", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す");
      const store = yield* TaskStore;
      yield* store.save(yield* dismiss(Option.getOrThrow(yield* store.find("t0")), { kind: "user" }, "自分で片付けた", "頼んだものはない"));
      assert.deepStrictEqual(yield* (yield* ProposalService).accept("p1"), { ok: false, reason: "寄せ先の Task が、もう開いていません" });
      assert.deepStrictEqual(Option.getOrThrow(yield* store.find("t0")).sourceItemIds, []);
    }).pipe(Effect.provide(layer)));

  it.effect("決められなかった事実を、やらないことにした Task へ手で振り分けると、もう開いていないと断る", () =>
    Effect.gen(function* () {
      yield* seed("新しい Task");
      const store = yield* TaskStore;
      yield* store.save(yield* dismiss(Option.getOrThrow(yield* store.find("t0")), { kind: "user" }, "自分で片付けた", "頼んだものはない"));
      yield* routings.save({ ...(yield* route(yield* startRouting("s1", { kind: "sync" }), { kind: "agent" }, "判断できなかった", "j")), id: "s1" });
      assert.deepStrictEqual(yield* (yield* ProposalService).routeFact("s1", { _tag: "AttachTo", taskId: "t0" }), { ok: false, reason: "その Task は、もう開いていません" });
    }).pipe(Effect.provide(layer)));
});

describe(specOf(ProposalSpec.withdraw) + "（アプリを起動したとき）", () => {
  it.effect("前から終わっている（やらないことにした・やり終えた・まとめた）Task を寄せ先にした提案を取り下げ、開いている Task の提案は残す", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す");
      const store = yield* TaskStore;
      const user = { kind: "user" } as const;
      const open = (id: string) => create({ id, title: id, actor: user, origin: "手で足した" });
      const proposalTo = (id: string, targetTaskId: string) => propose({ id, kind: "既存の Task に足す", title: "告知する", brief: "頼まれた", targetTaskId, sourceItemId: "s1", judgment: "j" }, { kind: "agent" });
      yield* store.save(yield* dismiss(Option.getOrThrow(yield* store.find("t0")), user, "自分で片付けた", "頼んだものはない"));
      yield* store.save(yield* complete(yield* open("t5"), user, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      yield* store.save(yield* mergeInto(yield* open("t6"), user, "作業していない", "t7"));
      yield* store.save(yield* open("t7"));
      yield* proposals.save(yield* decline(yield* proposalTo("p5", "t5"), user));
      yield* proposals.save(yield* proposalTo("p6", "t6"));
      yield* proposals.save(yield* proposalTo("p7", "t7"));

      yield* Effect.provide(Effect.void, ProposalService.layer);

      const statuses = (yield* proposals.all()).map((p) => [p.id, p.status]).sort();
      assert.deepStrictEqual(statuses, [["p1", "取り下げた"], ["p5", "取り下げた"], ["p6", "取り下げた"], ["p7", "提案中"]]);
    }).pipe(Effect.provide(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core))))));
});

describe("足す提案の見直し案（ADR-0028）", () => {
  const WORK_ALREADY_PLANNED = "routing.work-already-planned";
  const withDecisions = (alreadyPlanned: Parameters<typeof decisionsTest>[0][string], extra: Parameters<typeof decisionsTest>[0] = {}) => {
    const fakeD = decisionsTest({
      [blocksOthersQuestion.purpose]: () => ({ blocksOthers: probability(0.1) }),
      [priorityLevelQuestion.purpose]: () => ({ now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") }),
      [itemEffortQuestion.purpose]: () => ({ effort: classified({ easy: 0.1, normal: 0.8, hard: 0.05, tedious: 0.05 }) }),
      [WORK_ALREADY_PLANNED]: alreadyPlanned,
      ...extra,
    });
    const ai = AiServices.fromContext.pipe(Layer.provide(fakeD.layer));
    const withAi = Layer.mergeAll(Prioritizer.layer.pipe(Layer.provide(ai), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" }))), sequentialIds("t"), ai, ProposalWrites.layer).pipe(Layer.provideMerge(stores));
    return ProposalService.layer.pipe(Layer.provideMerge(Layer.mergeAll(withAi, Planner.layer.pipe(Layer.provide(withAi)))));
  };
  const addProposal = (id: string, workTitle: string) =>
    propose({ id, kind: "既存の Task に足す", title: workTitle, brief: "頼まれた", targetTaskId: "t0", sourceItemId: "s1", judgment: "j", work: { title: workTitle, detail: "頼まれた" } }, { kind: "agent" });
  const byWork = (answers: Record<string, number | "答えない">) => (input: unknown) => {
    const answer = answers[(input as { work: { title: string } }).work.title] ?? 0.05;
    return { planned: answer === "答えない" ? unanswered("Refused") : probability(answer) };
  };
  const statuses = Effect.gen(function* () {
    return (yield* proposals.all()).map((p) => [p.id, p.status]).sort();
  });

  const items = (id: string) =>
    Effect.map(proposals.find(id), (found) => (Option.isSome(found) ? itemsOfProposal(found.value).map((item) => item.title) : []));

  it.effect(specOf(ProposalSpec.dropPlannedItem) + "（アプリを起動したとき）: 同じ寄せ先に提案中の足す提案が複数あれば、いちばん古い提案に項目と事実をまとめ、ほかを取り下げる（見送ったものはそのまま）", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      yield* TestClock.adjust("1 minute");
      yield* proposals.save(yield* addProposal("p2", "直したことを告知する"));
      yield* proposals.save(yield* decline(yield* addProposal("p5", "不具合の原因を突き止める"), { kind: "user" }));
      yield* (yield* ProposalService).tidyAddProposals();
      assert.deepStrictEqual(yield* statuses, [["p1", "提案中"], ["p2", "取り下げた"], ["p5", "見送った"]]);
      assert.deepStrictEqual(yield* items("p1"), ["PR #42 をレビューする", "直したことを告知する"]);
    }).pipe(Effect.provide(withDecisions(byWork({})))));

  it.effect(specOf(ProposalSpec.dropPlannedItem) + "（アプリを起動したとき）: 計画にあると確信した項目だけを見直し案から除き、迷った・答えなかった項目は残す", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      yield* TestClock.adjust("1 minute");
      yield* proposals.save(yield* addProposal("p2", "ログインできない原因を調べる"));
      yield* proposals.save(yield* addProposal("p3", "直したことを告知する"));
      yield* proposals.save(yield* addProposal("p4", "テストを書く"));
      yield* (yield* ProposalService).tidyAddProposals();
      assert.deepStrictEqual(yield* items("p1"), ["PR #42 をレビューする", "直したことを告知する", "テストを書く"]);
    }).pipe(Effect.provide(withDecisions(byWork({ "ログインできない原因を調べる": 0.95, "直したことを告知する": 0.5, "テストを書く": "答えない" })))));

  let asked = 0;
  it.effect("起動するたびに聞き直さない: 寄せ先の計画が前に確かめたときと同じなら、計画にあるかを AI に聞き直さない（有料の呼び出しを減らす）", () =>
    Effect.gen(function* () {
      asked = 0;
      yield* seed("既存の Task に足す", { planned: true });
      const service = yield* ProposalService;
      yield* service.tidyAddProposals();
      const first = asked;
      yield* service.tidyAddProposals();
      assert.deepStrictEqual([first, asked], [1, 1]);
    }).pipe(
      Effect.provide(
        withDecisions(() => {
          asked += 1;
          return { planned: probability(0.05) };
        }),
      ),
    ));

  // 2 つ目の項目の手間を聞いているあいだに、寄せ先の Task が終わる（受け入れの途中で寄せ先に足せなくなる）
  const asking = Deferred.makeUnsafe<void>();
  const released = Deferred.makeUnsafe<void>();
  it.effect("見直し案を受け入れたあと、足す途中で寄せ先が終わったら、計画には 1 項目も足さず、項目ごとに新しい Task を作る（一部だけ足した計画を残さず、受け入れた作業も消さない）", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      const first = Option.getOrThrow(yield* proposals.find("p1"));
      yield* proposals.save(yield* addItem(first, { kind: "agent" }, { id: "i9", title: "直したことを告知する", detail: "頼まれた", sourceItemId: "s1" }, "j"));
      const accepting = yield* Effect.forkChild((yield* ProposalService).accept("p1"));
      yield* Deferred.await(asking);
      const store = yield* TaskStore;
      yield* store.save(yield* complete(Option.getOrThrow(yield* store.find("t0")), { kind: "user" }, "自分で完了にした", { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" }));
      yield* Deferred.succeed(released, undefined);
      const reply = yield* Fiber.join(accepting);
      const task = Option.getOrThrow(yield* store.find("t0"));
      assert.deepStrictEqual(
        {
          ok: reply.ok,
          added: itemsOf(task.plan!).filter((item) => item.addedFrom !== null).map((item) => item.definition.title),
          status: Option.map(yield* proposals.find("p1"), (p) => p.status),
          created: (yield* store.listForBoard()).filter((t) => t.id !== "t0").map((t) => t.title).toSorted(),
        },
        { ok: true, added: [] as string[], status: Option.some("受け入れた"), created: ["PR #42 をレビューする", "直したことを告知する"] },
      );
    }).pipe(
      Effect.provide(
        withDecisions(byWork({}), {
          [itemEffortQuestion.purpose]: (input) => {
            const effort = { effort: classified({ easy: 0.1, normal: 0.8, hard: 0.05, tedious: 0.05 }) };
            if ((input as { item: { title: string } }).item.title !== "直したことを告知する") return effort;
            return Effect.gen(function* () {
              yield* Deferred.succeed(asking, undefined);
              yield* Deferred.await(released);
              return effort;
            });
          },
        }),
      ),
    ));

  it.effect("起動したときの見直し案のまとめは、振り分けが提案に書いている最中なら、書き終わるのを待ってから読む（書き込みを消さないように）", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      yield* TestClock.adjust("1 minute");
      yield* proposals.save(yield* addProposal("p2", "直したことを告知する"));
      const writes = yield* ProposalWrites;
      const hold = yield* Deferred.make<void>();
      const writing = yield* Effect.forkChild(writes.exclusive(Deferred.await(hold)));
      yield* Effect.yieldNow;
      const tidying = yield* Effect.forkChild((yield* ProposalService).tidyAddProposals());
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      // 振り分けが書いている最中は、まとめない
      assert.deepStrictEqual(yield* statuses, [["p1", "提案中"], ["p2", "提案中"]]);
      // 振り分けが p1 に項目を足して書き終える
      const p1 = Option.getOrThrow(yield* proposals.find("p1"));
      yield* proposals.save(yield* addItem(p1, { kind: "agent" }, { id: "x1", title: "テストを書く", detail: "頼まれた", sourceItemId: "s1" }, "j"));
      yield* Deferred.succeed(hold, undefined);
      yield* Fiber.join(writing);
      yield* Fiber.join(tidying);
      assert.deepStrictEqual(yield* items("p1"), ["PR #42 をレビューする", "テストを書く", "直したことを告知する"]);
    }).pipe(Effect.provide(withDecisions(byWork({})))));

  it.effect("見直し案を受け入れると、残っている項目をすべて、どの事実から出たかと一緒に寄せ先の計画に足す", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      const first = Option.getOrThrow(yield* proposals.find("p1"));
      yield* proposals.save(yield* addItem(first, { kind: "agent" }, { id: "i9", title: "直したことを告知する", detail: "頼まれた", sourceItemId: "s9" }, "j"));
      const reply = yield* (yield* ProposalService).accept("p1");
      assert.isTrue(reply.ok);
      const task = Option.getOrThrow(yield* (yield* TaskStore).find("t0"));
      assert.deepStrictEqual(
        itemsOf(task.plan!, { activeOnly: true }).map((item) => [item.definition.title, item.addedFrom]),
        [["原因を調べる", null], ["PR #42 をレビューする", "s1"], ["直したことを告知する", "s9"]],
      );
    }).pipe(Effect.provide(withDecisions(byWork({})))));

  it.effect(specOf(ProposalSpec.removeItem) + ": 項目を外すと、見直し案を受け入れても、その作業は計画に足さない", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      const first = Option.getOrThrow(yield* proposals.find("p1"));
      yield* proposals.save(yield* addItem(first, { kind: "agent" }, { id: "i9", title: "直したことを告知する", detail: "頼まれた", sourceItemId: "s1" }, "j"));
      const service = yield* ProposalService;
      assert.isTrue((yield* service.removeItem("p1", "i9")).ok);
      yield* service.accept("p1");
      const task = Option.getOrThrow(yield* (yield* TaskStore).find("t0"));
      assert.deepStrictEqual(itemsOf(task.plan!, { activeOnly: true }).map((item) => item.definition.title), ["原因を調べる", "PR #42 をレビューする"]);
    }).pipe(Effect.provide(withDecisions(byWork({})))));

  it.effect("提案の画面には、足す提案の見直し案の項目を並べる", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      const first = Option.getOrThrow(yield* proposals.find("p1"));
      yield* proposals.save(yield* addItem(first, { kind: "agent" }, { id: "i9", title: "直したことを告知する", detail: "頼まれた", sourceItemId: "s1" }, "j"));
      const [view] = yield* (yield* ProposalService).list();
      assert.deepStrictEqual(view?.items.map((item) => [item.id, item.title]), [["p1", "PR #42 をレビューする"], ["i9", "直したことを告知する"]]);
    }).pipe(Effect.provide(withDecisions(byWork({})))));
});

describe("ProposalService.list（受け入れるか見送るかを決める材料。task-proposal.spec の画面）", () => {
  it.effect("提案の作業の中身と、足す提案なら寄せ先の Task の番号・今の計画（まだの手順と完了条件）を見せる", () =>
    Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      const [shown] = yield* (yield* ProposalService).list();
      assert.deepStrictEqual(
        { work: shown?.work, targetNumber: shown?.targetNumber, targetPlan: shown?.targetPlan },
        { work: { title: "PR #42 をレビューする", detail: "頼まれた" }, targetNumber: 1, targetPlan: [{ title: "原因を調べる", status: "まだ", completes: false }] },
      );
    }).pipe(Effect.provide(layer)));

  it.effect("新しい Task の提案には、寄せ先の計画はない", () =>
    Effect.gen(function* () {
      yield* seed("新しい Task");
      const [shown] = yield* (yield* ProposalService).list();
      assert.deepStrictEqual({ targetNumber: shown?.targetNumber, targetPlan: shown?.targetPlan }, { targetNumber: null, targetPlan: [] });
    }).pipe(Effect.provide(layer)));
});

describe("改善の記録（ADR-0026）: ユーザーが提案や振り分けをどう決めたかを残す", () => {
  const withLog = () => {
    const improvement = improvementLogMemory();
    return { improvement, layer: layer.pipe(Layer.provide(improvement.layer)) };
  };

  it.effect("提案を見送ると、どの提案か（種類・寄せ先）を書く", () => {
    const { improvement, layer } = withLog();
    return Effect.gen(function* () {
      yield* seed("既存の Task に足す", { planned: true });
      yield* (yield* ProposalService).decline("p1");
      assert.deepStrictEqual(improvement.entries, [
        { type: "correction", action: "提案を見送った", sourceItemIds: ["s1"], taskId: null, proposal: { id: "p1", kind: "既存の Task に足す", targetTaskId: "t0" } },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("提案を受け入れると、できた（足した）Task と一緒に書く", () => {
    const { improvement, layer } = withLog();
    return Effect.gen(function* () {
      yield* seed("新しい Task");
      const reply = yield* (yield* ProposalService).accept("p1");
      assert.deepStrictEqual(improvement.entries, [
        { type: "correction", action: "提案を受け入れた", sourceItemIds: ["s1"], taskId: reply.ok ? reply.value.taskId : "?", proposal: { id: "p1", kind: "新しい Task", targetTaskId: null } },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("AI が決められなかった事実をユーザーが振り分けると、どう振り分けたかを書く", () => {
    const { improvement, layer } = withLog();
    return Effect.gen(function* () {
      yield* seed("新しい Task");
      yield* routings.save({ ...(yield* route(yield* startRouting("s1", { kind: "sync" }), { kind: "agent" }, "判断できなかった", "j")), id: "s1" });
      yield* (yield* ProposalService).routeFact("s1", { _tag: "AttachTo", taskId: "t0" });
      assert.deepStrictEqual(improvement.entries, [{ type: "correction", action: "事実を振り分けた", sourceItemIds: ["s1"], taskId: "t0", routedTo: "既存の Task の事実にする" }]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("提案中でなく見送れなかったら書かない", () => {
    const { improvement, layer } = withLog();
    return Effect.gen(function* () {
      yield* seed("新しい Task");
      yield* (yield* ProposalService).decline("p1");
      yield* (yield* ProposalService).decline("p1");
      assert.strictEqual(improvement.entries.length, 1);
    }).pipe(Effect.provide(layer));
  });
});
