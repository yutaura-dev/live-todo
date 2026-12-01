import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect } from "effect";
import * as Spec from "../../../specs/ai-settings.spec.ts";
import { Schema } from "effect";
import { AiSettings as AiSettingsSchema, type AiSettings, configure, describeYourself, initialSettings, PROFILE_MAX_CHARS, reject } from "./ai-settings.js";

const user = { kind: "user" } as const;
const app = { kind: "app" } as const;
const decisions = { platform: "openai-decisions", model: "gpt-6-luna" };
const generation = { platform: "anthropic", model: "claude-sonnet-5-5" };
const agent = { platform: "claude-code", model: null };
const reasonOf = <A, E extends { readonly reason: string }>(effect: Effect.Effect<A, E>) => Effect.map(Effect.flip(effect), (error) => error.reason);

const ready = Effect.gen(function* () {
  const one = yield* configure(initialSettings, user, "decisions", decisions, "選んだ・入れた", "いま入れた", "通った");
  const two = yield* configure(one, user, "generation", generation, "選んだ・入れた", "預かっている", "通った");
  return yield* configure(two, user, "agent", agent, "要らない", "要らない", "通った");
});

describe("AI 設定を始める（spec の initial）", () => {
  it("初めは何も設定しておらず、初期設定中", () => {
    assert.deepStrictEqual(initialSettings, { status: "初期設定中", uses: { decisions: null, generation: null, agent: null }, problem: null, profile: "" });
  });
});

describe(specOf(Spec.describeYourself), () => {
  it.effect("あなたについてを書き直す。使えるようにしても消えない", () =>
    Effect.gen(function* () {
      const described = yield* describeYourself(initialSettings, user, "  移行チームのリードではない  ");
      const one = yield* configure(described, user, "decisions", decisions, "選んだ・入れた", "いま入れた", "通った");
      const two = yield* configure(one, user, "generation", generation, "選んだ・入れた", "預かっている", "通った");
      const all = yield* configure(two, user, "agent", agent, "要らない", "要らない", "通った");
      assert.deepStrictEqual([described.profile, all.status, all.profile], ["移行チームのリードではない", "使える", "移行チームのリードではない"]);
    }));
  it.effect(specOf(Spec.describeYourself, "ユーザーだけ"), () => Effect.gen(function* () { assert.strictEqual(yield* reasonOf(describeYourself(initialSettings, app, "x")), "ユーザーだけ"); }));
  it.effect(specOf(Spec.describeYourself, "500 字以内のときだけ（AI に毎回渡すので）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(describeYourself(initialSettings, user, "あ".repeat(PROFILE_MAX_CHARS + 1))), "500 字以内のときだけ（AI に毎回渡すので）");
      assert.strictEqual((yield* describeYourself(initialSettings, user, "あ".repeat(PROFILE_MAX_CHARS))).profile.length, PROFILE_MAX_CHARS);
    }));
  it("あなたについてを持つ前に保存した設定は、空として読む", () => {
    const legacy = Schema.decodeUnknownSync(AiSettingsSchema)({ status: "初期設定中", uses: { decisions: null, generation: null, agent: null }, problem: null });
    assert.strictEqual(legacy.profile, "");
  });
});

describe(specOf(Spec.configure), () => {
  it.effect("1 つ設定しただけでは、まだ初期設定中", () =>
    Effect.gen(function* () {
      const settings = yield* configure(initialSettings, user, "decisions", decisions, "選んだ・入れた", "いま入れた", "通った");
      assert.deepStrictEqual({ status: settings.status, uses: settings.uses }, { status: "初期設定中", uses: { decisions, generation: null, agent: null } });
    }));

  it.effect("3 つとも設定して確かめたら、使える", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* ready).status, "使える");
    }));

  it.effect("認証が通らなくなった使い道を直したら、また使える", () =>
    Effect.gen(function* () {
      const broken = yield* reject(yield* ready, app, { use: "Decisions", reason: "API キーが切れた" });
      const fixed = yield* configure(broken, user, "decisions", decisions, "選んだ・入れた", "いま入れた", "通った");
      assert.deepStrictEqual({ status: fixed.status, problem: fixed.problem }, { status: "使える", problem: null });
    }));

  it.effect(specOf(Spec, { scenario: "どれかの認証が通らなくなったら、直すまでアプリ全体を使えない" }) + "：通らなかったのとは別の使い道だけを設定し直しても、使えないのまま", () =>
    Effect.gen(function* () {
      const broken = yield* reject(yield* ready, app, { use: "Decisions", reason: "API キーが切れた" });
      const other = yield* configure(broken, user, "generation", generation, "選んだ・入れた", "預かっている", "通った");
      assert.deepStrictEqual({ status: other.status, problem: other.problem }, { status: "使えない", problem: { use: "Decisions", reason: "API キーが切れた" } });
    }));

  it.effect(specOf(Spec.configure, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(configure(initialSettings, app, "decisions", decisions, "選んだ・入れた", "いま入れた", "通った")), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.configure, "モデルを選んだか入れたときだけ（モデルを選ばない Agent は除く）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(configure(initialSettings, user, "generation", generation, "ない", "預かっている", "通った")), "モデルを選んだか入れたときだけ（モデルを選ばない Agent は除く）");
    }));

  it.effect(specOf(Spec.configure, "認証情報を預かっているか、いま入れたときだけ（認証情報の要らない AI は除く）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(configure(initialSettings, user, "generation", generation, "選んだ・入れた", "ない", "通った")), "認証情報を預かっているか、いま入れたときだけ（認証情報の要らない AI は除く）");
    }));

  it.effect(specOf(Spec.configure, "エンドポイントが Azure のホストのときだけ（API キーを送る先なので、ほかのホストには送らない）"), () =>
    Effect.gen(function* () {
      const azure = { platform: "azure-openai", model: "my-deployment" };
      assert.strictEqual(
        yield* reasonOf(configure(initialSettings, user, "decisions", azure, "選んだ・入れた", "Azure 以外のエンドポイント", "通った")),
        "エンドポイントが Azure のホストのときだけ（API キーを送る先なので、ほかのホストには送らない）",
      );
    }));

  it.effect(specOf(Spec.configure, "いま入れたキーを預けられるときだけ（キーチェーンが使えなければ、平文で保存せず使わない）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* reasonOf(configure(initialSettings, user, "decisions", decisions, "選んだ・入れた", "預けられない", "通った")),
        "いま入れたキーを預けられるときだけ（キーチェーンが使えなければ、平文で保存せず使わない）",
      );
    }));

  it.effect(specOf(Spec.configure, "認証を確かめて通ったときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(configure(initialSettings, user, "decisions", decisions, "選んだ・入れた", "いま入れた", "通らない")), "認証を確かめて通ったときだけ");
    }));
});

describe(specOf(Spec.reject), () => {
  it.effect("認証が通らなかったら、どの使い道で・なぜかを持って使えないにする", () =>
    Effect.gen(function* () {
      const settings: AiSettings = yield* reject(yield* ready, app, { use: "Generation", reason: "権限がない" });
      assert.deepStrictEqual({ status: settings.status, problem: settings.problem }, { status: "使えない", problem: { use: "Generation", reason: "権限がない" } });
    }));

  it.effect(specOf(Spec.reject, "アプリだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(reject(yield* ready, user, { use: "Decisions", reason: "API キーが切れた" })), "アプリだけ");
    }));

  it.effect(specOf(Spec.reject, "使えるときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(reject(initialSettings, app, { use: "Decisions", reason: "API キーが切れた" })), "使えるときだけ");
    }));
});
