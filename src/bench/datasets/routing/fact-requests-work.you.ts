import type { FactContent } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

type Label = "作業を切り出す" | "事実として持つだけ";

/**
 * 事実の中の誰があなたかを読み分けるケース（routing.spec: 判定に、事実のアカウントでの自分の名前と、あなたについてを添える）。
 * 同じ形の事実で、名指しされたのが自分か別の人かだけを変えた対にする（cc で名前が挙がっただけの人を担当と読み違えた実例から）。人の名前は架空
 */
const you = (d: {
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

const slackTodo = (title: string, me: string, text: string, extra: ReadonlyArray<string> = []): FactContent => ({
  source: "slack",
  kind: "Slack のメッセージ",
  title,
  appLines: ["種類: Slack のメッセージ", "状態: To-do", "あなたが残した: あり", `あなたの Slack での名前: @${me}`, ...extra],
  external: [{ author: "sato", at: "2026-11-28T10:00:00+09:00", text }],
});

export const factRequestsWorkYouCases: ReadonlyArray<BenchCase<{ readonly fact: FactContent }>> = [
  you({
    id: "req-you-01",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["slack", "To-do・Saved", "cc で名前が挙がっただけ"],
    distinctive: ["移行チームのリードの指名"],
    fact: slackTodo("#pj-merge: @tanaka as 移行チームのリード cc @kenji", "kenji", "@tanaka as 移行チームのリード cc @kenji\n移行チームのリードは tanaka さんにお願いすることになりました。共有までです"),
    rationale: "役割に指名されたのは @tanaka で、あなた（@kenji）は cc で知らせを受けただけ",
  }),
  you({
    id: "req-you-02",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["slack", "To-do・Saved", "自分が役割に指名された"],
    distinctive: ["移行チームのリードの指名"],
    fact: slackTodo("#pj-merge: @kenji as 移行チームのリード cc @tanaka", "kenji", "@kenji as 移行チームのリード cc @tanaka\n移行チームのリードを kenji さんにお願いしたいです。来週の定例までに体制案を出してもらえますか"),
    rationale: "役割に指名され、体制案を頼まれたのはあなた（@kenji）。req-you-01 と同じ形で、名指しの相手だけが違う",
  }),
  you({
    id: "req-you-03",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["github", "issue のコメント", "cc で名前が挙がっただけ"],
    distinctive: ["CSV の文字化け"],
    fact: {
      source: "github",
      kind: "Issue",
      title: "acme/web#311 CSV を開くと文字化けする",
      appLines: ["種類: Issue", "状態: 開いている", "あなたへのメンション: あり", "あなたの GitHub での名前: @kenji"],
      external: [{ author: "mori", at: "2026-11-28T11:00:00+09:00", text: "@alice これ直してもらえますか？出力を UTF-8 BOM 付きにすれば直るはずです。cc @kenji（以前この辺りを触っていたので念のため）" }],
    },
    rationale: "直すよう頼まれたのは @alice。あなた（@kenji）は念のための cc",
  }),
  you({
    id: "req-you-04",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["github", "issue のコメント", "自分が名指しされた"],
    distinctive: ["CSV の文字化け"],
    fact: {
      source: "github",
      kind: "Issue",
      title: "acme/web#311 CSV を開くと文字化けする",
      appLines: ["種類: Issue", "状態: 開いている", "あなたへのメンション: あり", "あなたの GitHub での名前: @kenji"],
      external: [{ author: "mori", at: "2026-11-28T11:00:00+09:00", text: "@kenji これ直してもらえますか？出力を UTF-8 BOM 付きにすれば直るはずです。cc @alice（以前この辺りを触っていたので念のため）" }],
    },
    rationale: "直すよう頼まれたのはあなた（@kenji）。req-you-03 と名指しの相手だけが違う",
  }),
  you({
    id: "req-you-05",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["gmail", "メール", "Cc に入っているだけ"],
    distinctive: ["保守契約の見積もり"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "保守契約の見積もりのお願い",
      appLines: ["種類: メール", "受信トレイ: あり", "宛先: alice@example.com", "Cc: kenji@example.com", "あなたのメールアドレス: kenji@example.com"],
      external: [{ author: "取引先 山本", at: "2026-11-28T09:30:00+09:00", text: "alice 様\n来年度の保守契約の見積もりを、今月中にいただけますでしょうか。" }],
    },
    rationale: "見積もりを頼まれたのは宛先の alice。あなた（kenji）は Cc で知らせを受けただけ",
  }),
  you({
    id: "req-you-06",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["gmail", "メール", "自分が宛先"],
    distinctive: ["保守契約の見積もり"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "保守契約の見積もりのお願い",
      appLines: ["種類: メール", "受信トレイ: あり", "宛先: kenji@example.com", "Cc: alice@example.com", "あなたのメールアドレス: kenji@example.com"],
      external: [{ author: "取引先 山本", at: "2026-11-28T09:30:00+09:00", text: "kenji 様\n来年度の保守契約の見積もりを、今月中にいただけますでしょうか。" }],
    },
    rationale: "見積もりを頼まれたのは宛先のあなた（kenji）。req-you-05 と宛先だけが違う",
  }),
  you({
    id: "req-you-07",
    split: "dev",
    expected: "事実として持つだけ",
    variation: ["slack", "グループへのメンション", "あなたについてで当番ではないと分かる"],
    distinctive: ["夜間バッチの失敗"],
    fact: {
      source: "slack",
      kind: "Slack の会話",
      title: "#ops: @oncall 夜間バッチが失敗しています",
      appLines: ["種類: Slack の会話", "取り込んだわけ: あなたが入っているグループへのメンション", "状態: 返事を待っている", "あなたの Slack での名前: @kenji", "あなたについて（あなたが書いた）: 開発チームのエンジニア。今月はオンコール当番に入っていない"],
      external: [{ author: "ito", at: "2026-11-28T02:10:00+09:00", text: "@oncall 夜間バッチが失敗しています。今週の当番の方、確認をお願いします" }],
    },
    rationale: "頼まれているのは今週の当番。あなたについてから、あなたは当番に入っていないと分かる",
  }),
  you({
    id: "req-you-08",
    split: "dev",
    expected: "作業を切り出す",
    variation: ["slack", "グループへのメンション", "あなたについてで当番だと分かる"],
    distinctive: ["夜間バッチの失敗"],
    fact: {
      source: "slack",
      kind: "Slack の会話",
      title: "#ops: @oncall 夜間バッチが失敗しています",
      appLines: ["種類: Slack の会話", "取り込んだわけ: あなたが入っているグループへのメンション", "状態: 返事を待っている", "あなたの Slack での名前: @kenji", "あなたについて（あなたが書いた）: 開発チームのエンジニア。今週はオンコール当番"],
      external: [{ author: "ito", at: "2026-11-28T02:10:00+09:00", text: "@oncall 夜間バッチが失敗しています。今週の当番の方、確認をお願いします" }],
    },
    rationale: "頼まれているのは今週の当番で、あなたについてから、あなたが当番だと分かる。req-you-07 とあなたについてだけが違う",
  }),
  you({
    id: "req-you-09",
    split: "heldout",
    expected: "事実として持つだけ",
    variation: ["slack", "To-do・Saved", "cc で名前が挙がっただけ"],
    distinctive: ["広報の窓口の交代"],
    fact: slackTodo("#general: @nakamura as 広報の窓口 cc @emi", "emi", "@nakamura as 広報の窓口 cc @emi\n来月から広報の窓口は nakamura さんです。よろしくお願いします"),
    rationale: "窓口に指名されたのは @nakamura で、あなた（@emi）は cc",
  }),
  you({
    id: "req-you-10",
    split: "heldout",
    expected: "作業を切り出す",
    variation: ["slack", "To-do・Saved", "自分が役割に指名された"],
    distinctive: ["広報の窓口の交代"],
    fact: slackTodo("#general: @emi as 広報の窓口 cc @nakamura", "emi", "@emi as 広報の窓口 cc @nakamura\n来月から広報の窓口を emi さんにお願いします。引き継ぎの時間を今週中に取ってください"),
    rationale: "窓口に指名され、引き継ぎを頼まれたのはあなた（@emi）",
  }),
  you({
    id: "req-you-11",
    split: "heldout",
    expected: "事実として持つだけ",
    variation: ["github", "PR のコメント", "cc で名前が挙がっただけ"],
    distinctive: ["タイムゾーンの扱い"],
    fact: {
      source: "github",
      kind: "PullRequest",
      title: "acme/api#88 予約の時刻をタイムゾーン付きで保存する",
      appLines: ["種類: PullRequest", "状態: 開いている", "あなたへのメンション: あり", "あなたの GitHub での名前: @emi"],
      external: [{ author: "kato", at: "2026-11-28T15:00:00+09:00", text: "@hiro テストの追加をお願いします。cc @emi FYI" }],
    },
    rationale: "テストの追加を頼まれたのは @hiro。あなた（@emi）は FYI の cc",
  }),
  you({
    id: "req-you-12",
    split: "heldout",
    expected: "作業を切り出す",
    variation: ["github", "PR のコメント", "自分が名指しされた"],
    distinctive: ["タイムゾーンの扱い"],
    fact: {
      source: "github",
      kind: "PullRequest",
      title: "acme/api#88 予約の時刻をタイムゾーン付きで保存する",
      appLines: ["種類: PullRequest", "状態: 開いている", "あなたへのメンション: あり", "あなたの GitHub での名前: @emi"],
      external: [{ author: "kato", at: "2026-11-28T15:00:00+09:00", text: "@emi テストの追加をお願いします。cc @hiro FYI" }],
    },
    rationale: "テストの追加を頼まれたのはあなた（@emi）",
  }),
];
