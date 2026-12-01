import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Layer } from "effect";
import * as RoutingSpec from "../../../specs/routing.spec.ts";
import { AiSettingsStore } from "../../store/ai-settings-store.js";
import { StoreDatabase } from "../../store/database.js";
import { DocumentStore } from "../../store/document-store.js";
import { initialSettings } from "../../domain/ai-settings/ai-settings.js";
import { accounts } from "./sources/account-service.js";
import { withYou, You } from "./you.js";

const stores = Layer.mergeAll(DocumentStore.layer, AiSettingsStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const layer = You.live.pipe(Layer.provideMerge(stores));

const account = (id: string, origin: string, scope: unknown) => accounts.save({ id, status: "つないでいる", origin, label: id, scope, problem: null } as never);
const seed = Effect.gen(function* () {
  yield* account("github-work", "github://yutaura@github.com", { kind: "github", secret: "S", login: "yutaura", teams: [] });
  yield* account("slack-acme", "slack://acme.slack.com", { kind: "slack", workspace: "acme.slack.com", userAgent: "UA", secret: "S", cookieSecret: "C", userId: "U1", team: "Acme", name: "kenji" });
  yield* account("slack-old", "slack://old.slack.com", { kind: "slack", workspace: "old.slack.com", userAgent: "UA", secret: "S", cookieSecret: "C", userId: "U9" });
  yield* account("gmail-me", "gmail://me@gmail.com", { kind: "gmail", email: "me@gmail.com" });
});

describe(specOf(RoutingSpec.route) + "（判定に、事実の中の誰が自分かを添える）", () => {
  it.effect("事実のアカウントでの自分の名前を、Source ごとの書き方で返す", () =>
    Effect.gen(function* () {
      yield* seed;
      const you = yield* You;
      assert.deepStrictEqual(
        yield* Effect.all([
          you.linesFor("github://yutaura@github.com/acme/app/pull/1"),
          you.linesFor("slack://acme.slack.com/archives/C1/p1"),
          you.linesFor("gmail://me@gmail.com/thread/t1"),
        ]),
        [["あなたの GitHub での名前: @yutaura"], ["あなたの Slack での名前: @kenji"], ["あなたのメールアドレス: me@gmail.com"]],
      );
    }).pipe(Effect.provide(layer)));

  it.effect("Slack の表示名をまだ知らなければ、ユーザー ID を渡す", () =>
    Effect.gen(function* () {
      yield* seed;
      assert.deepStrictEqual(yield* (yield* You).linesFor("slack://old.slack.com/archives/C1/p1"), ["あなたの Slack のユーザー ID: U9"]);
    }).pipe(Effect.provide(layer)));

  it.effect("あなたについてを書いていれば、どの事実にも添える（ほかのアカウントの事実には、名前は添えない）", () =>
    Effect.gen(function* () {
      yield* seed;
      yield* (yield* AiSettingsStore).save({ ...initialSettings, profile: "移行チームのリードではない" });
      const you = yield* You;
      assert.deepStrictEqual(
        yield* Effect.all([you.linesFor("github://yutaura@github.com/acme/app/pull/1"), you.linesFor("github://someone@github.com/x/y/pull/2")]),
        [["あなたの GitHub での名前: @yutaura", "あなたについて（あなたが書いた）: 移行チームのリードではない"], ["あなたについて（あなたが書いた）: 移行チームのリードではない"]],
      );
    }).pipe(Effect.provide(layer)));

  it("材料のアプリが書く行の後ろに、あなたの行を足す（外の人が書いた本文には混ぜない）", () => {
    const fact = { source: "slack", kind: "Slack のメッセージ", title: "t", appLines: ["状態: To-do"], external: [{ author: "a", at: null, text: "本文" }] };
    assert.deepStrictEqual(withYou(fact, ["あなたの Slack での名前: @kenji"]), { ...fact, appLines: ["状態: To-do", "あなたの Slack での名前: @kenji"] });
  });
});
