import { assert, describe, it } from "@effect/vitest";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { fromDrafts, itemsOf } from "../../../domain/plan/plan.js";
import { complete, create, revisePlan } from "../../../domain/task/task.js";
import { capture } from "../../../domain/source-item/source-item.js";
import { effectsFact, inFlightOf } from "../task-service.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { PrioritizationStore } from "../../../store/prioritization-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { AiServices } from "../ai/ai-services.js";
import { Planner } from "../plan/planner.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { sequentialIds, TaskService } from "../task-service.js";
import { type Inspection, WriteProvider, type WriteOutcome } from "./write-provider.js";
import { checklistOf, WriteService, writes } from "./write-service.js";
import { effectsOf } from "../../../domain/plan/plan.js";
import { specOf } from "@yutaura/live-spec/testing";
import * as AccountSpec from "../../../../specs/account.spec.ts";
import * as AutonomySpec from "../../../../specs/autonomy-policy.spec.ts";
import { accounts } from "../sources/account-service.js";
import { policies } from "./autonomy.js";
import type { Account } from "../../../domain/account/account.js";
import { propose } from "../../../domain/proposal/task-proposal.js";
import * as ProposalSpec from "../../../../specs/task-proposal.spec.ts";
import { proposals } from "../ingest/router.js";

function layerWith(opts: { inspect?: () => Inspection; inspectWith?: () => Effect.Effect<Inspection>; outcome?: WriteOutcome; outcomeOf?: () => WriteOutcome; executeWith?: () => Effect.Effect<WriteOutcome> } = {}) {
  const executed: string[] = [];
  const provider = Layer.succeed(
    WriteProvider,
    WriteProvider.of({
      inspect: () => opts.inspectWith?.() ?? Effect.succeed(opts.inspect?.() ?? { ready: "書き込める", version: "abc", summary: "squash で merge する", reason: null }),
      execute: (uri) =>
        Effect.suspend(() => {
          executed.push(uri);
          return opts.executeWith?.() ?? Effect.succeed(opts.outcomeOf?.() ?? opts.outcome ?? { ok: true });
        }),
    }),
  );
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
  const prioritizer = Prioritizer.layer.pipe(Layer.provideMerge(AiServices.fromContext), Layer.provide(Calendar.fixed({ today: "2026-11-28", timeZone: "Asia/Tokyo" })));
  const core = Layer.mergeAll(prioritizer, sequentialIds("w"), provider).pipe(Layer.provideMerge(stores));
  return { executed, layer: Layer.mergeAll(WriteService.layer, TaskService.layer).pipe(Layer.provideMerge(Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(core))))) };
}

const seedWith = (paramsJson: string) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const { plan } = fromDrafts(
      { type: "serial", items: [{ title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson, trigger: "on_request" } }] },
      () => "a1",
    );
    const task = yield* revisePlan(yield* create({ id: "t1", title: "PR を merge する", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan);
    yield* (yield* TaskStore).save(task);
  });
const seed = seedWith('{"method":"squash"}');
const accountOf = (id: string, origin: string, status: Account["status"] = "つないでいる"): Account => ({ id, origin, label: id, scope: {}, status, problem: status === "つなぎ直しが要る" ? "トークンが切れた" : null });
/** テストの PR（github://me@github.com/...）を持つアカウントをつなぎ、merge を本番まで自動にする */
const allowMerge = Effect.gen(function* () {
  yield* accounts.save(accountOf("github-me", "github://me@github.com"));
  yield* (yield* WriteService).setLimit("github-me", "github.merge", "外への書き込み（本番）");
});
const CHECK_AT_TARGET_BRIEF = "書けたか確かめられなかった。もう一度頼む前に、書き込み先で書けたかを確かめる";
const CHECK_AT_TARGET_STEP = "もう一度頼む前に、書き込み先（GitHub の画面など）で書けたかを確かめてください";
const shownNow = Effect.gen(function* () {
  return checklistOf(effectsOf(Option.getOrThrow(yield* (yield* TaskStore).find("t1")).plan!));
});
const taskOf = Effect.gen(function* () {
  return Option.getOrThrow(yield* (yield* TaskStore).find("t1"));
});

describe("WriteService（承認がなければ書き込まない）", () => {
  it.effect("Action Item から頼むと、書き込まずに中身を見せて承認待ちにする", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const reply = yield* (yield* WriteService).requestFromItem("t1", "a1");
      assert.deepStrictEqual(reply.ok ? [reply.value.stage, reply.value.summary] : reply, ["承認待ち", "squash で merge する"]);
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("確かめで書き込む中身の詳しいもの（push する差分など）が分かれば、承認待ちの一覧でも読める", () => {
    const diff = "diff --git a/src/a.ts b/src/a.ts\n+fixed";
    const { layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: "abc", summary: "push する", reason: null, detail: diff }) });
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      assert.strictEqual(reply.ok ? reply.value.detail : reply.reason, diff);
      assert.deepStrictEqual((yield* service.list()).map((w) => w.detail), [diff]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("承認したら書き込み、書けたら Action Item を果たして、完了条件を満たした Task を終える", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      const done = yield* service.approve(reply.ok ? reply.value.id : "");
      assert.deepStrictEqual(done.ok ? done.value.stage : done, "書き込んだ");
      assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
      const task = yield* taskOf;
      assert.deepStrictEqual({ status: task.status, closure: task.closure }, { status: "終わった", closure: { outcome: "done", reason: "完了条件を満たした" } });
    }).pipe(Effect.provide(layer));
  });

  it.effect("見せたあとに版が変わっていたら、承認できない（書き込まない）", () => {
    let version = "abc";
    const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version, summary: "merge", reason: null }) });
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      version = "def";
      assert.deepStrictEqual(yield* service.approve(reply.ok ? reply.value.id : ""), { ok: false, reason: "見せた版が今も同じときだけ" });
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("書き込めなかったら理由を残し、Task の今の状況に何をすればよいかを書く", () => {
    const { layer } = layerWith({ outcome: { ok: false, kind: "権限が足りない", message: "merge する権限がありません" } });
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      const failed = yield* service.approve(reply.ok ? reply.value.id : "");
      assert.deepStrictEqual(failed.ok ? [failed.value.stage, failed.value.failure] : failed, ["失敗", "merge する権限がありません"]);
      assert.strictEqual((yield* taskOf).brief, "書き込めなかった（merge する権限がありません）。直してから、もう一度頼む");
    }).pipe(Effect.provide(layer));
  });

  it.effect("同じ Action Item に、終わっていない書き込みがあれば、もう頼めない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      yield* service.requestFromItem("t1", "a1");
      assert.deepStrictEqual(yield* service.requestFromItem("t1", "a1"), { ok: false, reason: "その Action Item に、終わっていない書き込みがないときだけ" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("起動したとき書き込み中のまま残っていたら、やり直さずに、確かめられないとして失敗にする", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      const asked = Option.getOrThrow(yield* writes.find(reply.ok ? reply.value.id : ""));
      yield* writes.save({ ...asked, stage: "書き込み中" });
      yield* service.recover();
      assert.deepStrictEqual(Option.map(yield* writes.find(asked.id), (w): ReadonlyArray<string | undefined> => [w.stage, w.failure?.kind]), Option.some<ReadonlyArray<string | undefined>>(["失敗", "書けたか確かめられない"]));
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("起動したとき確かめられないとして失敗にした書き込みは、やり直しではなく、書き込み先で確かめるよう案内する", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      const asked = Option.getOrThrow(yield* writes.find(reply.ok ? reply.value.id : ""));
      yield* writes.save({ ...asked, stage: "書き込み中" });
      yield* service.recover();
      assert.strictEqual((yield* taskOf).brief, CHECK_AT_TARGET_BRIEF);
      assert.deepStrictEqual((yield* service.list()).map((view) => view.nextStep), [CHECK_AT_TARGET_STEP]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("断られた書き込みは、直してからもう一度頼むよう案内する", () => {
    const { layer } = layerWith({ outcome: { ok: false, kind: "書き込み先のエラー", message: "GitHub が merge を断りました" } });
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      yield* service.approve(reply.ok ? reply.value.id : "");
      assert.deepStrictEqual((yield* service.list()).map((view) => view.nextStep), ["直したら、Task の計画からもう一度頼んでください"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("書き込んだあとの応答を受け取れず書けたか分からないなら、断られたにせず、書き込み先で確かめるよう案内する", () => {
    const { executed, layer } = layerWith({ outcome: { ok: false, kind: "書けたか分からない", message: "GitHub からの応答を受け取れませんでした" } });
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      yield* service.approve(reply.ok ? reply.value.id : "");
      const [write] = yield* writes.all();
      assert.deepStrictEqual([write?.stage, write?.failure?.kind], ["失敗", "書けたか確かめられない"]);
      assert.strictEqual((yield* taskOf).brief, CHECK_AT_TARGET_BRIEF);
      assert.strictEqual(executed.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("計画の中身（paramsJson）が JSON として読めなければ、書き込みを頼めない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedWith('{"method":"rebase"');
      assert.deepStrictEqual(yield* (yield* WriteService).requestFromItem("t1", "a1"), { ok: false, reason: "書き込む中身を読めません" });
      assert.deepStrictEqual(yield* writes.all(), []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("計画の中身が操作の形に合わない（想定外の merge の方法）なら、書き込みを頼めない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedWith('{"method":"fast-forward"}');
      assert.deepStrictEqual(yield* (yield* WriteService).requestFromItem("t1", "a1"), { ok: false, reason: "書き込む中身を読めません" });
      assert.deepStrictEqual(yield* writes.all(), []);
    }).pipe(Effect.provide(layer));
  });

  /** Claude Code の作業の後にアプリが計画へ足す書き込み（push・draft の PR）の Action Item を持つ Task を置く */
  const seedFixWrite = (subjectUri: string, operation: string, paramsJson: string) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "直した内容を書き込む", effort: "easy", due: null, completes: false, how: { type: "write", subjectUri, operation, paramsJson, trigger: "on_request" } }] }, () => "a1");
      yield* (yield* TaskStore).save(yield* revisePlan(yield* create({ id: "t1", title: "直す", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan));
    });

  it.effect("直した内容で draft の PR を作る Action Item は、書き込みを頼むと承認待ちになる", () => {
    const { layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: "c0ffee", summary: "draft の PR を作る", reason: null }) });
    return Effect.gen(function* () {
      yield* seedFixWrite("github://me@github.com/acme/app", "github.pull_request.draft", JSON.stringify({ runId: "r1", repository: "acme/app" }));
      const reply = yield* (yield* WriteService).requestFromItem("t1", "a1");
      assert.isTrue(reply.ok);
      assert.deepStrictEqual((yield* writes.all()).map((w) => [w.operation, w.stage, w.params]), [["github.pull_request.draft", "承認待ち", { runId: "r1", repository: "acme/app" }]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("直した内容を PR のブランチに push する Action Item は、書き込みを頼むと承認待ちになる", () => {
    const { layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: "c0ffee", summary: "push する", reason: null }) });
    return Effect.gen(function* () {
      yield* seedFixWrite("github://me@github.com/acme/app/pull/42", "github.push", JSON.stringify({ runId: "r1", repository: "acme/app" }));
      const reply = yield* (yield* WriteService).requestFromItem("t1", "a1");
      assert.isTrue(reply.ok);
      assert.deepStrictEqual((yield* writes.all()).map((w) => [w.operation, w.stage]), [["github.push", "承認待ち"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("push・draft の PR の中身に、どの作業の結果か（runId）がなければ、書き込みを頼めない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedFixWrite("github://me@github.com/acme/app", "github.pull_request.draft", JSON.stringify({ repository: "acme/app" }));
      assert.deepStrictEqual(yield* (yield* WriteService).requestFromItem("t1", "a1"), { ok: false, reason: "書き込む中身を読めません" });
      assert.deepStrictEqual(yield* writes.all(), []);
    }).pipe(Effect.provide(layer));
  });

  /** 呼ばれた回数を数え、skip 回目より後の問い合わせは gate が開くまで返さない（2 本の処理を問い合わせの途中で重ねるため） */
  const heldInspect = (inspection: Inspection, skip: number) => {
    const gate = Deferred.makeUnsafe<void>();
    const state = { calls: 0 };
    const inspectWith = () =>
      Effect.gen(function* () {
        state.calls++;
        if (state.calls > skip) yield* Deferred.await(gate);
        return inspection;
      });
    const bothWaiting = (n: number) =>
      Effect.gen(function* () {
        for (let i = 0; i < 1000 && state.calls < n; i++) yield* Effect.yieldNow;
        assert.isAtLeast(state.calls, n);
        yield* Deferred.succeed(gate, undefined);
      });
    return { inspectWith, bothWaiting };
  };

  it.effect("同じ書き込みを続けて 2 回承認しても、書き込み先には 1 回だけ書き込む", () => {
    const held = heldInspect({ ready: "書き込める", version: "abc", summary: "squash で merge する", reason: null }, 1);
    const { executed, layer } = layerWith({ inspectWith: held.inspectWith });
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      const id = reply.ok ? reply.value.id : "";
      const approving = yield* Effect.forkChild(Effect.all([service.approve(id), service.approve(id)], { concurrency: "unbounded" }));
      yield* held.bothWaiting(3);
      const replies = yield* Fiber.join(approving);
      assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
      assert.strictEqual(replies.filter((r) => r.ok).length, 1);
    }).pipe(Effect.provide(layer));
  });

  describe("完了したときにすること", () => {
    const seedWaiting = Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      let n = 0;
      const { plan } = fromDrafts(
        {
          type: "serial",
          items: [
            { title: "直す", effort: "easy", due: null, completes: true, how: { type: "human" } },
            { kind: "completionEffect", title: "PR を merge する", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: '{"method":"squash"}', version: "abc" },
            { kind: "completionEffect", title: "別の PR を merge する", subjectUri: "github://me@github.com/acme/app/pull/43", operation: "github.merge", paramsJson: '{"method":"squash"}', version: "abc" },
          ],
        },
        () => `n${++n}`,
      );
      const planned = yield* revisePlan(yield* create({ id: "t1", title: "直して merge する", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan);
      const waiting = yield* complete(planned, { kind: "user" }, "自分で完了にした", { effects: effectsFact(planned), added: "足した項目はすべて済んだ" });
      yield* (yield* TaskStore).save(waiting);
      return waiting;
    });

    // merge は版を持つので、計画を立てたときに見せた版（abc）のまま、書き込み先が答える
    const shownVersion = () => ({ ready: "書き込める", version: "abc", summary: "merge", reason: null }) as const;
    const effectOf = (id: string) => Effect.map(taskOf, (task) => effectsOf(task.plan!).find((effect) => effect.id === id));

    it.effect("完了したときにすることがあれば、完了にすると完了待ちになり、まだ書き込まない", () => {
      const { executed, layer } = layerWith();
      return Effect.gen(function* () {
        assert.strictEqual((yield* seedWaiting).status, "完了待ち");
        assert.deepStrictEqual(executed, []);
      }).pipe(Effect.provide(layer));
    });

    it.effect("完了のボタンを押すと ☑ が付いているものだけ書き込み、すべて済んだら Task が終わる", () => {
      const { executed, layer } = layerWith({ inspect: shownVersion });
      return Effect.gen(function* () {
        yield* seedWaiting;
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        assert.deepStrictEqual(yield* service.confirmCompletion("t1", yield* shownNow), { ok: true, value: null });
        assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
        const task = yield* taskOf;
        assert.deepStrictEqual({ status: task.status, closure: task.closure }, { status: "終わった", closure: { outcome: "done", reason: "自分で完了にした" } });
      }).pipe(Effect.provide(layer));
    });

    it.effect(specOf(ProposalSpec.withdraw) + ": 完了待ちから終わったら、その Task を寄せ先にした提案を取り下げる", () => {
      const { layer } = layerWith({ inspect: shownVersion });
      return Effect.gen(function* () {
        yield* seedWaiting;
        yield* proposals.save(yield* propose({ id: "p1", kind: "既存の Task に足す", title: "告知する", brief: "頼まれた", targetTaskId: "t1", sourceItemId: "s9", judgment: "j" }, { kind: "agent" }));
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        yield* service.confirmCompletion("t1", yield* shownNow);
        assert.strictEqual((yield* taskOf).status, "終わった");
        assert.deepStrictEqual(Option.map(yield* proposals.find("p1"), (p) => p.status), Option.some("取り下げた"));
      }).pipe(Effect.provide(layer));
    });

    it.effect("見せたあとにチェックリストが変わっていたら、書き込まずに断る（見せ直す）", () => {
      const { executed, layer } = layerWith();
      return Effect.gen(function* () {
        yield* seedWaiting;
        const service = yield* WriteService;
        const shown = yield* shownNow;
        yield* service.effectAction("t1", "n3", "uncheck");
        assert.deepStrictEqual(yield* service.confirmCompletion("t1", shown), { ok: false, reason: "見せたチェックリストが今も同じときだけ（見せたあとに足された・取りやめたものがあれば、見せ直す）" });
        assert.deepStrictEqual(executed, []);
      }).pipe(Effect.provide(layer));
    });

    it.effect("書き込めなかったものは完了待ちに残り、もう一度頼んで書けたら終わる", () => {
      let ok = false;
      const { executed, layer } = layerWith({ inspect: shownVersion, outcomeOf: () => (ok ? { ok: true } : { ok: false, kind: "書き込み先のエラー", message: "GitHub が断った" }) });
      return Effect.gen(function* () {
        yield* seedWaiting;
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        yield* service.confirmCompletion("t1", yield* shownNow);
        assert.strictEqual((yield* taskOf).status, "完了待ち");
        ok = true;
        yield* service.effectAction("t1", "n2", "retry");
        assert.strictEqual((yield* taskOf).status, "終わった");
        assert.strictEqual(executed.length, 2);
      }).pipe(Effect.provide(layer));
    });

    it.effect("見せたあとに版が変わっていたら（PR に commit が足された など）、書き込まずに書き込めなかったにする", () => {
      const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: "def", summary: "merge", reason: null }) });
      return Effect.gen(function* () {
        yield* seedWaiting;
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        yield* service.confirmCompletion("t1", yield* shownNow);
        assert.deepStrictEqual(executed, []);
        assert.strictEqual((yield* effectOf("n2"))?.delivery, "書き込めなかった");
        assert.strictEqual((yield* taskOf).status, "完了待ち");
      }).pipe(Effect.provide(layer));
    });

    it.effect("見せたときの版を持たずに保存した（版を持たせる前の）ものは、書き込み先が版を持つ（merge など）なら、版を確かめられないので書き込まない", () => {
      const { executed, layer } = layerWith();
      return Effect.gen(function* () {
        const waiting = yield* seedWaiting;
        const unversioned = { ...waiting.plan!, nodes: waiting.plan!.nodes.map((node) => (node.type === "effect" ? { ...node, effect: { ...node.effect, version: null } } : node)) };
        yield* (yield* TaskStore).save({ ...waiting, plan: unversioned });
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        yield* service.confirmCompletion("t1", yield* shownNow);
        assert.deepStrictEqual(executed, []);
        assert.strictEqual((yield* effectOf("n2"))?.delivery, "書き込めなかった");
        assert.strictEqual((yield* taskOf).status, "完了待ち");
      }).pipe(Effect.provide(layer));
    });

    it.effect("完了したときにすることが操作の形に合わない中身なら、書き込まずに書き込めなかったにする", () => {
      const { executed, layer } = layerWith({ inspect: shownVersion });
      return Effect.gen(function* () {
        const waiting = yield* seedWaiting;
        const broken = { ...waiting.plan!, nodes: waiting.plan!.nodes.map((node) => (node.type === "effect" ? { ...node, effect: { ...node.effect, params: null } } : node)) };
        yield* (yield* TaskStore).save({ ...waiting, plan: broken });
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        yield* service.confirmCompletion("t1", yield* shownNow);
        assert.deepStrictEqual(executed, []);
        assert.strictEqual((yield* effectOf("n2"))?.delivery, "書き込めなかった");
      }).pipe(Effect.provide(layer));
    });

    const heldExecute = () => {
      const gate = Deferred.makeUnsafe<WriteOutcome>();
      const state = { calls: 0 };
      const executeWith = () =>
        Effect.suspend(() => {
          state.calls++;
          return Deferred.await(gate);
        });
      const writing = (n: number) =>
        Effect.gen(function* () {
          for (let i = 0; i < 1000 && state.calls < n; i++) yield* Effect.yieldNow;
          assert.isAtLeast(state.calls, n);
        });
      return { executeWith, writing, release: (outcome: WriteOutcome) => Deferred.succeed(gate, outcome) };
    };

    it.effect("書き込み先へ書き込む前に、頼んだことを Task に残す（書き込んでいるあいだ、やらない・やり直すを断れるように）", () => {
      const held = heldExecute();
      const { layer } = layerWith({ inspect: shownVersion, executeWith: held.executeWith });
      return Effect.gen(function* () {
        yield* seedWaiting;
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        const confirming = yield* Effect.forkChild(service.confirmCompletion("t1", yield* shownNow));
        yield* held.writing(1);
        assert.strictEqual(inFlightOf(yield* taskOf), "頼んだものがある");
        yield* held.release({ ok: true });
        yield* Fiber.join(confirming);
        assert.strictEqual((yield* taskOf).status, "終わった");
      }).pipe(Effect.provide(layer));
    });

    it.effect("書き込み中にアプリが止まったら、起動したときにその完了したときにすることを書き込めなかったにし、書き込み先で確かめるよう Task に届ける", () => {
      const held = heldExecute();
      const { executed, layer } = layerWith({ inspect: shownVersion, executeWith: held.executeWith });
      return Effect.gen(function* () {
        yield* seedWaiting;
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        const confirming = yield* Effect.forkChild(service.confirmCompletion("t1", yield* shownNow));
        yield* held.writing(1);
        yield* Fiber.interrupt(confirming);
        yield* service.recover();
        assert.strictEqual((yield* effectOf("n2"))?.delivery, "書き込めなかった");
        assert.include((yield* taskOf).brief ?? "", "書けたか確かめられませんでした。書き込み先で確かめてください");
        assert.strictEqual(executed.length, 1);
      }).pipe(Effect.provide(layer));
    });

    it.effect("完了のボタンを続けて 2 回押しても、書き込み先には 1 回だけ書き込む", () => {
      const held = heldExecute();
      const { executed, layer } = layerWith({ inspect: shownVersion, executeWith: held.executeWith });
      return Effect.gen(function* () {
        yield* seedWaiting;
        const service = yield* WriteService;
        yield* service.effectAction("t1", "n3", "uncheck");
        const shown = yield* shownNow;
        const confirming = yield* Effect.forkChild(Effect.all([service.confirmCompletion("t1", shown), service.confirmCompletion("t1", shown)], { concurrency: "unbounded" }));
        yield* held.writing(1);
        for (let i = 0; i < 100; i++) yield* Effect.yieldNow;
        yield* held.release({ ok: true });
        const replies = yield* Fiber.join(confirming);
        assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
        assert.strictEqual(replies.filter((r) => r.ok).length, 1);
      }).pipe(Effect.provide(layer));
    });
  });

  describe("自動でやってよい範囲", () => {
    const seedAuto = (subjectUri: string, ownFact = false) =>
      Effect.gen(function* () {
        if (ownFact) {
          const item = yield* capture({ id: "s1", uri: subjectUri, url: null, stream: "通知", snapshot: { title: "PR", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
          yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
        }
        yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
        const { plan } = fromDrafts(
          { type: "serial", items: [{ title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri, operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "auto" } }] },
          () => "a1",
        );
        const task = yield* revisePlan(yield* create({ id: "t1", title: "merge する", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan);
        yield* (yield* TaskStore).save(ownFact ? { ...task, sourceItemIds: ["s1"] } : task);
      });

    it.effect("上限を決めていない操作は、外へは自動で書き込まない", () => {
      const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: null, summary: "merge", reason: null }) });
      return Effect.gen(function* () {
        yield* seedAuto("github://me@github.com/acme/app/pull/42");
        assert.deepStrictEqual(yield* (yield* WriteService).autoRun(), []);
        assert.deepStrictEqual(executed, []);
      }).pipe(Effect.provide(layer));
    });

    it.effect("上限を本番まで上げても、その Task の事実でない対象には自動で書き込まない", () => {
      const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: null, summary: "merge", reason: null }) });
      return Effect.gen(function* () {
        yield* seedAuto("github://me@github.com/acme/app/pull/42");
        const service = yield* WriteService;
        yield* allowMerge;
        assert.deepStrictEqual(yield* service.autoRun(), []);
        assert.deepStrictEqual(executed, []);
      }).pipe(Effect.provide(layer));
    });

    it.effect("版を持つ操作は、計画を立てたときの版を確かめられないので、自動では書き込まない（fail closed）", () => {
      const { executed, layer } = layerWith();
      return Effect.gen(function* () {
        yield* seedAuto("github://me@github.com/acme/app/pull/42");
        const service = yield* WriteService;
        yield* allowMerge;
        assert.deepStrictEqual(yield* service.autoRun(), []);
        assert.deepStrictEqual(executed, []);
      }).pipe(Effect.provide(layer));
    });

    it.effect("範囲に入り、その Task の事実そのもので、版を持たないなら、自動で 1 回だけ書き込み、そのときの上限を残す", () => {
      const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: null, summary: "merge", reason: null }) });
      return Effect.gen(function* () {
        yield* seedAuto("github://me@github.com/acme/app/pull/42", true);
        const service = yield* WriteService;
        yield* allowMerge;
        assert.deepStrictEqual(yield* service.autoRun(), ["t1"]);
        assert.deepStrictEqual(yield* service.autoRun(), []);
        assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
        const [write] = yield* writes.all();
        assert.deepStrictEqual(write?.approval?.policy, { operation: "github.merge", limit: "外への書き込み（本番）" });
        assert.strictEqual((yield* taskOf).status, "終わった");
      }).pipe(Effect.provide(layer));
    });

    it.effect("自動で頼んだ書き込みが失敗したら、次の取り込みでは自動で頼み直さない", () => {
      const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: null, summary: "merge", reason: null }), outcome: { ok: false, kind: "書き込み先のエラー", message: "GitHub が断った" } });
      return Effect.gen(function* () {
        yield* seedAuto("github://me@github.com/acme/app/pull/42", true);
        const service = yield* WriteService;
        yield* allowMerge;
        assert.deepStrictEqual(yield* service.autoRun(), ["t1"]);
        assert.strictEqual((yield* taskOf).status, "やること");
        assert.deepStrictEqual(yield* service.autoRun(), []);
        assert.strictEqual(executed.length, 1);
      }).pipe(Effect.provide(layer));
    });

    it.effect("自動の書き込みが 2 本同時に走っても、書き込み先には 1 回だけ書き込む", () => {
      const held = heldInspect({ ready: "書き込める", version: null, summary: "merge", reason: null }, 0);
      const { executed, layer } = layerWith({ inspectWith: held.inspectWith });
      return Effect.gen(function* () {
        yield* seedAuto("github://me@github.com/acme/app/pull/42", true);
        const service = yield* WriteService;
        yield* allowMerge;
        const running = yield* Effect.forkChild(Effect.all([service.autoRun(), service.autoRun()], { concurrency: "unbounded" }));
        yield* held.bothWaiting(2);
        yield* Fiber.join(running);
        assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
        assert.strictEqual((yield* writes.all()).length, 1);
      }).pipe(Effect.provide(layer));
    });

    it.effect("ない操作の上限は決められない", () => {
      const { layer } = layerWith();
      return Effect.gen(function* () {
        assert.deepStrictEqual(yield* (yield* WriteService).setLimit(null, "rm.rf", "調べる"), { ok: false, reason: "その操作はありません" });
      }).pipe(Effect.provide(layer));
    });

    it.effect("範囲には、つないでいる（つなぎ直しが要るを含む）アカウントごとにその Source の操作を並べ、アカウントに属さない操作は最後にまとめる", () => {
      const { layer } = layerWith();
      return Effect.gen(function* () {
        yield* accounts.save(accountOf("github-work", "github://work@github.com"));
        yield* accounts.save(accountOf("github-old", "github://old@github.com", "外した"));
        yield* accounts.save(accountOf("github-new", "github://new@github.com", "つないでいない"));
        yield* accounts.save(accountOf("gmail-me", "gmail://me@gmail.com", "つなぎ直しが要る"));
        const service = yield* WriteService;
        yield* service.setLimit("github-work", "github.merge", "外への書き込み（下書き）");
        assert.deepStrictEqual(
          (yield* service.autonomy()).map((group) => [group.account?.id ?? null, group.rows.map((row) => [row.operation, row.limit])]),
          [
            ["github-work", [["github.merge", "外への書き込み（下書き）"], ["github.push", null], ["github.pull_request.draft", null]]],
            ["gmail-me", []],
            [null, [["claude-code.fix", null]]],
          ],
        );
      }).pipe(Effect.provide(layer));
    });
  });
});

describe("アカウントごとの自動でやってよい範囲（autonomy-policy.spec）", () => {
  const WORK_PR = "github://work@github.com/acme/app/pull/42";
  const PRIVATE_PR = "github://me@github.com/me/dotfiles/pull/7";
  const seedAutoMerge = (taskId: string, subjectUri: string) =>
    Effect.gen(function* () {
      const item = yield* capture({ id: `s-${taskId}`, uri: subjectUri, url: null, stream: "通知", snapshot: { title: "PR", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
      yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: taskId });
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const { plan } = fromDrafts(
        { type: "serial", items: [{ title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri, operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "auto" } }] },
        () => `${taskId}-a1`,
      );
      const task = yield* revisePlan(yield* create({ id: taskId, title: "merge する", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan);
      yield* (yield* TaskStore).save({ ...task, sourceItemIds: [`s-${taskId}`] });
    });
  const versionless = () => ({ ready: "書き込める" as const, version: null, summary: "merge", reason: null });

  it.effect("会社の GitHub だけ merge を自動にすると、会社の PR は自動で merge し、私用の PR は承認を待つ", () => {
    const { executed, layer } = layerWith({ inspect: versionless });
    return Effect.gen(function* () {
      yield* accounts.save(accountOf("github-work", "github://work@github.com"));
      yield* accounts.save(accountOf("github-me", "github://me@github.com"));
      yield* seedAutoMerge("work", WORK_PR);
      yield* seedAutoMerge("mine", PRIVATE_PR);
      const service = yield* WriteService;
      yield* service.setLimit("github-work", "github.merge", "外への書き込み（本番）");
      assert.deepStrictEqual(yield* service.autoRun(), ["work"]);
      assert.deepStrictEqual(executed, [WORK_PR]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("書き込む先を持つ、つないでいるアカウントが分からなければ、ほかのアカウントで自動にしていても自動では書き込まない", () => {
    const { executed, layer } = layerWith({ inspect: versionless });
    return Effect.gen(function* () {
      yield* accounts.save(accountOf("github-work", "github://work@github.com"));
      yield* accounts.save(accountOf("github-me", "github://me@github.com", "つなぎ直しが要る"));
      yield* seedAutoMerge("mine", PRIVATE_PR);
      yield* seedAutoMerge("other", "github://someone@github.com/x/y/pull/1");
      const service = yield* WriteService;
      yield* service.setLimit("github-work", "github.merge", "外への書き込み（本番）");
      yield* service.setLimit("github-me", "github.merge", "外への書き込み（本番）");
      assert.deepStrictEqual(yield* service.autoRun(), []);
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("アカウントごとに持つ前に操作ごとに保存した merge の上限は、どのアカウントにも当てない（fail closed）", () => {
    const { executed, layer } = layerWith({ inspect: versionless });
    return Effect.gen(function* () {
      yield* accounts.save(accountOf("github-work", "github://work@github.com"));
      yield* seedAutoMerge("work", WORK_PR);
      yield* policies.save({ id: "current", policy: { limits: [{ operation: "github.merge", limit: "外への書き込み（本番）" }] } });
      const service = yield* WriteService;
      assert.deepStrictEqual(yield* service.autoRun(), []);
      assert.deepStrictEqual(executed, []);
      assert.deepStrictEqual((yield* service.autonomy())[0]?.rows.map((row) => row.limit), [null, null, null]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("保存してある範囲に読めない行があれば、黙って捨てずに壊れているとする", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* (yield* DocumentStore).put("autonomy-policy", "current", JSON.stringify({ id: "current", policy: { limits: [{ account: 1, operation: "github.merge", limit: "外への書き込み（本番）" }] } }));
      const error = yield* Effect.flip((yield* WriteService).autonomy());
      assert.strictEqual(error._tag, "StoreCorrupted");
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(AutonomySpec.setOperationLimit, "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ"), () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* accounts.save(accountOf("github-old", "github://old@github.com", "外した"));
      const service = yield* WriteService;
      assert.deepStrictEqual(yield* service.setLimit("github-old", "github.merge", "外への書き込み（本番）"), {
        ok: false,
        reason: "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ",
      });
      assert.deepStrictEqual(yield* service.setLimit("github-none", "github.merge", "外への書き込み（本番）"), { ok: false, reason: "アカウントが見つかりません" });
    }).pipe(Effect.provide(layer));
  });

  it.effect(specOf(AutonomySpec.setOperationLimit, "そのアカウントの Source が持つ操作だけ"), () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* accounts.save(accountOf("gmail-me", "gmail://me@gmail.com"));
      yield* accounts.save(accountOf("github-work", "github://work@github.com"));
      const service = yield* WriteService;
      assert.deepStrictEqual(yield* service.setLimit("gmail-me", "github.merge", "外への書き込み（本番）"), { ok: false, reason: "そのアカウントの Source が持つ操作だけ" });
      assert.deepStrictEqual(yield* service.setLimit("github-work", "claude-code.fix", "調べる"), { ok: false, reason: "そのアカウントの Source が持つ操作だけ" });
    }).pipe(Effect.provide(layer));
  });
});

describe("切り出した・まとめた書き込みの Action Item（PR #46 のレビュー）", () => {
  it.effect("承認待ちの書き込みの Action Item を切り出してから承認すると、移した先の項目が済む", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      let n = 0;
      const { plan } = fromDrafts(
        {
          type: "parallel",
          items: [
            { title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "on_request" } },
            { title: "請求書を作る", effort: "easy", due: null, completes: true, how: { type: "human" } },
          ],
        },
        () => `x1-a${++n}`,
      );
      yield* (yield* TaskStore).save(yield* revisePlan(yield* create({ id: "x1", title: "PR を merge する", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan));
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("x1", "x1-a1");
      const split = yield* (yield* TaskService).command({ _tag: "SplitOut", id: "x1", itemIds: ["x1-a1"], title: "merge する" });
      const done = yield* service.approve(requested.ok ? requested.value.id : "");
      assert.deepStrictEqual(done.ok ? done.value.stage : done, "書き込んだ");
      assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
      const moved = Option.getOrThrow(yield* (yield* TaskStore).find(split.ok ? split.value.id : ""));
      assert.deepStrictEqual(itemsOf(moved.plan!).map((item) => [item.id, item.status]), [["x1-a1", "済んだ"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("自動の書き込みに一度失敗した項目をまとめても、まとめ先で自動で書き込み直さない", () => {
    const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: null, summary: "merge", reason: null }), outcome: { ok: false, kind: "書き込み先のエラー", message: "GitHub が断った" } });
    return Effect.gen(function* () {
      const item = yield* capture({ id: "s1", uri: "github://me@github.com/acme/app/pull/42", url: null, stream: "通知", snapshot: { title: "PR", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
      yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const { plan } = fromDrafts(
        { type: "serial", items: [{ title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "auto" } }] },
        () => "x1-a1",
      );
      const store = yield* TaskStore;
      yield* store.save({ ...(yield* revisePlan(yield* create({ id: "x1", title: "merge する", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan)), sourceItemIds: ["s1"] });
      yield* store.save(yield* create({ id: "x2", title: "リリースする", actor: { kind: "user" }, origin: "手で足した" }));
      const service = yield* WriteService;
      yield* allowMerge;
      yield* service.autoRun();
      const merged = yield* (yield* TaskService).command({ _tag: "MergeInto", id: "x1", into: "x2" });
      assert.isTrue(merged.ok);
      assert.deepStrictEqual(yield* service.autoRun(), []);
      assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
    }).pipe(Effect.provide(layer));
  });
});

describe("選び直しでやらなくなった書き込みの Action Item（PR #50 のレビュー）", () => {
  it.effect("前の枝の書き込みが承認待ちのまま選び直すと、その書き込みを取りやめ、承認しても書き込まない", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      let n = 0;
      const merge = { title: "merge する", effort: "easy" as const, due: null, completes: true, how: { type: "write" as const, subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "on_request" as const } };
      const close = { title: "閉じる", effort: "easy" as const, due: null, completes: true, how: { type: "human" as const } };
      const { plan } = fromDrafts(
        {
          type: "serial",
          items: [
            {
              title: "merge するか決める",
              effort: "easy",
              due: null,
              completes: false,
              how: { type: "decision", kind: "選ぶ", question: "merge するか", howToCheck: null, options: [{ label: "merge する", then: { type: "planned", plan: { type: "serial", items: [merge] } } }, { label: "閉じる", then: { type: "planned", plan: { type: "serial", items: [close] } } }] },
            },
          ],
        },
        () => `r${++n}`,
      );
      yield* (yield* TaskStore).save(yield* revisePlan(yield* create({ id: "t1", title: "PR を merge する", actor: { kind: "user" }, origin: "手で足した" }), { kind: "agent" }, plan));
      const planner = yield* Planner;
      yield* planner.act("t1", { _tag: "ChooseOption", itemId: "r1", option: 0 });
      const mergeId = itemsOf((yield* taskOf).plan!).find((item) => item.definition.title === "merge する")!.id;
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("t1", mergeId);
      yield* planner.act("t1", { _tag: "RechooseOption", itemId: "r1", option: 1 });
      yield* service.withdrawSkipped("t1");
      const writeId = requested.ok ? requested.value.id : "";
      assert.strictEqual(Option.getOrThrow(yield* writes.find(writeId)).stage, "取りやめた");
      assert.deepStrictEqual(yield* service.approve(writeId), { ok: false, reason: "確認中のときだけ" });
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });
});

describe("Task をやらないことにした・終えた書き込みの Action Item（task.spec の dismiss → action-item の skip → write の withdraw）", () => {
  const STALE = "やらなくなった Action Item・終わった Task の書き込みなので、取りやめました";

  it.effect("やらないことにしたら、承認待ちの書き込みを取りやめる", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("t1", "a1");
      yield* (yield* TaskService).command({ _tag: "DismissTask", id: "t1" });
      yield* service.withdrawSkipped("t1");
      assert.strictEqual(Option.getOrThrow(yield* writes.find(requested.ok ? requested.value.id : "")).stage, "取りやめた");
      assert.deepStrictEqual(yield* service.list(), []);
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("やらないことにした Task の書き込みは、取りやめる前に承認しても書き込まない（fail closed）", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("t1", "a1");
      yield* (yield* TaskService).command({ _tag: "DismissTask", id: "t1" });
      const writeId = requested.ok ? requested.value.id : "";
      assert.deepStrictEqual(yield* service.approve(writeId), { ok: false, reason: STALE });
      assert.strictEqual(Option.getOrThrow(yield* writes.find(writeId)).stage, "取りやめた");
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("自分で完了にして終わった Task の書き込みも、承認しても書き込まない（fail closed）", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("t1", "a1");
      yield* (yield* TaskService).command({ _tag: "CompleteTask", id: "t1" });
      assert.strictEqual((yield* taskOf).status, "終わった");
      assert.deepStrictEqual(yield* service.approve(requested.ok ? requested.value.id : ""), { ok: false, reason: STALE });
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });
});

describe("計画を立て直して外れた書き込みの Action Item（action-item.spec の skip「計画を立て直して外れた」→ write の withdraw）", () => {
  it.effect("立て直す前の計画の書き込みが承認待ちなら取りやめ、承認しても書き込まない", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("t1", "a1");
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "読む", effort: "easy", due: null, completes: true, how: { type: "human" } }] }, () => "b1");
      yield* (yield* TaskStore).save(yield* revisePlan(yield* taskOf, { kind: "agent" }, plan));
      yield* service.withdrawSkipped("t1");
      const writeId = requested.ok ? requested.value.id : "";
      assert.strictEqual(Option.getOrThrow(yield* writes.find(writeId)).stage, "取りやめた");
      assert.deepStrictEqual(yield* service.approve(writeId), { ok: false, reason: "確認中のときだけ" });
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });
});

describe(specOf(AccountSpec.remove), () => {
  it.effect("アカウントを外したら、そのアカウントへの承認待ちの書き込みを取りやめる（ほかのアカウントへの書き込みは残す）", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("t1", "a1");
      const writeId = requested.ok ? requested.value.id : "";
      const other = Option.getOrThrow(yield* writes.find(writeId));
      yield* writes.save({ ...other, id: "other", subject: { uri: "github://someone@github.com/acme/app/pull/42" } });
      yield* service.forgetAccount("github://me@github.com");
      assert.strictEqual(Option.getOrThrow(yield* writes.find(writeId)).stage, "取りやめた");
      assert.strictEqual(Option.getOrThrow(yield* writes.find("other")).stage, "承認待ち");
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("書き込み中の書き込みは、アカウントを外したとして失敗にし、Task に書き込めなかったことが届く", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const service = yield* WriteService;
      const requested = yield* service.requestFromItem("t1", "a1");
      const writeId = requested.ok ? requested.value.id : "";
      const asked = Option.getOrThrow(yield* writes.find(writeId));
      yield* writes.save({ ...asked, stage: "書き込み中", approval: { by: "ユーザーが確かめた", at: "2026-11-28T00:00:00Z", policy: null } });
      yield* service.forgetAccount("github://me@github.com");
      const failed = Option.getOrThrow(yield* writes.find(writeId));
      assert.deepStrictEqual([failed.stage, failed.failure?.kind], ["失敗", "アカウントを外した"]);
      assert.strictEqual((yield* taskOf).brief, "書き込めなかった（アカウントを外した）。直してから、もう一度頼む");
    }).pipe(Effect.provide(layer));
  });
});

describe("計画を立てたときの版のまま、自動で書き込む（action-definition.value.ts の write「この中身と版のまま自動で書き込む」）", () => {
  const seedVersioned = Effect.gen(function* () {
    const subjectUri = "github://me@github.com/acme/app/pull/42";
    const item = yield* capture({ id: "s1", uri: subjectUri, url: null, stream: "通知", snapshot: { title: "PR", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    const { plan } = fromDrafts(
      { type: "serial", items: [{ title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri, operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "auto", version: "abc" } }] },
      () => "a1",
    );
    const task = yield* revisePlan(yield* create({ id: "t1", title: "PR を merge する", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s1"] }), { kind: "agent" }, plan);
    yield* (yield* TaskStore).save(task);
    yield* allowMerge;
  });

  it.effect("計画を立てたときの版が今も同じなら、範囲に入る merge を自動で書き込む", () => {
    const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: "abc", summary: "merge", reason: null }) });
    return Effect.gen(function* () {
      yield* seedVersioned;
      yield* (yield* WriteService).autoRun();
      assert.deepStrictEqual(executed, ["github://me@github.com/acme/app/pull/42"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("計画を立てたあとに版が変わっていたら、自動では書き込まない（ユーザーが頼むまで待つ）", () => {
    const { executed, layer } = layerWith({ inspect: () => ({ ready: "書き込める", version: "def", summary: "merge", reason: null }) });
    return Effect.gen(function* () {
      yield* seedVersioned;
      yield* (yield* WriteService).autoRun();
      assert.deepStrictEqual(executed, []);
    }).pipe(Effect.provide(layer));
  });
});

describe("書き込む対象の事実を、ほかの開いている Task も持っていれば、承認の画面で知らせる（write.spec）", () => {
  const PR = "github://me@github.com/acme/app/pull/42";
  const seedShared = Effect.gen(function* () {
    yield* seed;
    const item = yield* capture({ id: "s1", uri: PR, url: null, stream: "通知", snapshot: { title: "PR", author: "alice", fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "a", externalId: "pr42" });
    const store = yield* TaskStore;
    yield* store.save({ ...(yield* taskOf), sourceItemIds: ["s1"] });
    const other = yield* create({ id: "t2", title: "リリースノートを書く", actor: { kind: "user" }, origin: "手で足した" });
    yield* store.save({ ...other, sourceItemIds: ["s1"] });
    const finished = yield* create({ id: "t3", title: "先週のリリース", actor: { kind: "user" }, origin: "手で足した" });
    yield* store.save({ ...finished, sourceItemIds: ["s1"], status: "終わった", closure: { outcome: "done", reason: "完了条件を満たした" } });
  });

  it.effect("承認待ちの書き込みに、同じ事実を持つほかの開いている Task（id と題）を添える。頼んだ Task と終わった Task は出さない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedShared;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      assert.deepStrictEqual(reply.ok ? reply.value.sharedWith : reply, [{ id: "t2", title: "リリースノートを書く" }]);
      assert.deepStrictEqual((yield* service.list()).map((w) => w.sharedWith), [[{ id: "t2", title: "リリースノートを書く" }]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("ほかの Task が持っていても、知らせるだけで、承認すれば書き込む", () => {
    const { executed, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seedShared;
      const service = yield* WriteService;
      const reply = yield* service.requestFromItem("t1", "a1");
      const done = yield* service.approve(reply.ok ? reply.value.id : "");
      assert.strictEqual(done.ok ? done.value.stage : done.reason, "書き込んだ");
      assert.deepStrictEqual(executed, [PR]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("対象の事実をまだ取り込んでいなければ、知らせる Task はない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed;
      const reply = yield* (yield* WriteService).requestFromItem("t1", "a1");
      assert.deepStrictEqual(reply.ok ? reply.value.sharedWith : reply, []);
    }).pipe(Effect.provide(layer));
  });
});
