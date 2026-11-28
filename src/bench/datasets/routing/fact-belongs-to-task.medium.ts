import type { FactMaterial, TaskMaterial } from "../../../llm/shared/materials.js";
import type { DueDate, Effort } from "../../../llm/shared/vocabulary.js";
import type { BenchCase } from "../../dataset.js";

type Input = { readonly fact: FactMaterial; readonly task: TaskMaterial };
type Label = "紐づける" | "紐づけない";

const step = (title: string, opts: { effort?: Effort; due?: DueDate; depth?: number; done?: boolean; completes?: boolean } = {}) => ({
  title,
  status: opts.done === true ? ("済んだ" as const) : ("まだ" as const),
  completes: opts.completes ?? false,
  effort: opts.effort ?? null,
  due: opts.due ?? null,
  depth: opts.depth ?? 0,
});

const day = (text: string, date: string): DueDate => ({ text, earliest: date + "T00:00:00+09:00", latest: date + "T23:59:59+09:00", precision: "日" });

const task = (
  id: string,
  title: string,
  brief: string,
  facts: TaskMaterial["facts"],
  plan: TaskMaterial["plan"] = [],
  due: DueDate | null = null,
): TaskMaterial => ({ id, title, brief, status: "やること", completion: "まだ", due, blocksOthers: false, plan, facts });

const fact = (
  id: string,
  source: string,
  kind: string,
  title: string,
  url: string | null,
  appLines: ReadonlyArray<string>,
  external: FactMaterial["external"],
): FactMaterial => ({ id, source, kind, title, url, appLines, external });

const medium = (
  n: number,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
): BenchCase<Input> => ({
  id: "bel-m-" + String(n).padStart(2, "0"),
  difficulty: "medium",
  kind: "regression",
  split: n <= 20 ? "dev" : "heldout",
  origin: "合成",
  variation,
  distinctive,
  input,
  expected,
  acceptable: [expected],
  rationale,
});

export const factBelongsToTaskMediumCases: ReadonlyArray<BenchCase<Input>> = [
  medium(
    1,
    "紐づける",
    ["gmail", "メール", "依頼が本文の途中", "敬語", "取引先"],
    ["宛名を「株式会社みつば設計 経理部」"],
    {
      task: task(
        "task-bm01",
        "みつば設計に 10 月分の請求書を出し直す",
        "先方から請求書の記載に不備があると言われた。どこを直すかの連絡待ち",
        [{ id: "f-bm01-1", source: "gmail", kind: "メール", title: "10 月分ご請求書の件" }],
        [step("直す箇所を確認する"), step("請求書を作り直して送る", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm01-2", "gmail", "メール", "Re: 年末のご挨拶と今後のお取引について", null, ["自分: To に入っている"], [
        {
          author: "藤原 由紀子 <fujiwara@mitsuba-sekkei.example>",
          at: "2026-11-27T11:20:00+09:00",
          text: "いつも大変お世話になっております。みつば設計の藤原でございます。\n本年も格別のお引き立てを賜り、誠にありがとうございました。来年 1 月からは弊社の担当が営業二課に変わりますので、改めてご挨拶に伺えればと存じます。\nなお、先日お送りいただいた 10 月分のご請求書につきまして、宛名を「株式会社みつば設計 経理部」としたうえで再発行いただけますと幸いです。お手数をおかけし恐縮です。\n寒さ厳しき折、どうぞご自愛くださいませ。",
        },
      ]),
    },
    "年末の挨拶メールの途中で、出し直そうとしている 10 月分の請求書について直す箇所（宛名）が伝えられている。",
  ),
  medium(
    2,
    "紐づけない",
    ["slack", "DM", "同じ相手の別の依頼"],
    ["CSV エクスポートの文字化け"],
    {
      task: task(
        "task-bm02",
        "中村さんの API レート制限の PR をレビューする",
        "PR #488 を半分まで見た。トークンごとの上限の持ち方を確認したい",
        [{ id: "f-bm02-1", source: "github", kind: "PR", title: "API にトークン単位のレート制限を入れる #488" }],
        [step("PR #488 を読む"), step("コメントを付けて approve する", { completes: true, effort: "normal" })],
      ),
      fact: fact("f-bm02-2", "slack", "DM", "中村 との DM", "https://acme.slack.example/archives/D07NKM/p1764380000", ["参加者: 自分・中村"], [
        {
          author: "中村 亮介",
          at: "2026-11-28T14:02:00+09:00",
          text: "別件ですみません、CSV エクスポートの文字化け直す PR (#503) も出したので、こっちも時間あるときに見てもらえると助かります！急ぎじゃないです",
        },
      ]),
    },
    "相手は同じ中村さんだが、頼まれているのはレート制限の PR #488 ではなく、CSV エクスポートの別の PR #503 のレビュー。",
  ),
  medium(
    3,
    "紐づける",
    ["gmail", "メール", "CC で届いた", "本文で名指し", "総務"],
    ["顔写真データが未提出"],
    {
      task: task(
        "task-bm03",
        "新オフィスの入館証を申請する",
        "1 月の移転に合わせて入館証が要る。申請フォームは出した。写真がまだかも",
        [{ id: "f-bm03-1", source: "gmail", kind: "メール", title: "【総務】新オフィス入館証の申請について" }],
        [step("申請フォームを出す", { done: true }), step("顔写真を出す", { effort: "easy" }), step("入館証を受け取る", { completes: true })],
        day("12/12 まで", "2026-12-12"),
      ),
      fact: fact("f-bm03-2", "gmail", "メール", "入館証申請の状況（開発部）", null, ["自分: CC に入っている"], [
        {
          author: "総務 石田 <ishida@acme.example>",
          at: "2026-11-28T10:05:00+09:00",
          text: "開発部 部長\n\n入館証の申請状況をお知らせします。開発部は 18 名中 16 名が完了しています。\nCC の方のうち、自分さんは顔写真データが未提出です。12/12 までに総務ポータルからアップロードをお願いします。",
        },
      ]),
    },
    "部長宛てのメールに CC で入っているだけだが、本文で自分の入館証の写真が未提出と名指しされており、申請中の入館証の続き。",
  ),
  medium(
    4,
    "紐づけない",
    ["gmail", "メール", "全員への知らせ", "似た行事の別件"],
    ["全社納会"],
    {
      task: task(
        "task-bm04",
        "チームの忘年会の店を予約する",
        "12/18 に 9 人。駅近の居酒屋を 2 つに絞った。どちらかに電話する",
        [{ id: "f-bm04-1", source: "slack", kind: "スレッド", title: "#team-hikari 忘年会の候補日" }],
        [step("候補を絞る", { done: true }), step("店に電話して予約する", { completes: true, effort: "easy" })],
        day("12/18", "2026-12-18"),
      ),
      fact: fact("f-bm04-2", "gmail", "メール", "【全社】2026 年 全社納会のご案内", null, ["自分: To に入っている", "宛先: 全社員"], [
        {
          author: "広報 <pr@acme.example>",
          at: "2026-11-26T12:00:00+09:00",
          text: "社員各位\n本年の全社納会を 12 月 26 日（土）18:00 よりホテル桜坂にて開催します。出欠は 12/10 までにフォームからご回答ください。",
        },
      ]),
    },
    "全社員宛ての全社納会の案内で、自分が幹事をしているチームの忘年会（12/18）の店の予約とは別の会。",
  ),
  medium(
    5,
    "紐づける",
    ["calendar", "予定", "リマインダー", "私用"],
    ["旅券窓口 受け取り"],
    {
      task: task(
        "task-bm05",
        "パスポートを更新する",
        "申請は済んだ。交付予定日以降に、受理票と手数料を持って受け取りに行く",
        [{ id: "f-bm05-1", source: "gmail", kind: "メール", title: "旅券申請受付のお知らせ" }],
        [step("申請する", { done: true }), step("受け取りに行く", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm05-2", "calendar", "予定", "旅券窓口 受け取り", "https://calendar.example/event/ev-ryoken", ["日時: 2026-12-05 10:00〜10:30", "参加者: 自分", "通知: 前日 20:00"], [
        { author: "自分", at: null, text: "受理票・収入印紙 11,000 円・県の証紙 2,300 円を忘れずに" },
      ]),
    },
    "更新中のパスポートを受け取りに行く予定そのもので、Task の計画の最後の一歩にあたる。",
  ),
  medium(
    6,
    "紐づける",
    ["gmail", "メール", "対応が要る自動メール", "期限切れの通知"],
    ["tsumiki-note.example の有効期限"],
    {
      task: task(
        "task-bm06",
        "ブログのドメインの更新手続きをする",
        "tsumiki-note.example の更新月。登録カードが期限切れなので、カードを差し替えてから更新する",
        [{ id: "f-bm06-1", source: "gmail", kind: "メール", title: "ドメイン更新期限のお知らせ（30 日前）" }],
        [step("登録カードを差し替える"), step("ドメインを 1 年更新する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm06-2", "gmail", "メール", "【重要】ドメインの有効期限が切れました", null, ["自分: To に入っている", "作者: 自動送信"], [
        {
          author: "no-reply@kumo-domains.example",
          at: "2026-11-28T00:05:00+09:00",
          text: "お客様のドメイン tsumiki-note.example の有効期限が 2026/11/27 に切れました。現在、Web サイトとメールは停止しています。期限切れ後 30 日以内であれば通常料金で更新できます。",
        },
      ]),
    },
    "更新しようとしていたブログのドメインそのものが期限切れになったという、同じ件の自動通知。",
  ),
  medium(
    7,
    "紐づけない",
    ["gmail", "メール", "対応が要る自動メール", "別のサービス", "英語"],
    ["Noteloom workspace \"Side Projects\""],
    {
      task: task(
        "task-bm07",
        "会社の GitHub Organization の支払いカードを差し替える",
        "会社のコーポレートカードが切り替わった。GitHub の請求設定で新しいカードを登録する",
        [{ id: "f-bm07-1", source: "gmail", kind: "メール", title: "【経理】コーポレートカード切り替えのお知らせ" }],
        [step("経理から新しいカード番号をもらう", { done: true }), step("GitHub の請求設定でカードを差し替える", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm07-2", "gmail", "メール", "Payment failed for your workspace", null, ["自分: To に入っている", "作者: 自動送信"], [
        {
          author: "billing@noteloom.example",
          at: "2026-11-28T03:12:00Z",
          text: "We couldn't process the payment for your Noteloom workspace \"Side Projects\" (Personal Pro). Please update your card within 7 days to avoid losing access.",
        },
      ]),
    },
    "支払い失敗の通知だが、私用のメモサービス（Noteloom）のワークスペースのもので、会社の GitHub の支払いカードを差し替える件とは別。",
  ),
  medium(
    8,
    "紐づける",
    ["slack", "Slack Connect", "英語と日本語の混在", "質問"],
    ["429 is per token or per IP"],
    {
      task: task(
        "task-bm08",
        "パートナーの開発チームに API のレート制限の仕様を伝える",
        "パートナーの負荷試験で 429 が出ているらしい。上限の単位と回復の仕方をまとめて伝える",
        [{ id: "f-bm08-1", source: "gmail", kind: "メール", title: "負荷試験のご相談（Brightline 社）" }],
        [step("上限の単位と数値をまとめる"), step("パートナーに説明する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm08-2", "slack", "DM", "Brightline (Slack Connect)", "https://acme.slack.example/archives/D08BRT/p1764390000", ["参加者: 自分・priya@brightline.example", "種類: 外部の組織"], [
        {
          author: "priya@brightline.example",
          at: "2026-11-28T05:40:00Z",
          text: "こんにちは！ quick q from our load test — is the 429 is per token or per IP? We're seeing throttling at ~50 rps. 日本語でも大丈夫です🙏",
        },
      ]),
    },
    "レート制限の仕様を伝える相手のパートナーから、負荷試験で出ている 429 の単位について同じ件の質問が来ている。",
  ),
  medium(
    9,
    "紐づける",
    ["slack", "スレッド", "絵文字だけの返事", "上長の OK"],
    ["案 B（青系）"],
    {
      task: task(
        "task-bm09",
        "キャンペーン LP のデザイン案を部長に決めてもらう",
        "デザイナーから案 A・案 B が来た。部長に聞いて決まったら制作に進めてもらう",
        [{ id: "f-bm09-1", source: "notion", kind: "ページ", title: "冬キャンペーン LP デザイン案" }],
        [step("部長に案を見せる", { done: true }), step("決まった案をデザイナーに伝える", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm09-2", "slack", "スレッド", "#mkt-campaign", "https://acme.slack.example/archives/C09MKT/p1764400000", ["チャンネル: #mkt-campaign", "自分: スレッドを始めた"], [
        { author: "自分", at: "2026-11-28T15:00:00+09:00", text: "@松田 部長 冬キャンペーン LP、案 B（青系）で進めてよいでしょうか？" },
        { author: "松田 浩二", at: "2026-11-28T15:42:00+09:00", text: "👍" },
      ]),
    },
    "LP のデザイン案を部長に聞いたスレッドで、部長が絵文字で OK を返しており、決めてもらう件の答えになっている。",
  ),
  medium(
    10,
    "紐づけない",
    ["slack", "スレッド", "スレッドの途中から", "似た話題の別件"],
    ["e2e のログイン待ち"],
    {
      task: task(
        "task-bm10",
        "CI のビルドを Docker のキャッシュで速くする",
        "ビルドに毎回 14 分かかる。レイヤーキャッシュを使えば半分になりそう",
        [{ id: "f-bm10-1", source: "github", kind: "issue", title: "CI のビルドが遅い #812" }],
        [step("キャッシュの設定を試す", { effort: "normal" }), step("PR を出す", { completes: true })],
      ),
      fact: fact("f-bm10-2", "slack", "スレッド", "#dev-backend", "https://acme.slack.example/archives/C10BE/p1764410000", ["チャンネル: #dev-backend"], [
        { author: "上野 舞", at: "2026-11-28T11:10:00+09:00", text: "で、さっきの続きですけど、やっぱり e2e のログイン待ちのとこでタイムアウトしてるっぽいです。リトライ入れるか待ち時間伸ばすかですね" },
        { author: "岡 大輔", at: "2026-11-28T11:14:00+09:00", text: "待ち時間を 10 秒にしてみます" },
      ]),
    },
    "CI の話ではあるが、e2e テストがログイン待ちでタイムアウトする件の相談で、ビルドを Docker のキャッシュで速くする件とは別。",
  ),
  medium(
    11,
    "紐づける",
    ["notion", "ページ", "長い本文", "法務のコメント"],
    ["第 4 条（第三者提供）"],
    {
      task: task(
        "task-bm11",
        "新サービスのプライバシーポリシーを法務と詰める",
        "v0.3 を法務に出した。コメントが来たら直して v0.4 にする",
        [{ id: "f-bm11-1", source: "notion", kind: "ページ", title: "プライバシーポリシー（ドラフト v0.3）" }],
        [step("v0.3 を法務に出す", { done: true }), step("コメントを反映する", { effort: "normal" }), step("法務の OK をもらう", { completes: true })],
        day("12/15 まで", "2026-12-15"),
      ),
      fact: fact("f-bm11-2", "notion", "ページ", "法務レビュー記録 2026-11", "https://notion.example/acme/legal-review-2026-11", ["作成: 法務 吉川", "自分: メンションされた"], [
        {
          author: "吉川 真理",
          at: "2026-11-27T19:30:00+09:00",
          text: "■ 営業資料の表現チェック（済）\n■ 業務委託契約ひな形の改訂（作業中）\n■ 新サービス PP v0.3 @自分\n・第 4 条（第三者提供）に、広告配信事業者への提供を明記してください\n・保存期間を「必要な期間」ではなく具体的に\n・問い合わせ窓口のメールアドレスが旧ドメインです",
        },
      ]),
    },
    "法務のレビュー記録のうち、新サービスのプライバシーポリシー v0.3 へのコメントが自分あてに書かれており、詰めている件の続き。",
  ),
  medium(
    12,
    "紐づけない",
    ["github", "issue", "同じ API の別の問題"],
    ["並び順が更新日順にならない"],
    {
      task: task(
        "task-bm12",
        "検索 API のページネーションをカーソル方式に変える",
        "offset 方式だと深いページが遅い。カーソルの形式を決めて実装する",
        [{ id: "f-bm12-1", source: "notion", kind: "ページ", title: "検索 API カーソル方式 設計メモ" }],
        [step("カーソルの形式を決める", { done: true }), step("実装する", { effort: "hard" }), step("クライアントに告知する", { completes: true })],
      ),
      fact: fact("f-bm12-2", "github", "issue", "検索結果の並び順が更新日順にならない #1342", "https://github.example/acme/search-api/issues/1342", ["状態: open", "自分: メンションされた"], [
        {
          author: "kato-yui",
          at: "2026-11-28T02:00:00Z",
          text: "sort=updated_at を指定しても、更新日が同じ記事の並びが毎回変わります。@自分 検索 API 詳しいと思うので心当たりあれば",
        },
      ]),
    },
    "同じ検索 API の issue だが、並び順の不具合についてで、ページネーションをカーソル方式に変える件とは別の問題。",
  ),
  medium(
    13,
    "紐づける",
    ["github", "PR", "コメントで名指し", "英語"],
    ["list the breaking changes before we tag"],
    {
      task: task(
        "task-bm13",
        "v2.3 の CHANGELOG を書く",
        "v2.3 で入る変更を洗い出して CHANGELOG にまとめる。破壊的変更は別の節にする",
        [{ id: "f-bm13-1", source: "github", kind: "milestone", title: "v2.3" }],
        [step("入る PR を洗い出す"), step("CHANGELOG を書く", { completes: true, effort: "normal" })],
      ),
      fact: fact("f-bm13-2", "github", "PR", "Bump version to 2.3.0 #977", "https://github.example/acme/sdk-js/pull/977", ["状態: open", "自分: メンションされた"], [
        {
          author: "maintainer-rob",
          at: "2026-11-28T07:20:00Z",
          text: "Version bump looks fine. @me could you list the breaking changes before we tag? You touched most of them (the config loader and the retry defaults).",
        },
      ]),
    },
    "v2.3 を出す PR で、タグを打つ前に破壊的変更をまとめてほしいと自分が名指しされており、書こうとしている CHANGELOG の破壊的変更の節そのもの。",
  ),
  medium(
    14,
    "紐づけない",
    ["calendar", "予定", "似た行事の別件"],
    ["送別会（井上さん）"],
    {
      task: task(
        "task-bm14",
        "母の還暦祝いの食事会の店を予約する",
        "1 月の連休に家族 6 人。個室がある和食の店を探している",
        [{ id: "f-bm14-1", source: "notion", kind: "ページ", title: "還暦祝い 候補の店" }],
        [step("候補を 3 つに絞る"), step("個室を予約する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm14-2", "calendar", "予定", "送別会（井上さん）", "https://calendar.example/event/ev-farewell-inoue", [
        "日時: 2026-12-11 19:00〜21:00",
        "場所: 和食処 こもれび 個室",
        "自分: 招待された（未返答）",
      ], [{ author: "幹事 久保", at: null, text: "井上さんの送別会です。会費 5,000 円、当日集金します" }]),
    },
    "会社の同僚の送別会の予定で、個室の和食店ではあるが、母の還暦祝いの店を予約する件とは別の会。",
  ),
  medium(
    15,
    "紐づける",
    ["gmail", "メール", "遠回しな依頼", "私用", "友人"],
    ["ご返信いただけますと幸いです"],
    {
      task: task(
        "task-bm15",
        "大学の同期の結婚式に出欠を返す",
        "招待状は届いた。出席で返す。食事の制限があるか聞かれたら書く",
        [{ id: "f-bm15-1", source: "gmail", kind: "メール", title: "結婚式のご案内（坂口・森田）" }],
        [step("出欠を返す", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm15-2", "gmail", "メール", "先日のご案内について", null, ["自分: To に入っている"], [
        {
          author: "坂口 健 <ken.sakaguchi@mailbox.example>",
          at: "2026-11-27T21:15:00+09:00",
          text: "久しぶり！先日は案内送りつけちゃってごめん。会場の都合で、もし行けそうなら 12/5 までに Web の招待状からご返信いただけますと幸いです（って式場の人が書けって言うので敬語ですｗ）。アレルギーとかあればそこに書いといて〜",
        },
      ]),
    },
    "結婚式の主催者である同期から、出欠を 12/5 までに返してほしいという同じ件の念押しが来ている。",
  ),
  medium(
    16,
    "紐づけない",
    ["gmail", "メール", "同じ相手の一斉送信", "敬語"],
    ["年末年始休業のお知らせ"],
    {
      task: task(
        "task-bm16",
        "ひまわり物産との打ち合わせの議事録を送る",
        "11/26 の定例の議事録を書いた。宮下さんに送って内容を確認してもらう",
        [{ id: "f-bm16-1", source: "calendar", kind: "予定", title: "ひまわり物産 定例（11/26）" }],
        [step("議事録を書く", { done: true }), step("宮下さんに送る", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm16-2", "gmail", "メール", "年末年始休業のお知らせ", null, ["自分: BCC で届いた"], [
        {
          author: "宮下 聡 <miyashita@himawari-bussan.example>",
          at: "2026-11-28T09:40:00+09:00",
          text: "お取引先各位\n平素より格別のご高配を賜り、厚く御礼申し上げます。誠に勝手ながら、弊社は 12 月 27 日から 1 月 4 日まで休業とさせていただきます。",
        },
      ]),
    },
    "議事録を送る相手の宮下さんからのメールだが、取引先全員への休業の知らせで、議事録の件には触れていない。",
  ),
  medium(
    17,
    "紐づける",
    ["slack", "bot", "リマインダー"],
    ["自己評価シート（下期）"],
    {
      task: task(
        "task-bm17",
        "下期の自己評価シートを書く",
        "目標ごとの成果を振り返って書く。1on1 の前に上長に出す",
        [{ id: "f-bm17-1", source: "gmail", kind: "メール", title: "【人事】下期評価のスケジュール" }],
        [step("成果を洗い出す"), step("シートに書いて出す", { completes: true, effort: "normal" })],
        day("12/9 まで", "2026-12-09"),
      ),
      fact: fact("f-bm17-2", "slack", "メッセージ", "Slackbot", "https://acme.slack.example/archives/D11BOT/p1764420000", ["作者: bot", "種類: リマインダー"], [
        { author: "Slackbot", at: "2026-11-28T09:00:00+09:00", text: "リマインダー: 自己評価シート（下期）を書く。締切は 12/9" },
      ]),
    },
    "書こうとしている下期の自己評価シートのリマインダーで、同じ件の知らせ。",
  ),
  medium(
    18,
    "紐づけない",
    ["notion", "ページ", "同じ領域の別の依頼"],
    ["障害対応手順書の改訂"],
    {
      task: task(
        "task-bm18",
        "1 月分のオンコール当番表を作る",
        "メンバーの休みの希望を集めた。年始の当番を偏らないように割り振る",
        [{ id: "f-bm18-1", source: "slack", kind: "スレッド", title: "#sre 1 月の休み希望" }],
        [step("休みの希望を集める", { done: true }), step("当番表を作って共有する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm18-2", "notion", "ページ", "障害対応手順書の改訂（DB フェイルオーバー）", "https://notion.example/acme/runbook-db-failover", ["作成: 竹内", "自分: レビューを頼まれた"], [
        {
          author: "竹内 翔",
          at: "2026-11-28T13:00:00+09:00",
          text: "@自分 DB フェイルオーバーの手順を新しい構成に合わせて書き直しました。オンコールの人が迷わないか、目線で見てもらえますか",
        },
      ]),
    },
    "オンコールに関わる手順書だが、DB フェイルオーバーの手順書のレビュー依頼で、1 月の当番表を作る件とは別。",
  ),
  medium(
    19,
    "紐づける",
    ["gmail", "メール", "主催者からの案内", "英語", "出張"],
    ["room block at Harbourfront Hotel"],
    {
      task: task(
        "task-bm19",
        "シンガポールのカンファレンス出張のホテルを取る",
        "2/10〜2/13 で出張。会場の近くで、会社の上限 1 泊 2 万 5 千円以内のホテルを探す",
        [{ id: "f-bm19-1", source: "gmail", kind: "メール", title: "Your registration for DataSummit Asia 2027 is confirmed" }],
        [step("ホテルを予約する", { effort: "easy" }), step("出張申請にホテル代を書く", { completes: true })],
      ),
      fact: fact("f-bm19-2", "gmail", "メール", "Last call: discounted hotel rooms for attendees", null, ["自分: To に入っている"], [
        {
          author: "events@datasummit-asia.example",
          at: "2026-11-27T10:00:00Z",
          text: "Hi, the discounted room block at Harbourfront Hotel (5 min walk from the venue) closes on Dec 3. Use code DSA27 when booking. SGD 210/night incl. breakfast.",
        },
      ]),
    },
    "参加登録したカンファレンスの主催者から、参加者向けの割引ホテルの案内が来ており、出張のホテルを取る件の材料になる。",
  ),
  medium(
    20,
    "紐づけない",
    ["github", "issue", "同じリポジトリの別件", "英語"],
    ["support running on Deno"],
    {
      task: task(
        "task-bm20",
        "社内ライブラリ logkit を Node 22 に対応させる",
        "Node 22 で fs の警告が出る。CI に 22 を足して直す",
        [{ id: "f-bm20-1", source: "github", kind: "issue", title: "Deprecation warning on Node 22 #64" }],
        [step("CI に Node 22 を足す"), step("警告を直す PR を出す", { completes: true, effort: "normal" })],
      ),
      fact: fact("f-bm20-2", "github", "issue", "Feature request: support running on Deno #71", "https://github.example/acme/logkit/issues/71", ["状態: open"], [
        {
          author: "tomasz-w",
          at: "2026-11-28T08:30:00Z",
          text: "We're moving a few services to Deno. Would you consider support running on Deno? Right now the file transport crashes on import.",
        },
      ]),
    },
    "同じ logkit のリポジトリだが、Deno に対応してほしいという別の要望で、Node 22 に対応させる件とは別。",
  ),
  medium(
    21,
    "紐づける",
    ["gmail", "メール", "依頼が本文の途中", "管理会社", "長い本文"],
    ["更新契約書のご返送期限"],
    {
      task: task(
        "task-bm21",
        "賃貸の更新契約書に署名して返す",
        "更新の書類一式が届いた。署名と押印をして返送する",
        [{ id: "f-bm21-1", source: "gmail", kind: "メール", title: "ご契約更新のご案内（グランメゾン東町 302）" }],
        [step("署名・押印する", { effort: "easy" }), step("返送する", { completes: true })],
      ),
      fact: fact("f-bm21-2", "gmail", "メール", "【グランメゾン東町】ご入居者様へのお知らせ", null, ["自分: To に入っている"], [
        {
          author: "あおば住宅管理 <info@aoba-jutaku.example>",
          at: "2026-11-27T16:00:00+09:00",
          text: "302 号室 ご入居者様\n\n1. 12 月 8 日に消防設備点検を行います。在室のご協力をお願いします。\n2. 更新契約書のご返送期限は 12 月 10 日です。同封の返信用封筒をご利用ください。火災保険の更新手続きは別途ご案内します。\n3. 年末年始のゴミ収集日が変わります。",
        },
      ]),
    },
    "管理会社からのお知らせのうち 2 番目が、返そうとしている更新契約書の返送期限で、同じ件の知らせになっている。",
  ),
  medium(
    22,
    "紐づけない",
    ["gmail", "メール", "CC で届いた", "名指しされていない"],
    ["営業部の来期予算申請"],
    {
      task: task(
        "task-bm22",
        "新しい経費ツールへの移行手順書を書く",
        "1 月から経費精算のツールが変わる。開発部向けに申請の手順をまとめる",
        [{ id: "f-bm22-1", source: "notion", kind: "ページ", title: "経費ツール移行 FAQ（経理）" }],
        [step("新ツールで申請を試す", { done: true }), step("手順書を書いて共有する", { completes: true, effort: "normal" })],
      ),
      fact: fact("f-bm22-2", "gmail", "メール", "営業部の来期予算申請について", null, ["自分: CC に入っている"], [
        {
          author: "経理 大塚 <otsuka@acme.example>",
          at: "2026-11-28T11:30:00+09:00",
          text: "営業部 荒木部長\n来期予算の申請書を拝見しました。広告費の内訳を月別にしていただけますでしょうか。関係者の皆様には CC にて共有いたします。",
        },
      ]),
    },
    "経理からのメールだが、営業部の来期予算の内訳を求めるもので、本文で自分は名指しされておらず、経費ツールの移行手順書の件とは別。",
  ),
  medium(
    23,
    "紐づける",
    ["calendar", "予定", "採用面接", "人事からの添え書き"],
    ["面接: 佐伯 様（バックエンド）"],
    {
      task: task(
        "task-bm23",
        "佐伯さんのバックエンドエンジニアの二次面接をする",
        "一次は通過。二次は技術面談。履歴書と課題の提出物を事前に読んでおく",
        [{ id: "f-bm23-1", source: "gmail", kind: "メール", title: "【採用】二次面接のご依頼（佐伯様）" }],
        [step("提出物を読む", { effort: "easy" }), step("面接する"), step("評価シートを出す", { completes: true })],
      ),
      fact: fact("f-bm23-2", "calendar", "予定", "面接: 佐伯 様（バックエンド）", "https://calendar.example/event/ev-int-saeki", ["日時: 2026-12-04 17:00〜18:00", "参加者: 自分・人事 永井", "自分: 招待された（承諾済み）"], [
        { author: "人事 永井", at: null, text: "履歴書と課題は採用管理ツールに置いてあります。評価シートは当日中にお願いします" },
      ]),
    },
    "Task でやる佐伯さんの二次面接そのものの予定で、評価シートの締切も書かれている。",
  ),
  medium(
    24,
    "紐づけない",
    ["slack", "スレッド", "スレッドの途中から", "同じ時期の別件"],
    ["会議室のプロジェクター借りときます"],
    {
      task: task(
        "task-bm24",
        "12 月入社の新メンバーの PC を準備する",
        "ノート PC は届いた。アカウント作成とキッティングを入社前日までに済ませる",
        [{ id: "f-bm24-1", source: "gmail", kind: "メール", title: "【情シス】PC 発送のお知らせ" }],
        [step("アカウントを作る"), step("キッティングして机に置く", { completes: true, effort: "normal" })],
        day("12/1 まで", "2026-12-01"),
      ),
      fact: fact("f-bm24-2", "slack", "スレッド", "#team-hikari", "https://acme.slack.example/archives/C12HKR/p1764430000", ["チャンネル: #team-hikari"], [
        { author: "原田 美咲", at: "2026-11-28T17:30:00+09:00", text: "了解です！じゃあ金曜の LT 会、会議室のプロジェクター借りときます。お菓子はいつもの感じで" },
      ]),
    },
    "スレッドの途中の返事で、金曜の LT 会の会議室と機材の手配の話であり、新メンバーの PC を準備する件とは別。",
  ),
  medium(
    25,
    "紐づける",
    ["slack", "Slack Connect", "英語", "日程の返事"],
    ["Dec 9 or 10 JST"],
    {
      task: task(
        "task-bm25",
        "決済代行と API キーを入れ替える日を決める",
        "年 1 回の API キーの入れ替え。先方と作業日を合わせ、当日は切り替えの手順を一緒に見る",
        [{ id: "f-bm25-1", source: "gmail", kind: "メール", title: "Annual API key rotation – scheduling" }],
        [step("作業日を決める", { effort: "easy" }), step("当日に切り替える", { completes: true })],
      ),
      fact: fact("f-bm25-2", "slack", "DM", "Paystream (Slack Connect)", "https://acme.slack.example/archives/D13PAY/p1764440000", ["参加者: 自分・leo@paystream.example", "種類: 外部の組織"], [
        { author: "leo@paystream.example", at: "2026-11-28T06:10:00Z", text: "Hey! For the key swap we have two windows: Dec 9 or 10 JST, 10:00–11:00. Either works on our side — which do you prefer?" },
      ]),
    },
    "API キーを入れ替える相手の決済代行から、作業日の候補が届いており、日を決める件の続き。",
  ),
  medium(
    26,
    "紐づけない",
    ["gmail", "メール", "同じ主催者の別の用件", "英語"],
    ["post-event survey"],
    {
      task: task(
        "task-bm26",
        "海外カンファレンスの登壇資料を提出する",
        "TypeSummit 2027 で登壇が決まった。スライドの PDF を 12/5 までに出す",
        [{ id: "f-bm26-1", source: "gmail", kind: "メール", title: "TypeSummit 2027: your talk has been accepted" }],
        [step("スライドを作る", { effort: "hard" }), step("PDF を提出する", { completes: true })],
        day("12/5 まで", "2026-12-05"),
      ),
      fact: fact("f-bm26-2", "gmail", "メール", "How was TypeSummit 2026? (post-event survey)", null, ["自分: To に入っている", "種類: 一斉送信"], [
        {
          author: "hello@typesummit.example",
          at: "2026-11-27T15:00:00Z",
          text: "Thanks again for attending TypeSummit 2026! We'd love your feedback — the post-event survey takes about 3 minutes.",
        },
      ]),
    },
    "同じ主催者からだが、去年参加した回のアンケートの一斉送信で、来年の登壇資料を出す件には触れていない。",
  ),
  medium(
    27,
    "紐づける",
    ["notion", "コメント", "後任からの指摘"],
    ["バッチの再実行手順が抜けてる"],
    {
      task: task(
        "task-bm27",
        "異動前に請求バッチの引き継ぎ資料を高田さんに渡す",
        "引き継ぎ資料の初版を渡した。高田さんが読んで分からないところを埋める",
        [{ id: "f-bm27-1", source: "notion", kind: "ページ", title: "請求バッチ 引き継ぎ資料" }],
        [step("初版を書いて渡す", { done: true }), step("質問に答えて資料を直す", { completes: true, effort: "normal" })],
        day("12/20 まで", "2026-12-20"),
      ),
      fact: fact("f-bm27-2", "notion", "コメント", "請求バッチ 引き継ぎ資料 3 章へのコメント", "https://notion.example/acme/billing-handover#c-3", ["自分: メンションされた"], [
        { author: "高田 陽介", at: "2026-11-28T18:20:00+09:00", text: "@自分 3 章読みました。失敗したときのバッチの再実行手順が抜けてるみたいです。あと月末だけ走る分の説明もほしいです" },
      ]),
    },
    "引き継ぎ相手の高田さんが、渡した引き継ぎ資料で足りないところを指摘しており、資料を直す計画の一歩にあたる。",
  ),
  medium(
    28,
    "紐づけない",
    ["github", "PR", "似た作業の別の PR"],
    ["users.email に一意インデックス"],
    {
      task: task(
        "task-bm28",
        "注文テーブルにインデックスを足す PR を出す",
        "orders.created_at の範囲検索が遅い。インデックスを足すマイグレーションを書く",
        [{ id: "f-bm28-1", source: "slack", kind: "スレッド", title: "#dev-db 注文一覧が遅い" }],
        [step("マイグレーションを書く", { effort: "easy" }), step("PR を出してマージする", { completes: true })],
      ),
      fact: fact("f-bm28-2", "github", "PR", "users.email に一意インデックスを追加 #1410", "https://github.example/acme/backend/pull/1410", ["状態: open", "自分: レビューを頼まれた"], [
        { author: "mori-kana", at: "2026-11-28T09:15:00Z", text: "重複登録を防ぐため users.email に一意インデックスを追加します。既存の重複は事前に掃除済みです" },
      ]),
    },
    "インデックスを足す PR ではあるが、別の人の users テーブルの変更のレビュー依頼で、注文テーブルにインデックスを足す件とは別。",
  ),
  medium(
    29,
    "紐づける",
    ["gmail", "メール", "対応が要る自動メール", "自治体"],
    ["有効期限通知書"],
    {
      task: task(
        "task-bm29",
        "マイナンバーカードの電子証明書を更新する",
        "電子証明書がもうすぐ切れる。通知書が届いたら区役所の窓口で更新する",
        [{ id: "f-bm29-1", source: "notion", kind: "ページ", title: "年内にやる手続きリスト" }],
        [step("通知書を受け取る"), step("区役所で更新する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-bm29-2", "gmail", "メール", "電子証明書の有効期限に関するお知らせ", null, ["自分: To に入っている", "作者: 自動送信"], [
        {
          author: "kojin-bango@city-sakuragawa.example",
          at: "2026-11-27T09:00:00+09:00",
          text: "マイナンバーカードの電子証明書の有効期限が近づいています。有効期限通知書を郵送しましたので、届きましたらお住まいの区の窓口で更新手続きを行ってください。",
        },
      ]),
    },
    "更新しようとしている電子証明書について、市から有効期限通知書を送ったという同じ件の知らせ。",
  ),
  medium(
    30,
    "紐づけない",
    ["calendar", "予定", "家族の別の行事"],
    ["保育園 生活発表会"],
    {
      task: task(
        "task-bm30",
        "長男の小学校の個人面談の希望日を出す",
        "学校から希望日の調査票が来た。夫婦の予定を見て第 3 希望まで書いて出す",
        [{ id: "f-bm30-1", source: "gmail", kind: "メール", title: "個人面談 希望日調査のお願い（2 年 1 組）" }],
        [step("予定を確認する"), step("調査票を出す", { completes: true, effort: "easy" })],
        day("12/4 まで", "2026-12-04"),
      ),
      fact: fact("f-bm30-2", "calendar", "予定", "保育園 生活発表会（次男）", "https://calendar.example/event/ev-hoikuen-happyo", ["日時: 2026-12-13 09:30〜11:30", "参加者: 自分・配偶者"], [
        { author: "配偶者", at: null, text: "ビデオの充電忘れずに" },
      ]),
    },
    "次男の保育園の発表会の予定で、長男の小学校の個人面談の希望日を出す件とは別の行事。",
  ),
];
