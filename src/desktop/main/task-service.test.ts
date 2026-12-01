import * as PrioritizationSpec from "../../../specs/prioritization.spec.ts";
import { FixWorkspace } from "./agent/fix-workspace.js";
import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import * as Spec from "../../../specs/task.spec.ts";
import { StoreDatabase } from "../../store/database.js";
import { AiConnector } from "./ai/connector.js";
import { SourceGateway } from "./sources/gateway.js";
import { WriteProvider } from "./writes/write-provider.js";
import { agentTest } from "../../llm/agent/test-double.js";
import { unanswered } from "../../llm/shared/answer.js";
import { desktopLayer } from "./layer.js";
import { Calendar, Prioritizer } from "./prioritizer.js";
import { create, revisePlan, setDue } from "../../domain/task/task.js";
import { decline, propose } from "../../domain/proposal/task-proposal.js";
import * as ProposalSpec from "../../../specs/task-proposal.spec.ts";
import { proposals } from "./ingest/router.js";
import { chooseOption, fillBranch, fromDrafts, itemsOf, rechooseOption } from "../../domain/plan/plan.js";
import { prioritizations } from "../../store/schema.js";
import { blockingNowQuestion, priorityLevelQuestion } from "../../llm/decision/questions/index.js";
import { decisionsTest, probability } from "../../llm/decision/test-double.js";
import { DocumentStore } from "../../store/document-store.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { StoreCorrupted, TaskStore } from "../../store/task-store.js";
import { AiServices } from "./ai/ai-services.js";
import { Planner } from "./plan/planner.js";
import { planRowsOf, sequentialIds, TaskService } from "./task-service.js";
import { agentRuns } from "./agent/agent-runs.js";
import { TaskBusy } from "./task-busy.js";
import type { AgentRun } from "../../domain/agent/agent-run.js";

const layer = desktopLayer({ database: StoreDatabase.layer({ filename: ":memory:" }), calendar: Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" }), ids: sequentialIds("t"), connector: AiConnector.unavailable, gateway: SourceGateway.live, writer: (stores) => WriteProvider.live().pipe(Layer.provide(stores), Layer.provide(FixWorkspace.none)), agent: agentTest({ run: () => [], askToStop: () => unanswered("Missing") }).layer });
const undecided = { status: "未判定", level: null, reason: null } as const;

const storesLayer = () => Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const withStores = () => {
  const core = Layer.mergeAll(Prioritizer.layer.pipe(Layer.provideMerge(AiServices.fromContext), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" }))), sequentialIds("t")).pipe(Layer.provideMerge(storesLayer()));
  return TaskService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));
};

const at = (iso: string) => TestClock.setTime(DateTime.makeUnsafe(iso).epochMilliseconds);

describe("TaskService（画面からの操作を、ユーザーの操作として Task に当てて保存する）", () => {
  it.effect("手で Task を足すと、ボードのやることに新着で出る", () =>
    Effect.gen(function* () {
      yield* at("2026-11-28T09:00:00Z");
      const service = yield* TaskService;
      const created = yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      assert.deepStrictEqual(created.ok ? { id: created.value.id, status: created.value.status, mark: created.value.mark } : created, { id: "t1", status: "やること", mark: "新着" });
      assert.deepStrictEqual(yield* service.board(), { ok: true, value: [{ id: "t1", number: 1, title: "請求書を送る", status: "やること", mark: "新着", due: null, blocksOthers: false, priority: undecided, sources: [], working: false, processing: null }] });
    }).pipe(Effect.provide(layer)));

  it.effect("開くと新着が消え、完了にすると終わった列に移る", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      yield* service.command({ _tag: "ViewTask", id: "t1" });
      yield* service.command({ _tag: "CompleteTask", id: "t1" });
      assert.deepStrictEqual(yield* service.board(), { ok: true, value: [{ id: "t1", number: 1, title: "請求書を送る", status: "終わった", mark: "なし", due: null, blocksOthers: false, priority: { status: "決めるのをやめた", level: null, reason: null }, sources: [], working: false, processing: null }] });
    }).pipe(Effect.provide(layer)));

  it.effect("Task の画面にも、作った順の番号を出す", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      const second = yield* service.command({ _tag: "CreateTask", title: "PR を見る", brief: null });
      const viewed = yield* service.task("t2");
      assert.deepStrictEqual([second.ok && second.value.number, viewed.ok && viewed.value.number], [2, 2]);
    }).pipe(Effect.provide(layer)));

  it.effect("やらないことにした Task は、ボードから消える", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      yield* service.command({ _tag: "DismissTask", id: "t1" });
      assert.deepStrictEqual(yield* service.board(), { ok: true, value: [] });
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.complete, "やること のときだけ") + "（画面には spec の理由の文で断る）", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      yield* service.command({ _tag: "CompleteTask", id: "t1" });
      assert.deepStrictEqual(yield* service.command({ _tag: "CompleteTask", id: "t1" }), { ok: false, reason: "やること のときだけ" });
    }).pipe(Effect.provide(layer)));

  it.effect("ない Task への操作は、見つからないとして断る", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* TaskService).command({ _tag: "CompleteTask", id: "nope" }), { ok: false, reason: "Task が見つかりません" });
    }).pipe(Effect.provide(layer)));

  it.effect("Task が変わるたびに、変わったことを知らせる（画面が読み直せるように）", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      const seen: string[] = [];
      yield* service.onChanged((id) => seen.push(id));
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      yield* service.command({ _tag: "CompleteTask", id: "t1" });
      assert.deepStrictEqual(seen, ["t1", "t1"]);
    }).pipe(Effect.provide(layer)));

  it.effect("AI の作業が動いている Task は、ボードで作業中として届く（待ち行列の作業・終わった作業では作業中にしない）", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      for (const title of ["PR を直す", "調べる", "まとめる"]) yield* service.command({ _tag: "CreateTask", title, brief: null });
      const run = (id: string, taskId: string, status: AgentRun["status"]): AgentRun => ({ id, taskId, status, request: "直す", actionItemId: null, sessionId: null, trigger: "ユーザーが頼んだ", subjectFingerprint: null, notified: false, result: null, stopReason: null, progress: [], createdAt: "2026-11-28T00:00:00.000Z", finishedAt: null });
      yield* agentRuns.save(run("r1", "t1", "やっている"));
      yield* agentRuns.save(run("r2", "t2", "待ち行列"));
      yield* agentRuns.save(run("r3", "t3", "終わった"));
      const board = yield* service.board();
      assert.deepStrictEqual(board.ok ? board.value.map((card) => [card.id, card.working]) : board, [["t1", true], ["t2", false], ["t3", false]]);
    }).pipe(Effect.provide(layer)));

  it.effect("アプリが AI で処理している Task は、ボードで何を処理しているか（振り分け・計画）とともに届く", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      yield* service.command({ _tag: "CreateTask", title: "PR を見る", brief: null });
      const board = yield* (yield* TaskBusy).during(["t1"], "計画", service.board());
      assert.deepStrictEqual(board.ok ? board.value.map((card) => [card.id, card.processing]) : board, [["t1", "計画"], ["t2", null]]);
    }).pipe(Effect.provide(layer)));

  it.effect("期日を入れると、規則で優先度が決まってボードに載る", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      yield* service.command({ _tag: "SetDue", id: "t1", due: { text: "日曜まで", earliest: "2026-11-30T03:00:00.000Z", latest: "2026-11-30T14:59:59.000Z", precision: "日" } });
      const board = yield* service.board();
      assert.deepStrictEqual(board.ok ? board.value[0]?.priority : board, { status: "アプリが決めた", level: "3 日以内", reason: "期日まで 2 日" });
    }).pipe(Effect.provide(layer)));

  it.effect("ユーザーが優先度を決めると、その優先度で並び、外すとアプリが決め直す", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      const set = yield* service.command({ _tag: "SetPriority", id: "t1", level: "今すぐ" });
      assert.deepStrictEqual(set.ok ? set.value.priority : set, { status: "ユーザーが決めた", level: "今すぐ", reason: "あなたが決めた" });
      const cleared = yield* service.command({ _tag: "ClearPriority", id: "t1" });
      assert.deepStrictEqual(cleared.ok ? cleared.value.priority.status : cleared, "未判定");
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(PrioritizationSpec.hurry) + "（期日を過ぎた Task は、急いで着手する段を選べ、その理由で並ぶ）", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      yield* service.command({ _tag: "SetDue", id: "t1", due: { text: "水曜まで", earliest: "2026-11-25T03:00:00.000Z", latest: "2026-11-25T03:00:00.000Z", precision: "日" } });
      const hurried = yield* service.command({ _tag: "Hurry", id: "t1", level: "今日中" });
      assert.deepStrictEqual(hurried.ok ? hurried.value.priority : hurried, { status: "ユーザーが決めた", level: "今日中", reason: "期日に間に合わないが、今日中に着手する" });
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(PrioritizationSpec.hurry, "期日の確認待ちのときだけ"), () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      assert.deepStrictEqual(yield* service.command({ _tag: "Hurry", id: "t1", level: "今すぐ" }), { ok: false, reason: "期日の確認待ちのときだけ" });
    }).pipe(Effect.provide(layer)));

  it.effect("ユーザーが決めていない優先度は、外せない（spec の理由で断る）", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      assert.deepStrictEqual(yield* service.command({ _tag: "ClearPriority", id: "t1" }), { ok: false, reason: "ユーザーが決めたときだけ" });
    }).pipe(Effect.provide(layer)));

  it.effect("優先度を読めない Task があっても、それより後の Task は決め直す", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const due = { text: "日曜まで", earliest: "2026-11-30T03:00:00.000Z", latest: "2026-11-30T14:59:59.000Z", precision: "日" } as const;
      for (const [id, time] of [["t1", "2026-11-28T09:00:00Z"], ["t2", "2026-11-28T09:01:00Z"], ["t3", "2026-11-28T09:02:00Z"]] as const) {
        yield* at(time);
        yield* store.save(yield* setDue(yield* create({ id, title: id, actor: { kind: "user" }, origin: "手で足した" }), { kind: "user" }, due));
      }
      yield* (yield* StoreDatabase).insert(prioritizations).values({ taskId: "t2", status: "壊れた", priority: null, basisFingerprint: "x", drivenByItemId: null });
      yield* (yield* TaskService).refreshAll();
      assert.strictEqual(Option.getOrThrow(yield* (yield* PrioritizationStore).find("t3")).priority?.level, "3 日以内");
    }).pipe(Effect.provide(withStores())));

  it.effect("優先度を決め直している途中で別の口から完了にした Task は、決め直したあとも完了のまま", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const refused = { now: unanswered("Refused"), today: unanswered("Refused"), within3: unanswered("Refused"), within10: unanswered("Refused"), within30: unanswered("Refused") };
    const waitThenRefuse = () =>
      Effect.gen(function* () {
        yield* Deferred.succeed(reached, undefined);
        yield* Deferred.await(gate);
        return refused;
      });
    const d = decisionsTest({ [priorityLevelQuestion.purpose]: waitThenRefuse, [blockingNowQuestion.purpose]: () => Effect.map(waitThenRefuse(), () => ({ now: unanswered("Refused") })) });
    const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
    const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(AiServices.fromContext.pipe(Layer.provide(d.layer))), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
    const core = Layer.mergeAll(prioritizer, sequentialIds("t")).pipe(Layer.provideMerge(stores));
    const blocking = TaskService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));
    return Effect.gen(function* () {
      yield* at("2026-11-28T09:00:00Z");
      const store = yield* TaskStore;
      const service = yield* TaskService;
      yield* store.save(yield* create({ id: "t1", title: "請求書を送る", actor: { kind: "user" }, origin: "手で足した" }));
      yield* store.save(yield* create({ id: "t2", title: "見積もりを出す", actor: { kind: "user" }, origin: "手で足した" }));
      const refreshing = yield* Effect.forkChild(service.refreshAll());
      yield* Deferred.await(reached);
      assert.isTrue((yield* service.command({ _tag: "CompleteTask", id: "t2" })).ok);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(refreshing);
      assert.strictEqual(Option.getOrThrow(yield* store.find("t2")).status, "終わった");
    }).pipe(Effect.provide(blocking));
  });
});

describe("優先度を後から決める組み立て（Prioritizer.deferred）", () => {
  it.effect("期日を直すと、Decisions の答えを待たずに返し、優先度が決まったら画面に知らせる", () => {
    const reached = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<void>();
    const d = decisionsTest({
      [priorityLevelQuestion.purpose]: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(reached, undefined);
          yield* Deferred.await(gate);
          return { now: probability(0.05), today: probability(0.05), within3: probability(0.05), within10: probability(0.9), within30: probability(0.95) };
        }),
    });
    const prioritizer = Prioritizer.deferred.pipe(Layer.provideMerge(AiServices.fromContext.pipe(Layer.provide(d.layer))), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
    const core = Layer.mergeAll(prioritizer, sequentialIds("t")).pipe(Layer.provideMerge(storesLayer()));
    const deferredLayer = TaskService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));
    return Effect.gen(function* () {
      yield* at("2026-11-28T09:00:00Z");
      const service = yield* TaskService;
      const changed: string[] = [];
      yield* service.onChanged((id) => changed.push(id));
      const created = yield* service.command({ _tag: "CreateTask", title: "請求書を送る", brief: null });
      assert.deepStrictEqual(created.ok ? created.value.priority : created, undecided);
      yield* Deferred.await(reached);
      changed.length = 0;
      yield* Deferred.succeed(gate, undefined);
      yield* (yield* Prioritizer).whenIdle;
      assert.deepStrictEqual(changed, ["t1"]);
      const viewed = yield* service.task("t1");
      assert.deepStrictEqual(viewed.ok ? viewed.value.priority : viewed, { status: "アプリが決めた", level: "10 日以内", reason: "判定した" });
    }).pipe(Effect.provide(deferredLayer));
  });
});

describe(specOf(ProposalSpec.withdraw) + "（寄せ先の Task を画面から終えた）", () => {
  const proposalTo = (id: string, targetTaskId: string) =>
  propose({ id, kind: "既存の Task に足す", title: "告知する", brief: "頼まれた", targetTaskId, sourceItemId: "s9", judgment: "j" }, { kind: "agent" });
const statusOf = (id: string) => Effect.map(proposals.find(id), Option.map((p) => p.status));

  it.effect("やり終えた・やらないことにした・別の Task にまとめた Task を寄せ先にした提案（提案中・見送った）を取り下げ、開いている Task の提案は残す", () =>
    Effect.gen(function* () {
      const service = yield* TaskService;
      for (const title of ["請求書を送る", "PR を見る", "リリースする", "告知する"]) yield* service.command({ _tag: "CreateTask", title, brief: null });
      yield* proposals.save(yield* proposalTo("p1", "t1"));
      yield* proposals.save(yield* decline(yield* proposalTo("p2", "t2"), { kind: "user" }));
      yield* proposals.save(yield* proposalTo("p3", "t3"));
      yield* proposals.save(yield* proposalTo("p4", "t4"));

      yield* service.command({ _tag: "CompleteTask", id: "t1" });
      yield* service.command({ _tag: "DismissTask", id: "t2" });
      yield* service.command({ _tag: "MergeInto", id: "t3", into: "t4" });

      assert.deepStrictEqual([yield* statusOf("p1"), yield* statusOf("p2"), yield* statusOf("p3"), yield* statusOf("p4")], [Option.some("取り下げた"), Option.some("取り下げた"), Option.some("取り下げた"), Option.some("提案中")]);
    }).pipe(Effect.provide(withStores())));
});

describe("計画の行（planRowsOf）", () => {
  const decisionPlan = (extra: Record<string, unknown>) => ({
    arrangement: "serial" as const,
    nodes: [
      {
        type: "item" as const,
        item: {
          id: "a1",
          status: "まだ" as const,
          addedFrom: null,
          definition: {
            title: "merge するか決める",
            effort: "easy" as const,
            due: null,
            completes: false,
            how: {
              type: "decision" as const,
              kind: "選ぶ" as const,
              question: "merge するか",
              howToCheck: null,
              options: [
                { label: "merge する", then: { type: "planLater" as const, direction: "merge する" } },
                { label: "調べる", then: { type: "planLater" as const, direction: "調べる" } },
              ],
              ...extra,
            },
          },
        },
      },
    ],
  });

  it("比べる材料を作る前に保存した選ぶ分かれ道は、比べていないものとして見せる（勧めなかったとは見せない）", () => {
    assert.deepStrictEqual(planRowsOf(decisionPlan({})).map((row) => row.decision?.compared), [false]);
  });

  it("比べたうえで勧めなかった選ぶ分かれ道は、比べたものとして見せる", () => {
    assert.deepStrictEqual(planRowsOf(decisionPlan({ recommendation: null })).map((row) => row.decision?.compared), [true]);
  });

  it.effect("選び直したあとは、枝ごとに別の行として出し、取りやめた枝はそうと分かる見出しにする", () =>
    Effect.gen(function* () {
      const user = { kind: "user" } as const;
      let n = 0;
      const nextId = () => `b${++n}`;
      const laterPlan = (title: string) => fromDrafts({ type: "serial", items: [{ title, effort: "easy", due: null, completes: true, how: { type: "human" } }] }, nextId).plan;
      const chosen = fillBranch(yield* chooseOption(decisionPlan({}), "a1", 0, user, nextId), "a1", laterPlan("merge する"));
      const rechosen = fillBranch(yield* rechooseOption(chosen, "a1", 1, user, nextId), "a1", laterPlan("原因を調べる"));
      const branches = planRowsOf(rechosen).filter((row) => row.kind === "branch");
      assert.deepStrictEqual(branches.map((row) => row.title), ["「merge する」を選んでいた（選び直した）", "「調べる」を選んだ"]);
      assert.strictEqual(new Set(branches.map((row) => row.id)).size, 2);
    }));
});

const seedPlanned = (id: string, title: string, items: ReadonlyArray<string>, facts: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* at("2026-11-28T09:00:00Z");
    let n = 0;
    const { plan } = fromDrafts({ type: "serial", items: items.map((t) => ({ title: t, effort: "easy" as const, due: null, completes: true, how: { type: "human" as const } })) }, () => `${id}-a${++n}`);
    const task = yield* revisePlan(yield* create({ id, title, actor: { kind: "user" }, origin: "手で足した", sourceItemIds: facts }), { kind: "agent" }, plan);
    yield* (yield* TaskStore).save(task);
  });
const stored = (id: string) =>
  Effect.gen(function* () {
    return Option.getOrThrow(yield* (yield* TaskStore).find(id));
  });

describe("Task を切り出す・まとめる", () => {
  it.effect(specOf(Spec.splitOut) + "：選んだまだの項目と、もとの事実で、新しい Task を作る", () =>
    Effect.gen(function* () {
      yield* seedPlanned("x1", "請求書を送る", ["請求書を作る", "来月の予算を立てる"], ["s1"]);
      const reply = yield* (yield* TaskService).command({ _tag: "SplitOut", id: "x1", itemIds: ["x1-a2"], title: "来月の予算を立てる" });
      assert.isTrue(reply.ok);
      const created = reply.ok ? yield* stored(reply.value.id) : assert.fail();
      assert.deepStrictEqual([created.title, created.sourceItemIds, itemsOf(created.plan!).map((i) => i.definition.title), created.history[0]?.cause], ["来月の予算を立てる", ["s1"], ["来月の予算を立てる"], "切り出した"]);
      assert.deepStrictEqual(itemsOf((yield* stored("x1")).plan!).map((i) => i.id), ["x1-a1"]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.mergeInto) + "：事実とまだの項目をまとめ先に移して、この Task はまとめたとして終える", () =>
    Effect.gen(function* () {
      yield* seedPlanned("x1", "請求書を送る", ["請求書を作る"], ["s1"]);
      yield* seedPlanned("x2", "経理をまとめる", ["帳簿をつける"], ["s2"]);
      const reply = yield* (yield* TaskService).command({ _tag: "MergeInto", id: "x1", into: "x2" });
      assert.isTrue(reply.ok);
      const [from, into] = [yield* stored("x1"), yield* stored("x2")];
      assert.deepStrictEqual(from.closure, { outcome: "merged", into: "x2" });
      assert.deepStrictEqual([into.sourceItemIds, itemsOf(into.plan!).map((i) => i.definition.title)], [["s2", "s1"], ["帳簿をつける", "請求書を作る"]]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.splitOut) + "：事実から足した項目を切り出したら、新しい Task には、その項目のもとの事実だけを持たせる", () =>
    Effect.gen(function* () {
      yield* seedPlanned("x1", "請求書を送る", ["請求書を作る", "来月の予算を立てる"], ["s1", "s2", "s3"]);
      const store = yield* TaskStore;
      const seeded = yield* stored("x1");
      yield* store.save({ ...seeded, plan: { ...seeded.plan!, nodes: seeded.plan!.nodes.map((node) => (node.type === "item" && node.item.id === "x1-a2" ? { ...node, item: { ...node.item, addedFrom: "s3" } } : node)) } });
      const reply = yield* (yield* TaskService).command({ _tag: "SplitOut", id: "x1", itemIds: ["x1-a2"], title: "来月の予算を立てる" });
      const created = reply.ok ? yield* stored(reply.value.id) : assert.fail(reply.reason);
      assert.deepStrictEqual(created.sourceItemIds, ["s3"]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.mergeInto) + "：まとめ先の履歴の「〇〇をまとめた」は、まとめた Task を指す（そこから開けるように）", () =>
    Effect.gen(function* () {
      yield* seedPlanned("x1", "請求書を送る", ["請求書を作る"], []);
      yield* seedPlanned("x2", "経理をまとめる", ["帳簿をつける"], []);
      yield* (yield* TaskService).command({ _tag: "MergeInto", id: "x1", into: "x2" });
      const note = (yield* stored("x2")).history.flatMap((activity) => activity.changes).find((change) => change.after === "「請求書を送る」をまとめた");
      assert.strictEqual(note?.target, "x1");
    }).pipe(Effect.provide(layer)));

  describe("2 つ目の Task を保存できなかったときは、もとの Task を変えない", () => {
    const failingFor = (failId: string) => {
      const prioritizer = Layer.succeed(
        Prioritizer,
        Prioritizer.of({
          refresh: (task) => (task.id === failId ? Effect.fail(new StoreCorrupted({ taskId: task.id, message: "読めない" })) : Effect.succeed(task)),
          setByUser: (task) => Effect.succeed(task),
          clearByUser: (task) => Effect.succeed(task),
          hurry: (task) => Effect.succeed(task),
          onJudged: () => Effect.void,
          whenIdle: Effect.void,
        }),
      );
      const core = Layer.mergeAll(prioritizer, AiServices.fromContext, sequentialIds("t")).pipe(Layer.provideMerge(storesLayer()));
      return TaskService.layer.pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core)))));
    };

    it.effect("まとめ先の優先度を決め直せなければ、まとめた Task は終わらない", () =>
      Effect.gen(function* () {
        yield* seedPlanned("x1", "請求書を送る", ["請求書を作る"], []);
        yield* seedPlanned("x2", "経理をまとめる", ["帳簿をつける"], []);
        const reply = yield* (yield* TaskService).command({ _tag: "MergeInto", id: "x1", into: "x2" });
        assert.isFalse(reply.ok);
        assert.deepStrictEqual([(yield* stored("x1")).status, (yield* stored("x1")).closure], ["やること", null]);
      }).pipe(Effect.provide(failingFor("x2"))));

    it.effect("切り出した Task の優先度を決め直せなければ、もとの Task から項目を外さない", () =>
      Effect.gen(function* () {
        yield* seedPlanned("x1", "請求書を送る", ["請求書を作る", "来月の予算を立てる"], []);
        const reply = yield* (yield* TaskService).command({ _tag: "SplitOut", id: "x1", itemIds: ["x1-a2"], title: "来月の予算を立てる" });
        assert.isFalse(reply.ok);
        assert.deepStrictEqual(itemsOf((yield* stored("x1")).plan!).map((i) => i.id), ["x1-a1", "x1-a2"]);
      }).pipe(Effect.provide(failingFor("t1"))));
  });

  it.effect("終わった Task にはまとめない（まとめ先がやること のときだけ）", () =>
    Effect.gen(function* () {
      yield* seedPlanned("x1", "請求書を送る", ["請求書を作る"], []);
      yield* seedPlanned("x2", "経理をまとめる", ["帳簿をつける"], []);
      const service = yield* TaskService;
      yield* service.command({ _tag: "CompleteTask", id: "x2" });
      assert.deepStrictEqual(yield* service.command({ _tag: "MergeInto", id: "x1", into: "x2" }), { ok: false, reason: "まとめ先がやること のときだけ" });
      assert.strictEqual((yield* stored("x1")).status, "やること");
    }).pipe(Effect.provide(layer)));
});
