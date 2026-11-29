import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect } from "effect";
import * as Spec from "../../../specs/watch-target.spec.ts";
import { addWaiter, check, drop, listed, nextInterval, pause, removeWaiter, resume, revisionChanged, startWatching, unlisted, type WatchTarget } from "./watch-target.js";

const sync = { kind: "sync" } as const;
const app = { kind: "app" } as const;
const NOW = "2026-11-28T00:00:00.000Z";
const LATER = "2026-11-28T00:10:00.000Z";
const uri = "github://me@github.com/acme/app/pull/42";
const item1 = { taskId: "t1", actionItemId: "a1" };
const item2 = { taskId: "t2", actionItemId: "a1" };
const MIN = 60 * 1000;
const reasonOf = <A, E extends { readonly reason: string }>(effect: Effect.Effect<A, E>) => Effect.map(Effect.flip(effect), (error) => error.reason);

const waiting = () => startWatching(sync, "待っている", uri, [item1], NOW);
const involved = () => startWatching(sync, "関わっている", uri, [], NOW);

describe("見張りを始める（watch-target.spec の initial）", () => {
  it.effect("待つ Action Item ができたら、最初の間隔ですぐ確かめる見張りを作る", () =>
    Effect.gen(function* () {
      const target = yield* waiting();
      assert.deepStrictEqual({ reason: target.reason, intervalMs: target.intervalMs, nextCheckAt: target.nextCheckAt, waitingItems: target.waitingItems }, { reason: "待っている", intervalMs: 5 * MIN, nextCheckAt: NOW, waitingItems: [item1] });
    }));

  it.effect("見張りを始められるのは同期だけ", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(startWatching(app, "待っている", uri, [item1], NOW)), "同期だけ");
    }));
});

describe(specOf(Spec.addWaiter), () => {
  it.effect("待つ Action Item を Task と Action Item の順に並べて持ち、間隔を最初に戻す", () =>
    Effect.gen(function* () {
      const slowed: WatchTarget = { ...(yield* startWatching(sync, "待っている", uri, [item2], NOW)), intervalMs: 40 * MIN, nextCheckAt: LATER };
      const added = yield* addWaiter(slowed, sync, item1, NOW);
      assert.deepStrictEqual({ items: added.waitingItems, intervalMs: added.intervalMs, nextCheckAt: added.nextCheckAt }, { items: [item1, item2], intervalMs: 5 * MIN, nextCheckAt: NOW });
    }));

  it.effect("関わっている対象に待つ Action Item が増えたら、理由は両方", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* addWaiter(yield* involved(), sync, item1, NOW)).reason, "両方");
    }));

  it.effect("すでに待っている Action Item なら、何もしない", () =>
    Effect.gen(function* () {
      const target = { ...(yield* waiting()), intervalMs: 40 * MIN };
      assert.deepStrictEqual(yield* addWaiter(target, sync, item1, NOW), target);
    }));

  it.effect(specOf(Spec.addWaiter, "同期だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(addWaiter(yield* waiting(), app, item2, NOW)), "同期だけ");
    }));
});

describe(specOf(Spec.removeWaiter), () => {
  it.effect("ほかに待っている Action Item がなく、関わっている対象でもなければ、見張らない", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* removeWaiter(yield* waiting(), sync, item1)).reason, "見張らない");
    }));

  it.effect("両方だったなら、関わっているに戻る", () =>
    Effect.gen(function* () {
      const both = yield* addWaiter(yield* involved(), sync, item1, NOW);
      assert.strictEqual((yield* removeWaiter(both, sync, item1)).reason, "関わっている");
    }));

  it.effect(specOf(Spec.removeWaiter, "同期だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(removeWaiter(yield* waiting(), app, item1)), "同期だけ");
    }));

  it.effect(specOf(Spec.removeWaiter, "その Action Item が待っているときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(removeWaiter(yield* waiting(), sync, item2)), "その Action Item が待っているときだけ");
    }));
});

describe(specOf(Spec.listed), () => {
  it.effect("見張らなくなった対象が一覧に現れたら、また見張る", () =>
    Effect.gen(function* () {
      const stopped = yield* removeWaiter(yield* waiting(), sync, item1);
      assert.strictEqual((yield* listed(stopped, sync, NOW)).reason, "関わっている");
    }));

  it.effect(specOf(Spec.listed, "同期だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(listed(yield* waiting(), app, NOW)), "同期だけ");
    }));

  it.effect(specOf(Spec.listed, "一覧に載っていないときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(listed(yield* involved(), sync, NOW)), "一覧に載っていないときだけ");
    }));
});

describe(specOf(Spec.unlisted), () => {
  it.effect("一覧から外れたら、すぐ確かめる。待っている Action Item がなければ、最後に確かめる", () =>
    Effect.gen(function* () {
      const target = { ...(yield* involved()), intervalMs: 60 * MIN, nextCheckAt: LATER };
      const out = yield* unlisted(target, sync, NOW);
      assert.deepStrictEqual({ reason: out.reason, intervalMs: out.intervalMs, nextCheckAt: out.nextCheckAt }, { reason: "最後に確かめる", intervalMs: 5 * MIN, nextCheckAt: NOW });
    }));

  it.effect(specOf(Spec.unlisted, "同期だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(unlisted(yield* involved(), app, NOW)), "同期だけ");
    }));

  it.effect(specOf(Spec.unlisted, "一覧に載っているときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(unlisted(yield* waiting(), sync, NOW)), "一覧に載っているときだけ");
    }));
});

describe(specOf(Spec.revisionChanged), () => {
  it.effect(specOf(Spec.revisionChanged, "同期だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(revisionChanged(yield* involved(), app, NOW)), "同期だけ");
    }));

  it.effect(specOf(Spec.revisionChanged, "一覧に載っている対象だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(revisionChanged(yield* waiting(), sync, NOW)), "一覧に載っている対象だけ");
    }));
});

describe(specOf(Spec.check), () => {
  it.effect("確かめたら、判断表で次の間隔を決め、その先に次の確認を置く", () =>
    Effect.gen(function* () {
      const checked = yield* check(yield* waiting(), sync, NOW, "変わらない", "open");
      assert.deepStrictEqual({ intervalMs: checked.intervalMs, nextCheckAt: checked.nextCheckAt, fingerprint: checked.fingerprint }, { intervalMs: 10 * MIN, nextCheckAt: "2026-11-28T00:10:00.000Z", fingerprint: "open" });
    }));

  it.effect("最後に確かめる対象は、確かめたら見張らない", () =>
    Effect.gen(function* () {
      const last = yield* unlisted(yield* involved(), sync, NOW);
      assert.strictEqual((yield* check(last, sync, NOW, "変わった", "merged")).reason, "見張らない");
    }));

  it.effect("分からない値があるときは、前に確かめた結果を引き継ぐ", () =>
    Effect.gen(function* () {
      const first = yield* check(yield* waiting(), sync, NOW, "変わった", "open");
      const unknown = yield* check({ ...first, nextCheckAt: NOW }, sync, NOW, "分からない値がある", null);
      assert.strictEqual(unknown.fingerprint, "open");
    }));

  it.effect(specOf(Spec.check, "同期だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(check(yield* waiting(), app, NOW, "変わらない", "open")), "同期だけ");
    }));

  it.effect(specOf(Spec.check, "見張っているときだけ"), () =>
    Effect.gen(function* () {
      const stopped = yield* removeWaiter(yield* waiting(), sync, item1);
      assert.strictEqual(yield* reasonOf(check(stopped, sync, NOW, "変わらない", "open")), "見張っているときだけ");
    }));

  it.effect(specOf(Spec.check, "止めていないときだけ（つなぎ直しが要るアカウントの対象は確かめない）"), () =>
    Effect.gen(function* () {
      const paused = yield* pause(yield* waiting(), app);
      assert.strictEqual(yield* reasonOf(check(paused, sync, NOW, "変わらない", "open")), "止めていないときだけ（つなぎ直しが要るアカウントの対象は確かめない）");
    }));

  it.effect(specOf(Spec.check, "次に確かめる時刻を過ぎたときだけ"), () =>
    Effect.gen(function* () {
      const checked = yield* check(yield* waiting(), sync, NOW, "変わらない", "open");
      assert.strictEqual(yield* reasonOf(check(checked, sync, NOW, "変わらない", "open")), "次に確かめる時刻を過ぎたときだけ");
    }));
});

describe("判断表「次の確認の間隔」（watch-target.spec）", () => {
  it("変わらなければ倍に延ばし、上限は関わっている対象 1 日・待っているだけの対象 1 時間", () => {
    assert.deepStrictEqual(
      [nextInterval(5 * MIN, "変わらない", "関わっている"), nextInterval(16 * 60 * MIN, "変わらない", "関わっている"), nextInterval(60 * MIN, "変わらない", "待っている"), nextInterval(60 * MIN, "変わらない", "両方")],
      [10 * MIN, 24 * 60 * MIN, 60 * MIN, 60 * MIN],
    );
  });

  it("変わったら最初に戻し、分からない値があるうちは延ばさない", () => {
    assert.deepStrictEqual([nextInterval(24 * 60 * MIN, "変わった", "関わっている"), nextInterval(60 * MIN, "分からない値がある", "関わっている")], [5 * MIN, 60 * MIN]);
  });
});

describe(specOf(Spec.pause), () => {
  it.effect(specOf(Spec.pause, "アプリだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(pause(yield* waiting(), sync)), "アプリだけ");
    }));

  it.effect(specOf(Spec.pause, "止めていないときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(pause(yield* pause(yield* waiting(), app), app)), "止めていないときだけ");
    }));
});

describe(specOf(Spec.resume), () => {
  it.effect("つないだら、すぐ確かめる", () =>
    Effect.gen(function* () {
      const paused = yield* pause({ ...(yield* waiting()), nextCheckAt: LATER }, app);
      const resumed = yield* resume(paused, app, NOW);
      assert.deepStrictEqual({ paused: resumed.paused, nextCheckAt: resumed.nextCheckAt }, { paused: false, nextCheckAt: NOW });
    }));

  it.effect(specOf(Spec.resume, "アプリだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(resume(yield* pause(yield* waiting(), app), sync, NOW)), "アプリだけ");
    }));

  it.effect(specOf(Spec.resume, "止めているときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(resume(yield* waiting(), app, NOW)), "止めているときだけ");
    }));
});

describe(specOf(Spec.drop), () => {
  it.effect("アカウントを外したら見張らず、待っている Action Item も手放す", () =>
    Effect.gen(function* () {
      const dropped = yield* drop(yield* waiting(), app);
      assert.deepStrictEqual({ reason: dropped.reason, waitingItems: dropped.waitingItems }, { reason: "見張らない", waitingItems: [] });
    }));

  it.effect(specOf(Spec.drop, "アプリだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(drop(yield* waiting(), sync)), "アプリだけ");
    }));

  it.effect(specOf(Spec.drop, "見張っているときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(drop(yield* drop(yield* waiting(), app), app)), "見張っているときだけ");
    }));
});
