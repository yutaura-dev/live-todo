import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Schema } from "effect";
import * as Spec from "../../../specs/autonomy-policy.spec.ts";
import { allowed, AutonomyPolicy, type AccountFound, clearOperationLimit, forgetAccount, initialPolicy, type Level, limitOf, setOperationLimit, type Target } from "./autonomy-policy.js";

const user = { kind: "user" } as const;
const app = { kind: "app" } as const;
const reasonOf = <A, E extends { readonly reason: string }>(effect: Effect.Effect<A, E>) => Effect.map(Effect.flip(effect), (error) => error.reason);
const L = "操作の段（Agent の作業なら、渡す道具で決まる段）" as const;
const work = { account: "github-work", operation: "github.merge" } as const;
const personal = { account: "github-private", operation: "github.merge" } as const;
const fix = { account: null, operation: "claude-code.fix" } as const;

describe("初めの範囲（spec の initial）", () => {
  it.effect("どの操作の上限も決めていない", () => Effect.gen(function* () { assert.deepStrictEqual(yield* initialPolicy(app), { limits: [] }); }));
  it.effect("アプリだけ", () => Effect.gen(function* () { assert.strictEqual(yield* reasonOf(initialPolicy(user)), "アプリだけ"); }));
});

describe(specOf(Spec.setOperationLimit), () => {
  it.effect("同じアカウント×操作の上限は置き換え、ほかのアカウントの同じ操作の上限は別に持つ", () =>
    Effect.gen(function* () {
      const once = yield* setOperationLimit(yield* initialPolicy(app), user, work, "外への書き込み（下書き）", "つないでいる", "その Source が持つ操作");
      const other = yield* setOperationLimit(once, user, personal, "ローカルの書き込み", "つないでいる", "その Source が持つ操作");
      const twice = yield* setOperationLimit(other, user, work, "外への書き込み（本番）", "つないでいる", "その Source が持つ操作");
      assert.deepStrictEqual([limitOf(twice, "github-work", "github.merge"), limitOf(twice, "github-private", "github.merge")], ["外への書き込み（本番）", "ローカルの書き込み"]);
      assert.strictEqual(twice.limits.length, 2);
    }));
  it.effect("アカウントに属さない操作は、アカウントを持たずに操作ごとに決める", () =>
    Effect.gen(function* () {
      const next = yield* setOperationLimit({ limits: [] }, user, fix, "調べる", "アカウントに属さない操作", "その Source が持つ操作");
      assert.deepStrictEqual(next.limits, [{ operation: "claude-code.fix", limit: "調べる" }]);
      assert.strictEqual(limitOf(next, null, "claude-code.fix"), "調べる");
    }));
  it.effect("つなぎ直しが要るアカウントの上限も決められる", () =>
    Effect.gen(function* () {
      const next = yield* setOperationLimit({ limits: [] }, user, work, "外への書き込み（本番）", "つなぎ直しが要る", "その Source が持つ操作");
      assert.strictEqual(limitOf(next, "github-work", "github.merge"), "外への書き込み（本番）");
    }));
  it.effect(specOf(Spec.setOperationLimit, "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ"), () =>
    Effect.gen(function* () {
      for (const state of ["外した", "つないでいない"] as const)
        assert.strictEqual(
          yield* reasonOf(setOperationLimit({ limits: [] }, user, work, "外への書き込み（本番）", state, "その Source が持つ操作")),
          "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ",
        );
    }));
  it.effect(specOf(Spec.setOperationLimit, "そのアカウントの Source が持つ操作だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(setOperationLimit({ limits: [] }, user, work, "外への書き込み（本番）", "つないでいる", "その Source が持たない操作")), "そのアカウントの Source が持つ操作だけ");
    }));
  it.effect(specOf(Spec.setOperationLimit, "ユーザーだけ"), () =>
    Effect.gen(function* () { assert.strictEqual(yield* reasonOf(setOperationLimit({ limits: [] }, app, work, "調べる", "つないでいる", "その Source が持つ操作")), "ユーザーだけ"); }));
});

describe(specOf(Spec.clearOperationLimit), () => {
  it.effect("外すと、そのアカウントのその操作だけ、決めていない操作の扱いに戻る", () =>
    Effect.gen(function* () {
      const policy = { limits: [{ ...work, limit: "外への書き込み（本番）" as const }, { ...personal, limit: "外への書き込み（本番）" as const }] };
      const cleared = yield* clearOperationLimit(policy, user, work);
      assert.deepStrictEqual([limitOf(cleared, "github-work", "github.merge"), limitOf(cleared, "github-private", "github.merge")], ["決めていない", "外への書き込み（本番）"]);
    }));
  it.effect(specOf(Spec.clearOperationLimit, "ユーザーだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* reasonOf(clearOperationLimit({ limits: [] }, app, work)), "ユーザーだけ"); }));
});

describe(specOf(Spec.forgetAccount), () => {
  it.effect("外したアカウントの上限だけを捨て、ほかのアカウント・アカウントに属さない操作の上限は残す", () =>
    Effect.gen(function* () {
      const policy = { limits: [{ ...work, limit: "外への書き込み（本番）" as const }, { ...personal, limit: "外への書き込み（本番）" as const }, { operation: "claude-code.fix", limit: "調べる" as const }] };
      const forgotten = yield* forgetAccount(policy, app, "github-work");
      assert.deepStrictEqual(forgotten.limits, [{ ...personal, limit: "外への書き込み（本番）" }, { operation: "claude-code.fix", limit: "調べる" }]);
    }));
  it.effect(specOf(Spec.forgetAccount, "アプリだけ（アカウントを外したとき）"), () =>
    Effect.gen(function* () { assert.strictEqual(yield* reasonOf(forgetAccount({ limits: [] }, user, "github-work")), "アプリだけ（アカウントを外したとき）"); }));
});

describe("アカウントごとに持つ前に、操作ごとに保存した上限", () => {
  it.effect("読めて、アカウントへの書き込みの操作のものは、どのアカウントにも当てない（fail closed）", () =>
    Effect.gen(function* () {
      const old = yield* Schema.decodeUnknownEffect(AutonomyPolicy)({ limits: [{ operation: "github.merge", limit: "外への書き込み（本番）" }, { operation: "claude-code.fix", limit: "調べる" }] });
      assert.strictEqual(limitOf(old, "github-work", "github.merge"), "決めていない");
      assert.strictEqual(limitOf(old, null, "claude-code.fix"), "調べる");
    }));
});

describe("判断表「自動でやってよいか」", () => {
  for (const { input, expect } of Spec.decisions.自動でやってよいか.cases) {
    it(`${input[L]}・${input.書き込む先のアカウント}・上限 ${input.その操作の上限}・${input.書き込む先} → ${expect}`, () => {
      assert.strictEqual(allowed(input[L] as Level, input.書き込む先のアカウント as AccountFound, input.その操作の上限 as Level | "決めていない", input.書き込む先 as Target), expect);
    });
  }
});
