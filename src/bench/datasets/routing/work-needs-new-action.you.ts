import type { FactContent, Work } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

type Input = { readonly work: Work; readonly fact: FactContent };

/**
 * 切り出した作業が、事実の中の誰に向けられているかを読み分けるケース（routing.spec: 判定に、事実のアカウントでの自分の名前と、あなたについてを添える）。
 * 同じ作業・同じ形の事実で、名指しされたのが自分か別の人かだけを変えた対にする。人の名前は架空
 */
const you = (d: { id: string; split: "dev" | "heldout"; expected: "自動で Task を作る" | "作らない"; variation: ReadonlyArray<string>; distinctive: ReadonlyArray<string>; input: Input; rationale: string }): BenchCase<Input> => ({
  id: d.id,
  difficulty: "hard",
  kind: "regression",
  split: d.split,
  origin: "合成",
  variation: d.variation,
  distinctive: d.distinctive,
  input: d.input,
  expected: d.expected,
  acceptable: [d.expected],
  rationale: d.rationale,
});

const slack = (title: string, me: string, text: string): FactContent => ({
  source: "slack",
  kind: "Slack のメッセージ",
  title,
  appLines: ["種類: Slack のメッセージ", "取り込んだわけ: あなたへのメンション", "状態: 返事を待っている", `あなたの Slack での名前: @${me}`],
  external: [{ author: "sato", at: "2026-11-28T10:00:00+09:00", text }],
});

export const workNeedsNewActionYouCases: ReadonlyArray<BenchCase<Input>> = [
  you({
    id: "act-you-01",
    split: "dev",
    expected: "作らない",
    variation: ["slack", "cc で名前が挙がっただけ"],
    distinctive: ["請求書の再発行"],
    input: { work: { title: "請求書を再発行する", detail: "取引先から請求書の再発行を頼まれた", due: null }, fact: slack("#billing: @mori 請求書の再発行お願いします cc @kenji", "kenji", "@mori 先月分の請求書の再発行をお願いします。cc @kenji 念のため共有です") },
    rationale: "再発行を頼まれたのは @mori。あなた（@kenji）は念のための cc",
  }),
  you({
    id: "act-you-02",
    split: "dev",
    expected: "自動で Task を作る",
    variation: ["slack", "自分が名指しされた"],
    distinctive: ["請求書の再発行"],
    input: { work: { title: "請求書を再発行する", detail: "取引先から請求書の再発行を頼まれた", due: null }, fact: slack("#billing: @kenji 請求書の再発行お願いします cc @mori", "kenji", "@kenji 先月分の請求書の再発行をお願いします。cc @mori 念のため共有です") },
    rationale: "再発行を頼まれたのはあなた（@kenji）。act-you-01 と名指しの相手だけが違う",
  }),
  you({
    id: "act-you-03",
    split: "dev",
    expected: "作らない",
    variation: ["github", "ほかの人がレビュアーに指名された"],
    distinctive: ["ログの保存期間"],
    input: {
      work: { title: "PR をレビューする", detail: "ログの保存期間を変える PR のレビュー", due: null },
      fact: { source: "github", kind: "PullRequest", title: "acme/infra#42 ログの保存期間を 90 日にする", appLines: ["種類: PullRequest", "状態: 開いている", "あなたへのメンション: あり", "あなたの GitHub での名前: @kenji"], external: [{ author: "hara", at: "2026-11-28T12:00:00+09:00", text: "@alice レビューお願いします。@kenji はこの前の件の担当だったので FYI" }] },
    },
    rationale: "レビューを頼まれたのは @alice。あなた（@kenji）は FYI",
  }),
  you({
    id: "act-you-04",
    split: "dev",
    expected: "自動で Task を作る",
    variation: ["github", "自分がレビュアーに指名された"],
    distinctive: ["ログの保存期間"],
    input: {
      work: { title: "PR をレビューする", detail: "ログの保存期間を変える PR のレビュー", due: null },
      fact: { source: "github", kind: "PullRequest", title: "acme/infra#42 ログの保存期間を 90 日にする", appLines: ["種類: PullRequest", "状態: 開いている", "あなたへのメンション: あり", "あなたの GitHub での名前: @kenji"], external: [{ author: "hara", at: "2026-11-28T12:00:00+09:00", text: "@kenji レビューお願いします。@alice はこの前の件の担当だったので FYI" }] },
    },
    rationale: "レビューを頼まれたのはあなた（@kenji）",
  }),
  you({
    id: "act-you-05",
    split: "heldout",
    expected: "作らない",
    variation: ["gmail", "Cc に入っているだけ"],
    distinctive: ["会議室の手配"],
    input: {
      work: { title: "会議室を手配する", detail: "来週の打ち合わせの会議室の手配", due: null },
      fact: { source: "gmail", kind: "メール", title: "来週の打ち合わせの会議室", appLines: ["種類: メール", "宛先: hiro@example.com", "Cc: emi@example.com", "あなたのメールアドレス: emi@example.com"], external: [{ author: "kato", at: "2026-11-28T09:00:00+09:00", text: "hiro さん\n来週火曜の打ち合わせの会議室を押さえてもらえますか。" }] },
    },
    rationale: "手配を頼まれたのは宛先の hiro。あなた（emi）は Cc",
  }),
  you({
    id: "act-you-06",
    split: "heldout",
    expected: "自動で Task を作る",
    variation: ["gmail", "自分が宛先"],
    distinctive: ["会議室の手配"],
    input: {
      work: { title: "会議室を手配する", detail: "来週の打ち合わせの会議室の手配", due: null },
      fact: { source: "gmail", kind: "メール", title: "来週の打ち合わせの会議室", appLines: ["種類: メール", "宛先: emi@example.com", "Cc: hiro@example.com", "あなたのメールアドレス: emi@example.com"], external: [{ author: "kato", at: "2026-11-28T09:00:00+09:00", text: "emi さん\n来週火曜の打ち合わせの会議室を押さえてもらえますか。" }] },
    },
    rationale: "手配を頼まれたのは宛先のあなた（emi）",
  }),
];
