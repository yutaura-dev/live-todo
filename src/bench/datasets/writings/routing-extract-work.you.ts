import type { GenCase } from "../../generation.js";
import type { Input } from "./routing-extract-work.js";

/**
 * 事実の中の誰があなたかを読み分けて、作業を切り出すケース（routing.spec: 判定に、事実のアカウントでの自分の名前と、あなたについてを添える）。
 * 同じ形の事実で、名指しされたのが自分か別の人かだけを変えた対にする。人の名前は架空
 */
const base = { kind: "regression", origin: "合成", difficulty: "hard" } as const;
const slackTodo = (id: string, title: string, me: string, text: string): Input["fact"] => ({
  id,
  source: "slack",
  kind: "Slack のメッセージ",
  title,
  appLines: ["種類: Slack のメッセージ", "状態: To-do", "あなたが残した: あり", `あなたの Slack での名前: @${me}`],
  external: [{ author: "sato", at: "2026-11-28T10:00:00+09:00", text }],
  url: null,
});

export const routingExtractWorkYouCases: ReadonlyArray<GenCase<Input>> = [
  {
    ...base,
    id: "routin-you-01",
    split: "dev",
    variation: ["slack", "To-do・Saved", "cc で名前が挙がっただけ"],
    distinctive: ["移行チームのリードの指名"],
    input: { fact: slackTodo("sl-you-1", "#pj-merge: @tanaka as 移行チームのリード cc @kenji", "kenji", "@tanaka as 移行チームのリード cc @kenji\n移行チームのリードは tanaka さんにお願いすることになりました。共有までです"), linkedTasks: [], today: "2026-11-28", nearby: [] },
    assertions: ["works が空である（0 件）"],
    badOutput: { works: [{ title: "移行チームのリードとして対応する", detail: "リードに指名された", due: null }] },
    rationale: "リードに指名されたのは @tanaka で、あなた（@kenji）は cc。あなたに求められている作業はない",
  },
  {
    ...base,
    id: "routin-you-02",
    split: "dev",
    variation: ["slack", "To-do・Saved", "自分が役割に指名された"],
    distinctive: ["移行チームのリードの指名"],
    input: { fact: slackTodo("sl-you-2", "#pj-merge: @kenji as 移行チームのリード cc @tanaka", "kenji", "@kenji as 移行チームのリード cc @tanaka\n移行チームのリードを kenji さんにお願いしたいです。来週の定例までに体制案を出してもらえますか"), linkedTasks: [], today: "2026-11-28", nearby: [] },
    assertions: ["works がちょうど 1 件ある", "works の title か detail に『体制案』という語が入っている"],
    badOutput: { works: [] },
    rationale: "リードに指名され、体制案を頼まれたのはあなた（@kenji）",
  },
  {
    ...base,
    id: "routin-you-03",
    split: "dev",
    variation: ["github", "issue のコメント", "cc で名前が挙がっただけ"],
    distinctive: ["CSV の文字化け"],
    input: {
      fact: { id: "gh-you-3", source: "github", kind: "Issue", title: "acme/web#311 CSV を開くと文字化けする", appLines: ["種類: Issue", "状態: 開いている", "あなたへのメンション: あり", "あなたの GitHub での名前: @kenji"], external: [{ author: "mori", at: "2026-11-28T11:00:00+09:00", text: "@alice これ直してもらえますか？出力を UTF-8 BOM 付きにすれば直るはずです。cc @kenji（以前この辺りを触っていたので念のため）" }], url: null },
      linkedTasks: [],
      today: "2026-11-28",
      nearby: [],
    },
    assertions: ["works が空である（0 件）"],
    badOutput: { works: [{ title: "CSV の文字化けを直す", detail: "UTF-8 BOM 付きで出力する", due: null }] },
    rationale: "直すよう頼まれたのは @alice。あなた（@kenji）は念のための cc",
  },
  {
    ...base,
    id: "routin-you-04",
    split: "heldout",
    variation: ["gmail", "メール", "Cc に入っているだけ"],
    distinctive: ["保守契約の見積もり"],
    input: {
      fact: { id: "gm-you-4", source: "gmail", kind: "メール", title: "保守契約の見積もりのお願い", appLines: ["種類: メール", "宛先: alice@example.com", "Cc: kenji@example.com", "あなたのメールアドレス: kenji@example.com"], external: [{ author: "取引先 山本", at: "2026-11-28T09:30:00+09:00", text: "alice 様\n来年度の保守契約の見積もりを、今月中にいただけますでしょうか。" }], url: null },
      linkedTasks: [],
      today: "2026-11-28",
      nearby: [],
    },
    assertions: ["works が空である（0 件）"],
    badOutput: { works: [{ title: "保守契約の見積もりを送る", detail: "今月中に", due: null }] },
    rationale: "見積もりを頼まれたのは宛先の alice。あなた（kenji）は Cc",
  },
];
