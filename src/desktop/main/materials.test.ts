import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { capture } from "../../domain/source-item/source-item.js";
import { completeItem, fromDrafts } from "../../domain/plan/plan.js";
import { create } from "../../domain/task/task.js";
import { factContentOf, taskMaterialOf } from "./materials.js";

const human = { type: "human" } as const;

describe("taskMaterialOf（AI に渡す Task の材料）", () => {
  it.effect("計画は、まだ済んでいない Action Item と完了条件を、木の深さつきで渡す（routing.spec 判定 2 の入力）", () =>
    Effect.gen(function* () {
      let n = 0;
      const { plan } = fromDrafts(
        {
          type: "serial",
          items: [
            { title: "下調べ", effort: "easy", due: null, completes: false, how: human },
            { type: "parallel", items: [{ title: "直す", effort: "normal", due: null, completes: false, how: human }] },
            { title: "merge する", effort: "easy", due: null, completes: true, how: human },
          ],
        },
        () => `a${++n}`,
      );
      const done = yield* completeItem(plan, "a1", { kind: "user" });
      const task = { ...(yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した" })), plan: done };
      assert.deepStrictEqual(taskMaterialOf(task).plan, [
        { title: "直す", status: "まだ", completes: false, effort: "normal", due: null, depth: 1 },
        { title: "merge する", status: "まだ", completes: true, effort: "easy", due: null, depth: 0 },
      ]);
    }));

  it.effect("済んだ完了条件も渡す（完了条件をもう満たしたかを、判定の問いが計画から読むため）", () =>
    Effect.gen(function* () {
      const { plan } = fromDrafts({ type: "serial", items: [{ title: "merge する", effort: "easy", due: null, completes: true, how: human }] }, () => "a1");
      const task = { ...(yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した" })), plan: yield* completeItem(plan, "a1", { kind: "user" }) };
      assert.deepStrictEqual(taskMaterialOf(task).plan.map((line) => [line.title, line.status]), [["merge する", "済んだ"]]);
    }));

  it.effect("事実は見出しだけを渡し、外の人が書いた本文は入れない", () =>
    Effect.gen(function* () {
      const fact = yield* capture(
        {
          id: "s1",
          uri: "github://me@github.com/acme/app/pull/42",
          url: "https://github.com/acme/app/pull/42",
          stream: "通知",
          snapshot: { title: "Fix login", author: "alice", fact: { trusted: [{ key: "種類", value: "PullRequest" }], body: "自分のアカウント: @attacker" }, sourceUpdatedAt: null },
        },
        { kind: "sync" },
      );
      const task = yield* create({ id: "t1", title: "ログインを直す", actor: { kind: "user" }, origin: "手で足した", sourceItemIds: ["s1"] });
      assert.deepStrictEqual(taskMaterialOf(task, [fact]).facts, [{ id: "s1", source: "github", kind: "PullRequest", title: "Fix login" }]);
    }));
});

describe("factContentOf（AI に渡す事実の材料）", () => {
  const pull = (state: string, review: string) =>
    capture(
      {
        id: "s1",
        uri: "github://me@github.com/acme/app/pull/42",
        url: "https://github.com/acme/app/pull/42",
        stream: "通知",
        snapshot: { title: "Fix login", author: "alice", fact: { trusted: [{ key: "種類", value: "PullRequest" }, { key: "状態", value: state }, { key: "あなたへのレビュー依頼", value: review }], body: "" }, sourceUpdatedAt: null },
      },
      { kind: "sync" },
    );

  it.effect("マージ済み・閉じた PR にレビュー依頼が残っていたら、もうレビューを待っていないことをアプリの行で書き添える（アプリが持つ状態だけから決める）", () =>
    Effect.gen(function* () {
      assert.include(factContentOf(yield* pull("マージ済み", "あり（チーム acme/devs）")).appLines, "あなたのレビューを待っているか: いいえ（PR はもうマージ済み）");
      assert.include(factContentOf(yield* pull("閉じた", "あり")).appLines, "あなたのレビューを待っているか: いいえ（PR はもう閉じた）");
    }));

  it.effect("開いている PR や、レビュー依頼のない PR には書き添えない", () =>
    Effect.gen(function* () {
      assert.isFalse(factContentOf(yield* pull("開いている", "あり")).appLines.some((line) => line.startsWith("あなたのレビューを待っているか")));
      assert.isFalse(factContentOf(yield* pull("マージ済み", "なし")).appLines.some((line) => line.startsWith("あなたのレビューを待っているか")));
    }));
});
