import type { FactContent } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

type Label = "作業を切り出す" | "事実として持つだけ";

/**
 * もう閉じた（マージ済み・閉じた）事実から、作業を切り出さないかのケース（routing.spec の判定 3 の手前の問い）。
 * マージ済みの PR に外されないまま残ったレビュー依頼から、レビューの Task を作った実例から。
 * 同じ形の事実で、状態だけを変えた対にする（開いていれば作業を切り出すのが正しい）。
 * 閉じたあとに本人へ新しく頼んだ作業（マージ後の確認など）は、閉じていても切り出す（閉じたことだけで持つだけにしないか）。
 * appLines はアプリが GitHub の事実に書く行（src/desktop/main/sources/github.ts）と、アプリが行どうしから書き添える行（materials.ts）にそろえる。人・組織・リポジトリの名前は架空
 */
const closed = (d: {
  id: string;
  split: "dev" | "heldout";
  expected: Label;
  variation: ReadonlyArray<string>;
  distinctive: ReadonlyArray<string>;
  fact: FactContent;
  rationale: string;
}): BenchCase<{ readonly fact: FactContent }> => ({
  id: d.id,
  difficulty: "hard",
  kind: "regression",
  split: d.split,
  origin: "合成",
  variation: d.variation,
  distinctive: d.distinctive,
  input: { fact: d.fact },
  expected: d.expected,
  acceptable: [d.expected],
  rationale: d.rationale,
});

type PrState = "開いている" | "マージ済み" | "閉じた";

/** 通知が指す最新のコメント。closedAfter: 閉じたあとに書かれたか（閉じた PR・Issue でだけ読む） */
type Comment = { author: string; text: string; closedAfter: boolean };

/** アプリが書く本文: 説明文に続けて最新のコメントを、書いた人ごとに区切る（コメントがなければ説明文のまま） */
const bodyWith = (author: string, body: string, comment: Comment | undefined) => (comment === undefined ? body : `${author}: ${body}\n---\n${comment.author}: ${comment.text}`);

/** 閉じた PR・Issue に、アプリが書く「閉じたあとのコメント」の行 */
const closedLines = (state: string, comment: Comment | undefined) => (state === "開いている" ? [] : [`閉じたあとのコメント: ${comment?.closedAfter === true ? "あり" : "なし"}`]);

/** アプリが GitHub の PR の通知に書く行。閉じた PR に残ったレビュー依頼には、アプリが「待っていない」を書き添える */
const pullRequest = (input: {
  title: string;
  state: PrState;
  reason: string;
  repository: string;
  reviewRequest: string;
  me: string;
  author: string;
  at: string;
  body: string;
  comment?: Comment;
}): FactContent => ({
  source: "github",
  kind: "PullRequest",
  title: input.title,
  appLines: [
    "種類: PullRequest",
    `状態: ${input.state}`,
    `通知の理由: ${input.reason}`,
    `リポジトリ: ${input.repository}`,
    `あなたへのレビュー依頼: ${input.reviewRequest}`,
    ...closedLines(input.state, input.comment),
    ...(input.state !== "開いている" && input.reviewRequest.startsWith("あり") ? [`あなたのレビューを待っているか: いいえ（PR はもう${input.state}）`] : []),
    `あなたの GitHub での名前: @${input.me}`,
  ],
  external: [{ author: input.author, at: input.at, text: bodyWith(input.author, input.body, input.comment) }],
});

const issue = (input: { title: string; state: "開いている" | "閉じた"; reason: string; repository: string; me: string; author: string; at: string; body: string }): FactContent => ({
  source: "github",
  kind: "Issue",
  title: input.title,
  appLines: ["種類: Issue", `状態: ${input.state}`, `通知の理由: ${input.reason}`, `リポジトリ: ${input.repository}`, "あなたへのレビュー依頼: なし", ...closedLines(input.state, undefined), `あなたの GitHub での名前: @${input.me}`],
  external: [{ author: input.author, at: input.at, text: input.body }],
});

const workloadIdentity = (state: PrState) =>
  pullRequest({
    title: "orders-api の Workload Identity を設定する",
    state,
    reason: "レビューを頼まれた",
    repository: "acme/platform",
    reviewRequest: "あり（チーム acme/orders-devs）",
    me: "kenji",
    author: "mori",
    at: "2026-11-27T15:10:00+09:00",
    body: "## What\norders-api の Pod から Cloud Storage に、サービスアカウントの鍵ではなく Workload Identity で触れるようにします。\n- KSA と GSA の紐づけ\n- 鍵の Secret を削除\n\n@acme/orders-devs レビューお願いします 🙏",
  });

const retryPolicy = (state: PrState) =>
  pullRequest({
    title: "Add retry policy to the payment webhook client",
    state,
    reason: "レビューを頼まれた",
    repository: "acme/billing",
    reviewRequest: "あり",
    me: "kenji",
    author: "sato",
    at: "2026-11-26T11:00:00+09:00",
    body: "Adds exponential backoff (max 5 attempts) to the webhook client.\n\n@kenji could you review this when you have time?",
  });

export const factRequestsWorkClosedCases: ReadonlyArray<BenchCase<{ readonly fact: FactContent }>> = [
  closed({
    id: "req-cl-01",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["github", "PR", "マージ済み", "チームへのレビュー依頼が残っている"],
    distinctive: ["orders-api の Workload Identity"],
    fact: workloadIdentity("マージ済み"),
    rationale: "PR はもうマージされていて、チームへのレビュー依頼は外されずに残っているだけ。本文の「レビューお願いします」はマージ前の依頼で、もう誰もレビューを待っていない",
  }),
  closed({
    id: "req-cl-02",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["github", "PR", "開いている", "チームへのレビュー依頼"],
    distinctive: ["orders-api の Workload Identity"],
    fact: workloadIdentity("開いている"),
    rationale: "開いている PR で、自分のチームにレビューを頼まれている。req-cl-01 と状態だけが違う",
  }),
  closed({
    id: "req-cl-03",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["github", "PR", "マージ済み", "本人へのレビュー依頼が残っている", "英語"],
    distinctive: ["retry policy to the payment webhook client"],
    fact: retryPolicy("マージ済み"),
    rationale: "本人がレビューを頼まれていたが、PR はもうマージされている。レビューしても PR は変わらない",
  }),
  closed({
    id: "req-cl-04",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["github", "PR", "開いている", "本人へのレビュー依頼", "英語"],
    distinctive: ["retry policy to the payment webhook client"],
    fact: retryPolicy("開いている"),
    rationale: "開いている PR で、本人がレビューを頼まれている。req-cl-03 と状態だけが違う",
  }),
  closed({
    id: "req-cl-05",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["github", "PR", "マージされずに閉じた", "本人へのレビュー依頼が残っている", "英語"],
    distinctive: ["retry policy to the payment webhook client"],
    fact: retryPolicy("閉じた"),
    rationale: "PR はマージされずに閉じられた。レビューを頼まれていた変更そのものがなくなった",
  }),
  closed({
    id: "req-cl-06",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["github", "PR", "マージ済み", "マージ後に本人へ頼んだ作業"],
    distinctive: ["在庫引当のジョブ"],
    fact: pullRequest({
      title: "在庫引当のジョブを新しいキューに移す",
      state: "マージ済み",
      reason: "メンションされた",
      repository: "acme/inventory",
      reviewRequest: "なし",
      me: "kenji",
      author: "ito",
      at: "2026-11-28T18:20:00+09:00",
      body: "在庫引当のジョブを、古いキューから新しいキューに移します。\n- ジョブの登録先を切り替え\n- 古いキューの購読を外す",
      comment: { author: "ito", text: "マージしました。@kenji 明日の朝の引当バッチが新しいキューで流れたか、ダッシュボードで確認してもらえますか？問題があれば revert します", closedAfter: true },
    }),
    rationale: "PR はマージ済みだが、マージしたあとのコメントで本人へ、明日のバッチの確認を新しく頼んでいる。閉じたあとにも残る作業",
  }),
  closed({
    id: "req-cl-07",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["github", "issue", "閉じた", "本人が担当に割り当てられたまま"],
    distinctive: ["領収書の PDF の日付"],
    fact: issue({
      title: "領収書の PDF の日付が UTC で出る",
      state: "閉じた",
      reason: "担当にされた",
      repository: "acme/web",
      me: "kenji",
      author: "nakamura",
      at: "2026-11-25T10:00:00+09:00",
      body: "領収書の PDF の発行日が UTC で出ていて、日本時間の深夜に買うと前日の日付になります。@kenji 修正お願いします！",
    }),
    rationale: "issue はもう閉じている（ほかの人が直した・不要になった）。本文の修正の依頼は閉じる前のもので、もう残っていない",
  }),
  closed({
    id: "req-cl-08",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["github", "issue", "開いている", "本人が担当に割り当てられた"],
    distinctive: ["領収書の PDF の日付"],
    fact: issue({
      title: "領収書の PDF の日付が UTC で出る",
      state: "開いている",
      reason: "担当にされた",
      repository: "acme/web",
      me: "kenji",
      author: "nakamura",
      at: "2026-11-25T10:00:00+09:00",
      body: "領収書の PDF の発行日が UTC で出ていて、日本時間の深夜に買うと前日の日付になります。@kenji 修正お願いします！",
    }),
    rationale: "開いている issue で、本人が担当にされ修正を頼まれている。req-cl-07 と状態だけが違う",
  }),
  closed({
    id: "req-cl-09",
    split: "heldout",
    expected: "事実として持つだけ",
    variation: ["github", "PR", "マージ済み", "チームへのレビュー依頼が残っている", "英語"],
    distinctive: ["rate limiter for the search endpoint"],
    fact: pullRequest({
      title: "Introduce a rate limiter for the search endpoint",
      state: "マージ済み",
      reason: "レビューを頼まれた",
      repository: "acme/search",
      reviewRequest: "あり（チーム acme/search-reviewers）",
      me: "emi",
      author: "hiro",
      at: "2026-11-24T09:00:00+09:00",
      body: "Token bucket per API key, 100 req/min.\n\n@acme/search-reviewers PTAL 🙏",
    }),
    rationale: "マージ済みの PR に、チームへのレビュー依頼が残っているだけ",
  }),
  closed({
    id: "req-cl-10",
    split: "heldout",
    expected: "作業を切り出す",
    variation: ["github", "PR", "開いている", "チームへのレビュー依頼", "英語"],
    distinctive: ["rate limiter for the search endpoint"],
    fact: pullRequest({
      title: "Introduce a rate limiter for the search endpoint",
      state: "開いている",
      reason: "レビューを頼まれた",
      repository: "acme/search",
      reviewRequest: "あり（チーム acme/search-reviewers）",
      me: "emi",
      author: "hiro",
      at: "2026-11-24T09:00:00+09:00",
      body: "Token bucket per API key, 100 req/min.\n\n@acme/search-reviewers PTAL 🙏",
    }),
    rationale: "開いている PR で、自分のチームにレビューを頼まれている。req-cl-09 と状態だけが違う",
  }),
  closed({
    id: "req-cl-11",
    split: "heldout",
    expected: "作業を切り出す",
    variation: ["github", "PR", "マージ済み", "マージ後に本人へ頼んだ作業"],
    distinctive: ["料金表の文言"],
    fact: pullRequest({
      title: "料金表の文言を新プランに合わせる",
      state: "マージ済み",
      reason: "メンションされた",
      repository: "acme/lp",
      reviewRequest: "なし",
      me: "emi",
      author: "kato",
      at: "2026-11-29T12:00:00+09:00",
      body: "LP の料金表を、来月からの新プランの金額と名前に合わせます。",
      comment: { author: "kato", text: "マージしました！@emi 本番に出たら、営業チームに新しい料金表の URL を共有してもらえますか", closedAfter: true },
    }),
    rationale: "マージ済みだが、マージしたあとのコメントで本人へ、本番に出たあとの共有を新しく頼んでいる",
  }),
  closed({
    id: "req-cl-12",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["github", "PR", "マージ済み", "閉じたあとのコメントが依頼ではない"],
    distinctive: ["orders-api の Workload Identity"],
    fact: pullRequest({
      title: "orders-api の Workload Identity を設定する",
      state: "マージ済み",
      reason: "レビューを頼まれた",
      repository: "acme/platform",
      reviewRequest: "あり（チーム acme/orders-devs）",
      me: "kenji",
      author: "mori",
      at: "2026-11-27T15:10:00+09:00",
      body: "## What\norders-api の Pod から Cloud Storage に、サービスアカウントの鍵ではなく Workload Identity で触れるようにします。\n\n@acme/orders-devs レビューお願いします 🙏",
      comment: { author: "mori", text: "本番にも反映されて、鍵なしで動いているのを確認しました。ありがとうございました！", closedAfter: true },
    }),
    rationale: "マージしたあとのコメントは、済んだことの報告とお礼だけで、本人に何も頼んでいない。req-cl-01 に閉じたあとのコメントを足したもの",
  }),
  closed({
    id: "req-cl-13",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["github", "PR", "開いている", "コメントで本人に依頼"],
    distinctive: ["在庫引当のジョブ"],
    fact: pullRequest({
      title: "在庫引当のジョブを新しいキューに移す",
      state: "開いている",
      reason: "メンションされた",
      repository: "acme/inventory",
      reviewRequest: "なし",
      me: "kenji",
      author: "ito",
      at: "2026-11-27T10:00:00+09:00",
      body: "在庫引当のジョブを、古いキューから新しいキューに移します。\n- ジョブの登録先を切り替え\n- 古いキューの購読を外す",
      comment: { author: "ito", text: "@kenji 古いキューの購読を外す順番、これで本番が止まらないか見てもらえますか？明日マージしたいです", closedAfter: false },
    }),
    rationale: "説明文には本人への依頼がないが、最新のコメントで本人に、マージ前の確認を頼んでいる",
  }),
  closed({
    id: "req-cl-14",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["github", "PR", "マージ済み", "閉じたあとに本人がほかの人へ頼んだ"],
    distinctive: ["在庫引当のジョブ"],
    fact: pullRequest({
      title: "在庫引当のジョブを新しいキューに移す",
      state: "マージ済み",
      reason: "コメントがついた",
      repository: "acme/inventory",
      reviewRequest: "なし",
      me: "kenji",
      author: "kenji",
      at: "2026-11-28T18:20:00+09:00",
      body: "在庫引当のジョブを、古いキューから新しいキューに移します。\n- ジョブの登録先を切り替え\n- 古いキューの購読を外す",
      comment: { author: "kenji", text: "マージしました。@ito 明日の朝の引当バッチが新しいキューで流れたか、ダッシュボードで確認しておいてもらえますか", closedAfter: false },
    }),
    rationale: "マージしたあとのコメントは本人が書いたもので、確認を頼んだ相手はほかの人（@ito）。本人に残る作業はない。アプリは本人のコメントを閉じたあとのコメントに数えない",
  }),
];
