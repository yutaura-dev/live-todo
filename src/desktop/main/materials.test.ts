import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { specOf } from "@yutaura/live-spec/testing";
import * as RoutingSpec from "../../../specs/routing.spec.ts";
import { capture, update } from "../../domain/source-item/source-item.js";
import { completeItem, fromDrafts } from "../../domain/plan/plan.js";
import { create } from "../../domain/task/task.js";
import { factContentOf, isAddressedToYou, taskMaterialOf } from "./materials.js";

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


describe(specOf(RoutingSpec.route) + "（新しい Task を作れる、自分宛ての事実か）", () => {
  const slackConversation = (lines: ReadonlyArray<readonly [string, string]>) =>
    capture(
      {
        id: "s1",
        uri: "slack://acme.slack.com/conversations/C1/1764298800.000100",
        url: "https://acme.slack.com/archives/C1/p1764298800000100",
        stream: "メンション・DM・返信",
        snapshot: { title: "#pj: 見てください", author: "alice", fact: { trusted: [{ key: "種類", value: "Slack の会話" }, ...lines.map(([key, value]) => ({ key, value }))], body: "" }, sourceUpdatedAt: null },
      },
      { kind: "sync" },
    );
  const github = (author: string, lines: ReadonlyArray<readonly [string, string]>, stream = "通知") =>
    capture(
      {
        id: "g1",
        uri: "github://me@github.com/acme/app/pull/42",
        url: "https://github.com/acme/app/pull/42",
        stream,
        snapshot: { title: "Fix login", author, fact: { trusted: [{ key: "種類", value: "PullRequest" }, ...lines.map(([key, value]) => ({ key, value }))], body: "" }, sourceUpdatedAt: null },
      },
      { kind: "sync" },
    );

  for (const reason of ["あなたへのメンション", "あなたが入っているグループへのメンション", "あなた宛ての DM", "あなたへのメンション・あなたが書いたスレッドへの返信"]) {
    it.effect(`Slack の会話で、取り込んだわけが「${reason}」なら自分宛て`, () =>
      Effect.gen(function* () {
        assert.isTrue(isAddressedToYou(yield* slackConversation([["取り込んだわけ", reason], ["名指し", "なし"]])));
      }));
  }

  it.effect("Slack の自分が書いたスレッドへの返信だけで、自分も自分のグループも名指しされていなければ、自分宛てではない", () =>
    Effect.gen(function* () {
      assert.isFalse(isAddressedToYou(yield* slackConversation([["取り込んだわけ", "あなたが書いたスレッドへの返信"], ["名指し", "ほかの人だけ（あなたは名指しされていない）"]])));
    }));

  it.effect("Slack のスレッドへの返信でも、@channel・@here やグループで呼ばれていれば自分宛て", () =>
    Effect.gen(function* () {
      assert.isTrue(isAddressedToYou(yield* slackConversation([["取り込んだわけ", "あなたが書いたスレッドへの返信"], ["名指し", "グループ・チャンネル全員（あなたを名指ししていない）"]])));
    }));

  it.effect("Slack のスレッドへの返信で、そのスレッドで前に一度でも自分がメンションされていれば自分宛て", () =>
    Effect.gen(function* () {
      const first = yield* slackConversation([["取り込んだわけ", "あなたへのメンション"], ["名指し", "あなた"]]);
      const later = yield* update(first, { kind: "sync" }, {
        ...first.latest,
        fact: { ...first.latest.fact, trusted: [{ key: "種類", value: "Slack の会話" }, { key: "取り込んだわけ", value: "あなたが書いたスレッドへの返信" }, { key: "名指し", value: "なし" }] },
      });
      assert.isTrue(isAddressedToYou(later));
    }));

  it.effect("Slack の自分で残した To-do・Saved は自分宛て", () =>
    Effect.gen(function* () {
      const item = yield* capture(
        {
          id: "s2",
          uri: "slack://acme.slack.com/archives/C1/p1764298800000100",
          url: null,
          stream: "To-do・Saved",
          snapshot: { title: "#pj: x", author: null, fact: { trusted: [{ key: "種類", value: "Slack のメッセージ" }, { key: "状態", value: "To-do" }, { key: "あなたが残した", value: "あり" }], body: "" }, sourceUpdatedAt: null },
        },
        { kind: "sync" },
      );
      assert.isTrue(isAddressedToYou(item));
    }));

  it.effect("Slack の canvas・huddle の議事録は自分宛てではない", () =>
    Effect.gen(function* () {
      const item = yield* capture(
        { id: "c1", uri: "slack://acme.slack.com/canvases/F1", url: null, stream: "canvas", snapshot: { title: "Daily", author: null, fact: { trusted: [{ key: "種類", value: "Slack の canvas" }], body: "" }, sourceUpdatedAt: null } },
        { kind: "sync" },
      );
      assert.isFalse(isAddressedToYou(item));
    }));

  for (const reason of ["自分が作った", "担当にされた", "メンションされた"]) {
    it.effect(`GitHub の通知の理由が「${reason}」なら自分宛て`, () =>
      Effect.gen(function* () {
        assert.isTrue(isAddressedToYou(yield* github("alice", [["通知の理由", reason], ["あなたへのレビュー依頼", "なし"]])));
      }));
  }

  it.effect("GitHub の自分個人へのレビュー依頼は自分宛て", () =>
    Effect.gen(function* () {
      assert.isTrue(isAddressedToYou(yield* github("alice", [["通知の理由", "レビューを頼まれた"], ["あなたへのレビュー依頼", "あり"]])));
    }));

  it.effect("GitHub のチームへのレビュー依頼は自分宛てではない", () =>
    Effect.gen(function* () {
      assert.isFalse(isAddressedToYou(yield* github("alice", [["通知の理由", "レビューを頼まれた"], ["あなたへのレビュー依頼", "あり（チーム acme/web）"]])));
    }));

  it.effect("GitHub の通知の理由がなくても、作ったのがそのアカウントの自分なら自分宛て", () =>
    Effect.gen(function* () {
      assert.isTrue(isAddressedToYou(yield* github("me", [["状態", "開いている"]], "関わっている")));
    }));

  it.effect("GitHub で関わっているだけの他人の PR は自分宛てではない", () =>
    Effect.gen(function* () {
      assert.isFalse(isAddressedToYou(yield* github("alice", [["通知の理由", "関わっている"], ["あなたへのレビュー依頼", "なし"]], "関わっている")));
    }));

  it.effect("Slack・GitHub 以外の Source（メールなど）は、今までどおり自分宛てとして扱う", () =>
    Effect.gen(function* () {
      const mail = yield* capture(
        { id: "m1", uri: "gmail://me@example.com/threads/t1", url: null, stream: "受信箱", snapshot: { title: "請求書", author: "a", fact: { trusted: [{ key: "種類", value: "メール" }], body: "" }, sourceUpdatedAt: null } },
        { kind: "sync" },
      );
      assert.isTrue(isAddressedToYou(mail));
    }));
});
