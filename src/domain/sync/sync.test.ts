import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Schema } from "effect";
import * as Spec from "../../../specs/sync.spec.ts";
import { accountIdOf, confirmRemoval, end, fail, interrupt, massRemoval, notifyFailure, recoversByWaiting, reject, rejectRemoval, rescope, resetCursor, restart, resume, start, startSync, succeed, Sync as SyncSchema, type Sync } from "./sync.js";

const app = { kind: "app" } as const;
const source = { kind: "source" } as const;
const user = { kind: "user" } as const;
const NOW = "2026-11-28T00:00:00.000Z";
const LATER = "2026-11-28T00:01:00.000Z";
const denied = <A, E extends { readonly reason: string }>(effect: Effect.Effect<A, E>) => Effect.map(Effect.flip(effect), (error) => error.reason);

const waiting = () => startSync(app, "github-work", "通知", NOW);
const running = () => Effect.flatMap(waiting(), (s) => start(s, app, NOW));
const confirming = () => Effect.flatMap(running(), (s) => succeed(s, source, "一度に大量に消えた", { n: 1 }, LATER, NOW));
const paused = () => Effect.flatMap(running(), (s) => reject(s, source));
const removed = () => Effect.flatMap(waiting(), (s) => end(s, app));

describe("Sync を始める（spec の initial）", () => {
  it.effect("アカウントをつないだら、カーソルなしで、すぐ初めの取り込みをする", () =>
    Effect.gen(function* () {
      const sync = yield* waiting();
      assert.deepStrictEqual([sync.status, sync.cursor, sync.nextRunAt], ["待っている", null, NOW]);
    }));
});

describe("取り込みの記録は、アカウント×種類ごとに 1 つ（spec の Sync）", () => {
  it.effect("同じアカウントのほかの種類の記録は、別の ID で持ち、どのアカウントの取り込みかを記録に持つ", () =>
    Effect.gen(function* () {
      const sync = yield* startSync(app, "slack-acme", "メンション・DM・返信", NOW, "slack-acme/メンション・DM・返信");
      assert.deepStrictEqual([sync.id, accountIdOf(sync), sync.stream], ["slack-acme/メンション・DM・返信", "slack-acme", "メンション・DM・返信"]);
    }));

  it("アカウントを持つ前に保存した記録は、ID をアカウントとして読む（種類が 1 つだったころの記録をそのまま読む）", () => {
    const old = Schema.decodeUnknownSync(SyncSchema)({ id: "github-work", cursor: { since: "x" }, nextRunAt: NOW, failures: 0, lastError: null });
    assert.deepStrictEqual([accountIdOf(old), old.stream], ["github-work", "通知"]);
  });
});

describe(specOf(Spec.start), () => {
  it.effect(specOf(Spec.start, "アプリだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(start(yield* waiting(), source, NOW)), "アプリだけ"); }));
  it.effect(specOf(Spec.start, "待っているときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(start(yield* running(), app, NOW)), "待っているときだけ"); }));
  it.effect(specOf(Spec.start, "次に取りに行く時刻を過ぎたときだけ"), () =>
    Effect.gen(function* () {
      const sync = yield* waiting();
      assert.strictEqual(yield* denied(start({ ...sync, nextRunAt: LATER }, app, NOW)), "次に取りに行く時刻を過ぎたときだけ");
    }));
});

describe(specOf(Spec.succeed), () => {
  it.effect("取り込めたら、カーソルを進め、失敗の理由を消して、次の回を待つ", () =>
    Effect.gen(function* () {
      const done = yield* succeed(yield* running(), source, "ふつう", { n: 1 }, LATER, NOW);
      assert.deepStrictEqual([done.status, done.cursor, done.nextRunAt, done.lastError, done.failures], ["待っている", { n: 1 }, LATER, null, 0]);
    }));
  it.effect("一度に大量に消えたら、カーソルを進めずにユーザーに確かめる", () =>
    Effect.gen(function* () {
      const held = yield* confirming();
      assert.deepStrictEqual([held.status, held.cursor], ["ユーザー待ち", null]);
    }));
  it.effect(specOf(Spec.succeed, "Source だけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(succeed(yield* running(), app, "ふつう", null, LATER, NOW)), "Source だけ"); }));
  it.effect(specOf(Spec.succeed, "取り込んでいるときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(succeed(yield* waiting(), source, "ふつう", null, LATER, NOW)), "取り込んでいるときだけ"); }));
});

describe(specOf(Spec.fail), () => {
  it.effect("取り込めなかったら、カーソルは進めず、理由と続いた回数を残す", () =>
    Effect.gen(function* () {
      const failed = yield* fail(yield* running(), source, "ネットワーク", LATER);
      assert.deepStrictEqual([failed.status, failed.cursor, failed.lastError, failed.failures], ["待っている", null, "ネットワーク", 1]);
    }));
  it.effect("Source が理由のコードを言ったら残し、取り込めたら消す", () =>
    Effect.gen(function* () {
      const failed = yield* fail(yield* running(), source, "Source のエラー", LATER, "missing_argument");
      const recovered = yield* succeed(yield* start(failed, app, LATER), source, "ふつう", null, LATER, LATER);
      assert.deepStrictEqual([failed.errorCode, recovered.errorCode], ["missing_argument", null]);
    }));
  it.effect("コードを言わなかった失敗は、前の失敗のコードを持ち越さない", () =>
    Effect.gen(function* () {
      const first = yield* fail(yield* running(), source, "Source のエラー", LATER, "missing_argument");
      const second = yield* fail(yield* start(first, app, LATER), source, "ネットワーク", LATER);
      assert.strictEqual(second.errorCode, null);
    }));
  it("コードを持つ前に保存した記録は、コードなしとして読む", () => {
    const legacy = Schema.decodeUnknownSync(SyncSchema)({ id: "github-work", status: "待っている", stream: "通知", cursor: null, nextRunAt: NOW, failures: 2, lastError: "Source のエラー" });
    assert.strictEqual(legacy.errorCode, null);
  });
  it.effect(specOf(Spec.fail, "Source だけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(fail(yield* running(), app, "ネットワーク", LATER)), "Source だけ"); }));
  it.effect(specOf(Spec.fail, "取り込んでいるときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(fail(yield* waiting(), source, "ネットワーク", LATER)), "取り込んでいるときだけ"); }));
});

describe(specOf(Spec.resetCursor), () => {
  it.effect("カーソルを捨てて、すぐ初めの取り込みからやり直す", () =>
    Effect.gen(function* () {
      const reset = yield* resetCursor({ ...(yield* running()), cursor: { n: 9 } }, source, NOW);
      assert.deepStrictEqual([reset.status, reset.cursor, reset.nextRunAt], ["待っている", null, NOW]);
    }));
  it.effect("捨てたあとの初めの取り込みで突き合わせることを覚えておき、取り込めたら忘れる", () =>
    Effect.gen(function* () {
      const reset = yield* resetCursor(yield* running(), source, NOW);
      const next = yield* succeed(yield* start(reset, app, NOW), source, "ふつう", { n: 1 }, LATER, NOW);
      assert.deepStrictEqual([reset.reconcile, next.reconcile], [true, false]);
    }));
  it.effect(specOf(Spec.resetCursor, "Source だけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(resetCursor(yield* running(), app, NOW)), "Source だけ"); }));
  it.effect(specOf(Spec.resetCursor, "取り込んでいるときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(resetCursor(yield* waiting(), source, NOW)), "取り込んでいるときだけ"); }));
});

describe(specOf(Spec.confirmRemoval), () => {
  it.effect("確かめて反映したら、カーソルを進める", () =>
    Effect.gen(function* () {
      const confirmed = yield* confirmRemoval(yield* confirming(), user, LATER, LATER);
      assert.deepStrictEqual([confirmed.status, confirmed.cursor, confirmed.pending], ["待っている", { n: 1 }, null]);
    }));
  it.effect(specOf(Spec.confirmRemoval, "ユーザーだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(confirmRemoval(yield* confirming(), app, LATER, LATER)), "ユーザーだけ"); }));
  it.effect(specOf(Spec.confirmRemoval, "ユーザー待ちのときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(confirmRemoval(yield* waiting(), user, LATER, LATER)), "ユーザー待ちのときだけ"); }));
});

describe(specOf(Spec.rejectRemoval), () => {
  it.effect("間違いだとしたら、反映もカーソルも進めずに止める", () =>
    Effect.gen(function* () {
      const rejected = yield* rejectRemoval(yield* confirming(), user);
      assert.deepStrictEqual([rejected.status, rejected.cursor, rejected.pending, rejected.lastError], ["止めている", null, null, "想定外の応答"]);
    }));
  it.effect(specOf(Spec.rejectRemoval, "ユーザーだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(rejectRemoval(yield* confirming(), app)), "ユーザーだけ"); }));
  it.effect(specOf(Spec.rejectRemoval, "ユーザー待ちのときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(rejectRemoval(yield* waiting(), user)), "ユーザー待ちのときだけ"); }));
});

describe(specOf(Spec.reject), () => {
  it.effect("トークンが通らなければ、止める", () => Effect.gen(function* () { assert.deepStrictEqual([(yield* paused()).status, (yield* paused()).lastError], ["止めている", "トークンが通らない"]); }));
  it.effect(specOf(Spec.reject, "Source だけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(reject(yield* running(), app)), "Source だけ"); }));
  it.effect(specOf(Spec.reject, "取り込んでいるときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(reject(yield* waiting(), source)), "取り込んでいるときだけ"); }));
});

describe(specOf(Spec.interrupt), () => {
  it.effect("取り込んでいるまま残っていたら、カーソルは進めずにすぐやり直す", () =>
    Effect.gen(function* () {
      const back = yield* interrupt(yield* running(), app, NOW);
      assert.deepStrictEqual([back.status, back.nextRunAt], ["待っている", NOW]);
    }));
  it.effect(specOf(Spec.interrupt, "アプリだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(interrupt(yield* running(), source, NOW)), "アプリだけ"); }));
  it.effect(specOf(Spec.interrupt, "取り込んでいるときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(interrupt(yield* waiting(), app, NOW)), "取り込んでいるときだけ"); }));
});

describe(specOf(Spec.resume), () => {
  it.effect("つなぎ直したら、すぐ取りに行く", () => Effect.gen(function* () { assert.deepStrictEqual([(yield* resume(yield* paused(), app, NOW)).status], ["待っている"]); }));
  it.effect(specOf(Spec.resume, "アプリだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(resume(yield* paused(), user, NOW)), "アプリだけ"); }));
  it.effect(specOf(Spec.resume, "止めているときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(resume(yield* waiting(), app, NOW)), "止めているときだけ"); }));
});

describe(specOf(Spec.end), () => {
  it.effect("外したら取り込まない（カーソルは残す）", () =>
    Effect.gen(function* () {
      const ended = yield* end({ ...(yield* waiting()), cursor: { n: 3 } }, app);
      assert.deepStrictEqual([ended.status, ended.cursor], ["外した", { n: 3 }]);
    }));
  it.effect(specOf(Spec.end, "アプリだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(end(yield* waiting(), user)), "アプリだけ"); }));
  it.effect(specOf(Spec.end, "外していないときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(end(yield* removed(), app)), "外していないときだけ"); }));
});

describe(specOf(Spec.restart), () => {
  it.effect("外したのを戻したら、続きから取り込む", () => Effect.gen(function* () { assert.strictEqual((yield* restart(yield* removed(), app, NOW)).status, "待っている"); }));
  it.effect(specOf(Spec.restart, "アプリだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(restart(yield* removed(), user, NOW)), "アプリだけ"); }));
  it.effect(specOf(Spec.restart, "外したときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(restart(yield* waiting(), app, NOW)), "外したときだけ"); }));
});

describe(specOf(Spec.rescope), () => {
  it.effect("範囲が変わったら、カーソルを捨てて初めの取り込みからやり直す", () =>
    Effect.gen(function* () {
      const rescoped = yield* rescope({ ...(yield* waiting()), cursor: { n: 3 }, nextRunAt: LATER }, app, NOW);
      assert.deepStrictEqual([rescoped.cursor, rescoped.nextRunAt], [null, NOW]);
    }));
  it.effect(specOf(Spec.rescope, "アプリだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(rescope(yield* waiting(), user, NOW)), "アプリだけ"); }));
  it.effect(specOf(Spec.rescope, "待っている・止めているときだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* denied(rescope(yield* running(), app, NOW)), "待っている・止めているときだけ"); }));
});

describe("判断表「一度に大量に消えたか」", () => {
  it("10 件以上で、あった件数の 5 割以上が一度に消えたら、大量に消えたとする", () => {
    assert.deepStrictEqual(
      [massRemoval(100, 3), massRemoval(12, 9), massRemoval(100, 60), massRemoval(20, 20), massRemoval(100, 30)],
      ["ふつう", "ふつう", "一度に大量に消えた", "一度に大量に消えた", "ふつう"],
    );
  });
});

describe("判断表「取り込めないことを知らせるか」", () => {
  it("3 回続けて取り込めなかったら知らせ、トークンが通らないなら 1 回目から知らせる", () => {
    assert.deepStrictEqual(
      [notifyFailure(1, "ネットワーク"), notifyFailure(2, "回数の上限"), notifyFailure(3, "ネットワーク"), notifyFailure(1, "トークンが通らない")],
      ["知らせない", "知らせない", "知らせる", "知らせる"],
    );
  });

  it("判断表「待てば直るか」: 回数の上限とネットワークは待てば直り、Source のエラーと想定外の応答は直らないかもしれない", () => {
    assert.deepStrictEqual(
      (["回数の上限", "ネットワーク", "Source のエラー", "想定外の応答"] as const).map(recoversByWaiting),
      ["待てば直る", "待てば直る", "直らないかもしれない", "直らないかもしれない"],
    );
  });
});

export type { Sync };

describe("最後に取り込めた時刻（spec の lastSucceededAt）", () => {
  it.effect(specOf(Spec.succeed) + "：取り込めたら、最後に取り込めた時刻を進める", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* waiting()).lastSucceededAt, null);
      const done = yield* succeed(yield* running(), source, "ふつう", { n: 1 }, LATER, NOW);
      assert.strictEqual(done.lastSucceededAt, NOW);
    }));

  it.effect(specOf(Spec.succeed) + "：一度に大量に消えたら、確かめるまで最後に取り込めた時刻を進めない", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* confirming()).lastSucceededAt, null);
    }));

  it.effect(specOf(Spec.fail) + "：取り込めなかったら、最後に取り込めた時刻はそのまま", () =>
    Effect.gen(function* () {
      const done = yield* succeed(yield* running(), source, "ふつう", { n: 1 }, LATER, NOW);
      const failed = yield* fail(yield* start(done, app, LATER), source, "ネットワーク", LATER);
      assert.strictEqual(failed.lastSucceededAt, NOW);
    }));

  it.effect(specOf(Spec.confirmRemoval) + "：大量に消えたのを確かめて反映したら、最後に取り込めた時刻を進める", () =>
    Effect.gen(function* () {
      const confirmed = yield* confirmRemoval(yield* confirming(), user, LATER, LATER);
      assert.strictEqual(confirmed.lastSucceededAt, LATER);
    }));

  it("最後に取り込めた時刻を持つ前に保存した記録は、まだ取り込めていないとして読む", () => {
    const old = Schema.decodeUnknownSync(SyncSchema)({ id: "github-work", cursor: null, nextRunAt: NOW, failures: 0, lastError: null });
    assert.strictEqual(old.lastSucceededAt, null);
  });
});
