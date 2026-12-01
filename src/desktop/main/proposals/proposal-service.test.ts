import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { propose } from "../../../domain/proposal/task-proposal.js";
import { route, startRouting } from "../../../domain/routing/routing.js";
import { capture } from "../../../domain/source-item/source-item.js";
import { complete, create, dismiss, mergeInto } from "../../../domain/task/task.js";
import { specOf } from "@yutaura/live-spec/testing";
import * as ProposalSpec from "../../../../specs/task-proposal.spec.ts";
import { decline } from "../../../domain/proposal/task-proposal.js";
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
import { Planner } from "../plan/planner.js";
import { improvementLogMemory } from "../improvement/improvement-log.js";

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
