import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect } from "effect";
import * as Spec from "../../../specs/recurring-task.spec.ts";
import { createNow, createOccurrence, defineRecurring, edit, pause, remove, resume, type RecurringContent } from "./recurring-task.js";

const user = { kind: "user" } as const;
const app = { kind: "app" } as const;
const reasonOf = <A, E extends { readonly reason: string }>(effect: Effect.Effect<A, E>) => Effect.map(Effect.flip(effect), (error) => error.reason);

const content: RecurringContent = {
  title: "請求書を送る",
  note: "",
  template: [{ title: "請求書を作って送る", effort: "normal", due: null, completes: true, how: { type: "human" } }],
  schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: 5 },
};
const defined = defineRecurring(user, { id: "rt1", ...content }, "見送る", "2026-11-01");

describe("決まりを作る（spec の initial）", () => {
  it.effect("直近の回を見送ったら、その回は作ったことにする", () =>
    Effect.gen(function* () {
      const task = yield* defined;
      assert.deepStrictEqual({ status: task.status, lastOccurrence: task.lastOccurrence }, { status: "使っている", lastOccurrence: "2026-11-01" });
    }));

  it.effect("直近の回も作るなら、まだ何も作っていないことにする", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* defineRecurring(user, { id: "rt1", ...content }, "作る", "2026-11-01")).lastOccurrence, null);
    }));

  it.effect("決まりを作るのはユーザーだけ（AI の下書きは、ユーザーが承認してから）", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(defineRecurring(app, { id: "rt1", ...content }, "作る", null)), "ユーザーだけ（AI の下書きは、ユーザーが承認してから）");
    }));

  it.effect("タイトルが要る", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(defineRecurring(user, { id: "rt1", ...content, title: "  " }, "作る", null)), "タイトルが要る");
    }));

  it.effect("決まり方の日付・前倒し・期日が正しくなければ作れない（spec の不変条件）", () =>
    Effect.gen(function* () {
      const bad = { ...content, schedule: { rule: { type: "毎月", day: 1 } as const, advanceDays: 28, dueAfterDays: null } };
      assert.strictEqual(yield* reasonOf(defineRecurring(user, { id: "rt1", ...bad }, "作る", null)), "決まり方の日付・前倒し・期日が正しくない");
    }));

  it.effect("ひな形に期日は持たせない（spec の不変条件）", () =>
    Effect.gen(function* () {
      const due = { text: "12/1", earliest: "2026-12-01T00:00:00Z", latest: "2026-12-01T23:59:59Z", precision: "日" } as const;
      const bad = { ...content, template: [{ ...content.template[0]!, due }] };
      assert.strictEqual(yield* reasonOf(defineRecurring(user, { id: "rt1", ...bad }, "作る", null)), "ひな形は期日を持たない");
    }));
});

describe(specOf(Spec.create), () => {
  it.effect("直近の回を作ったことにする", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* createOccurrence(yield* defined, app, "作る回がある", "2026-12-01")).lastOccurrence, "2026-12-01");
    }));

  it.effect(specOf(Spec.create, "アプリだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(createOccurrence(yield* defined, user, "作る回がある", "2026-12-01")), "アプリだけ");
    }));

  it.effect(specOf(Spec.create, "使っているときだけ"), () =>
    Effect.gen(function* () {
      const paused = yield* pause(yield* defined, user);
      assert.strictEqual(yield* reasonOf(createOccurrence(paused, app, "作る回がある", "2026-12-01")), "使っているときだけ");
    }));

  it.effect(specOf(Spec.create, "直近の回をまだ作っていないときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(createOccurrence(yield* defined, app, "作る回はない", "2026-12-01")), "直近の回をまだ作っていないときだけ");
    }));
});

describe(specOf(Spec.createNow), () => {
  it.effect("次の回を、作る日を待たずに作ったことにする", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* createNow(yield* defined, user, "作る回はない", "出す", "2026-12-01")).lastOccurrence, "2026-12-01");
    }));

  it.effect(specOf(Spec.createNow, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(createNow(yield* defined, app, "作る回はない", "出す", "2026-12-01")), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.createNow, "使っているときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(createNow(yield* pause(yield* defined, user), user, "作る回はない", "出す", "2026-12-01")), "使っているときだけ");
    }));

  it.effect(specOf(Spec.createNow, "直近の回を作ったあとだけ（作り損ねた回があれば、先にそちらを作る）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(createNow(yield* defined, user, "作る回がある", "出す", "2026-12-01")), "直近の回を作ったあとだけ（作り損ねた回があれば、先にそちらを作る）");
    }));

  it.effect(specOf(Spec.createNow, "予告を出しているときだけ（次の回を作ったら予告は消えるので、次の次の回までは先に作らない）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* reasonOf(createNow(yield* defined, user, "作る回はない", "出さない", "2026-12-01")),
        "予告を出しているときだけ（次の回を作ったら予告は消えるので、次の次の回までは先に作らない）",
      );
    }));
});

describe(specOf(Spec.edit), () => {
  it.effect("直しても、最後に作った回は戻さない。見送るなら直近の回まで進める", () =>
    Effect.gen(function* () {
      const created = yield* createOccurrence(yield* defined, app, "作る回がある", "2026-12-01");
      const kept = yield* edit(created, user, { ...content, note: "担当が変わる" }, "作る", "2026-11-15");
      assert.deepStrictEqual({ note: kept.note, last: kept.lastOccurrence }, { note: "担当が変わる", last: "2026-12-01" });
      const skipped = yield* edit(yield* defined, user, { ...content, schedule: { ...content.schedule, rule: { type: "毎月", day: 15 } } }, "見送る", "2026-11-15");
      assert.strictEqual(skipped.lastOccurrence, "2026-11-15");
    }));

  it.effect(specOf(Spec.edit, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(edit(yield* defined, app, content, "作る", null)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.edit, "消していないときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(edit(yield* remove(yield* defined, user), user, content, "作る", null)), "消していないときだけ");
    }));

  it.effect(specOf(Spec.edit, "タイトルが要る"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(edit(yield* defined, user, { ...content, title: "" }, "作る", null)), "タイトルが要る");
    }));
});

describe(specOf(Spec.pause), () => {
  it.effect("止める", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* pause(yield* defined, user)).status, "止めている");
    }));

  it.effect(specOf(Spec.pause, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(pause(yield* defined, app)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.pause, "使っているときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(pause(yield* pause(yield* defined, user), user)), "使っているときだけ");
    }));
});

describe(specOf(Spec.resume), () => {
  it.effect("また使う。見送るなら直近の回まで進め、作るならそのまま（止めていた間の回はまとめて作らない）", () =>
    Effect.gen(function* () {
      const paused = yield* pause(yield* defined, user);
      assert.deepStrictEqual(yield* Effect.map(resume(paused, user, "見送る", "2027-02-01"), (t) => [t.status, t.lastOccurrence]), ["使っている", "2027-02-01"]);
      assert.deepStrictEqual(yield* Effect.map(resume(paused, user, "作る", "2027-02-01"), (t) => [t.status, t.lastOccurrence]), ["使っている", "2026-11-01"]);
    }));

  it.effect(specOf(Spec.resume, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(resume(yield* pause(yield* defined, user), app, "作る", null)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.resume, "止めているときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(resume(yield* defined, user, "作る", null)), "止めているときだけ");
    }));
});

describe(specOf(Spec.remove), () => {
  it.effect("消す", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* remove(yield* defined, user)).status, "消した");
    }));

  it.effect(specOf(Spec.remove, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(remove(yield* defined, app)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.remove, "消していないときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(remove(yield* remove(yield* defined, user), user)), "消していないときだけ");
    }));
});
