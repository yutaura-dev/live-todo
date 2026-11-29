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

const easy = (
  n: number,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
): BenchCase<Input> => ({
  id: "bel-e-" + String(n).padStart(2, "0"),
  difficulty: "easy",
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

export const factBelongsToTaskCases: ReadonlyArray<BenchCase<Input>> = [
  easy(
    1,
    "紐づける",
    ["slack", "DM", "再レビュー依頼", "PR の続き"],
    ["webhook のリトライ回数"],
    {
      task: task(
        "task-b01",
        "決済 webhook のリトライ処理の PR をレビューする",
        "中島さんの PR #482 に 2 点コメントした。修正が来たら再レビューする",
        [{ id: "f-b01-1", source: "github", kind: "PR", title: "Add retry for payment webhook #482" }],
        [step("初回レビュー", { done: true }), step("修正後に再レビューして approve", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-b01-2", "slack", "DM", "中島 との DM", "https://acme.slack.example/archives/D01NKJ/p1764300000", ["参加者: 自分・中島"], [
        { author: "中島 拓也", at: "2026-11-28T10:12:00+09:00", text: "#482 指摘もらったとこ直しました！webhook のリトライ回数は定数に切り出してます。お手すきで再レビューお願いします🙏" },
      ]),
    },
    "レビュー中の PR #482 の作者から、指摘を直したので再レビューしてほしいという同じ件の続きが届いている。",
  ),
  easy(
    2,
    "紐づけない",
    ["gmail", "メール", "発送通知", "サービスの通知"],
    ["ワイヤレスイヤホン（ホワイト）"],
    {
      task: task(
        "task-b02",
        "確定申告用に医療費の領収書をまとめる",
        "歯科と眼科の領収書は集めた。薬局のぶんを探して合計を出す",
        [{ id: "f-b02-1", source: "notion", kind: "ページ", title: "2026 年 医療費メモ" }],
        [step("病院の領収書を集める", { done: true }), step("薬局の領収書を探す"), step("合計を出して明細書に書く", { completes: true })],
      ),
      fact: fact("f-b02-2", "gmail", "メール", "ご注文の商品を発送しました", null, ["自分: To に入っている"], [
        { author: "shop@kaimono-mall.example", at: "2026-11-27T18:40:00+09:00", text: "ご注文いただいた「ワイヤレスイヤホン（ホワイト）」を本日発送しました。お届け予定日: 11/29（土）" },
      ]),
    },
    "通販の発送通知で、医療費の領収書をまとめる Task とは関係がない。",
  ),
  easy(
    3,
    "紐づける",
    ["calendar", "予定", "打ち合わせの日程", "計画の一歩"],
    ["採用計画すり合わせ"],
    {
      task: task(
        "task-b03",
        "山本さんと来期のエンジニア採用計画をすり合わせる",
        "たたき台は作った。山本さんと 30 分とって人数と時期を合わせる",
        [{ id: "f-b03-1", source: "notion", kind: "ページ", title: "2027 年度 採用計画（たたき台）" }],
        [step("たたき台を作る", { done: true }), step("山本さんと打ち合わせる", { effort: "easy" }), step("合意した内容を人事に送る", { completes: true })],
      ),
      fact: fact("f-b03-2", "calendar", "予定", "採用計画すり合わせ（山本・自分）", "https://calendar.example/event/ev-7k21", [
        "日時: 2026-12-03 14:00〜14:30",
        "参加者: 自分・山本",
        "自分: 招待された（承諾済み）",
      ], [{ author: "山本 恵", at: null, text: "たたき台見ておきます。人数と入社時期だけ決めましょう" }]),
    },
    "Task の計画にある山本さんとの打ち合わせそのものの予定が入った。",
  ),
  easy(
    4,
    "紐づけない",
    ["github", "PR", "依存更新", "bot", "英語"],
    ["Bump eslint from 9.1.0 to 9.2.0"],
    {
      task: task(
        "task-b04",
        "社内 Wiki の検索が遅い件を調べる",
        "全文検索のクエリに 3 秒以上かかる。インデックスが効いているか確認する",
        [{ id: "f-b04-1", source: "slack", kind: "スレッド", title: "#wiki-help Wiki の検索遅すぎ問題" }],
        [step("遅いクエリのログを取る"), step("インデックスを確認する"), step("原因と対処を #wiki-help に書く", { completes: true })],
      ),
      fact: fact("f-b04-2", "github", "PR", "Bump eslint from 9.1.0 to 9.2.0", "https://github.example/acme/dashboard/pull/911", ["状態: open", "作者: bot"], [
        { author: "depbot[bot]", at: "2026-11-28T06:00:00Z", text: "Bumps eslint from 9.1.0 to 9.2.0. Release notes and changelog are available in the upstream repository." },
      ]),
    },
    "ダッシュボードの依存更新の自動 PR で、Wiki の検索速度の調査とは別件。",
  ),
  easy(
    5,
    "紐づける",
    ["gmail", "メール", "顧客", "見積もりの条件変更", "英語"],
    ["50 seats instead of 30"],
    {
      task: task(
        "task-b05",
        "Northwind Trading に年間ライセンスの見積もりを出す",
        "30 席で見積もりを作って先週送った。先方の返事待ち",
        [{ id: "f-b05-1", source: "gmail", kind: "メール", title: "Annual license quote for Northwind Trading" }],
        [step("30 席で見積もりを送る", { done: true }), step("先方の返事を受けて確定版を送る", { completes: true })],
      ),
      fact: fact("f-b05-2", "gmail", "メール", "Re: Annual license quote – seat count", null, ["自分: To に入っている"], [
        {
          author: "olivia.grant@northwind-trading.example",
          at: "2026-11-27T22:15:00Z",
          text: "Thanks for the quote. Our team grew this quarter, so could you revise it for 50 seats instead of 30? Everything else looks good.",
        },
      ]),
    },
    "見積もりを送った Northwind の担当者が、同じ見積もりの席数を変えて出し直してほしいと返してきた。",
  ),
  easy(
    6,
    "紐づけない",
    ["slack", "チャンネル", "障害の相談", "同僚"],
    ["staging の DB 落ちてる"],
    {
      task: task(
        "task-b06",
        "引っ越しの住所変更を各所に届け出る",
        "転入届は出した。銀行とカード会社がまだ",
        [{ id: "f-b06-1", source: "notion", kind: "ページ", title: "引っ越しやることリスト" }],
        [step("転入届", { done: true }), step("銀行の住所変更"), step("クレジットカードの住所変更", { completes: true })],
      ),
      fact: fact("f-b06-2", "slack", "スレッド", "#dev-infra", "https://acme.slack.example/archives/C02INFRA/p1764310000", ["チャンネル: #dev-infra"], [
        { author: "小池 遥", at: "2026-11-28T11:03:00+09:00", text: "staging の DB 落ちてるっぽいです、誰か見れます？" },
      ]),
    },
    "staging の障害の相談で、私用の住所変更の届け出とは関係がない。",
  ),
  easy(
    7,
    "紐づける",
    ["notion", "ページ", "改訂の指示", "上司"],
    ["勤怠システムのスクショが古い"],
    {
      task: task(
        "task-b07",
        "新入社員向けのオンボーディング資料を更新する",
        "1 月入社に間に合わせたい。どこが古いかを洗い出すところから",
        [{ id: "f-b07-1", source: "notion", kind: "ページ", title: "新入社員オンボーディング資料 2026" }],
        [step("古い箇所を洗い出す"), step("資料を直す", { effort: "normal" }), step("上司に見てもらう", { completes: true })],
        day("12/20 まで", "2026-12-20"),
      ),
      fact: fact("f-b07-2", "notion", "ページ", "オンボーディング資料 改訂メモ", "https://notion.example/acme/onboarding-revise-a91f", ["作成: 前田", "自分: メンションされた"], [
        { author: "前田 和彦", at: "2026-11-26T17:20:00+09:00", text: "@自分 オンボ資料の直してほしいとこまとめました。・勤怠システムのスクショが古い ・Slack のチャンネル一覧 ・PC 受け取りの流れ" },
      ]),
    },
    "更新しようとしているオンボーディング資料について、上司が直す箇所をまとめてくれたもので、Task の計画の洗い出しそのもの。",
  ),
  easy(
    8,
    "紐づけない",
    ["calendar", "予定", "定例の 1on1"],
    ["1on1（林さん）"],
    {
      task: task(
        "task-b08",
        "車検の予約を入れる",
        "12 月末で車検が切れる。近所の整備工場に電話して日程を決める",
        [{ id: "f-b08-1", source: "gmail", kind: "メール", title: "【ご案内】車検満了日が近づいています" }],
        [step("整備工場に電話して予約する", { completes: true, effort: "easy" })],
        day("12/25 まで", "2026-12-25"),
      ),
      fact: fact("f-b08-2", "calendar", "予定", "1on1（林さん）", "https://calendar.example/event/ev-1on1-hayashi", ["日時: 2026-12-02 16:00〜16:30", "参加者: 自分・林", "繰り返し: 隔週"], []),
    },
    "会社の定例 1on1 の予定で、車検の予約とは別件。",
  ),
  easy(
    9,
    "紐づける",
    ["github", "PR", "同僚が直した", "英語"],
    ["race condition in UserExportJob spec"],
    {
      task: task(
        "task-b09",
        "ユーザーエクスポートの不安定なテストを直す",
        "UserExportJob のテストが 5 回に 1 回くらい落ちる。原因はまだ分かっていない",
        [{ id: "f-b09-1", source: "github", kind: "issue", title: "UserExportJob spec fails intermittently #1203" }],
        [step("落ちる条件を再現する"), step("直す PR を出す", { completes: true })],
      ),
      fact: fact("f-b09-2", "github", "PR", "Fix race condition in UserExportJob spec #1219", "https://github.example/acme/backend/pull/1219", ["状態: open", "自分: レビューを頼まれた"], [
        {
          author: "sam-okada",
          at: "2026-11-28T03:40:00Z",
          text: "Fixes #1203. The job was enqueued before the fixture commit finished, so the spec occasionally read an empty table. Added an explicit wait on the transaction.",
        },
      ]),
    },
    "Task で直そうとしている不安定なテスト（#1203）を同僚が直す PR で、同じ件を終えるための事実。",
  ),
  easy(
    10,
    "紐づけない",
    ["gmail", "メール", "証券会社のお知らせ"],
    ["年間取引報告書"],
    {
      task: task(
        "task-b10",
        "歯医者の予約を取り直す",
        "来週の予約を仕事でキャンセルした。web で空きを見て取り直す",
        [{ id: "f-b10-1", source: "gmail", kind: "メール", title: "ご予約キャンセルのお知らせ（さくら歯科）" }],
        [step("web 予約で取り直す", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-b10-2", "gmail", "メール", "【重要】年間取引報告書の電子交付のお知らせ", null, ["自分: To に入っている"], [
        { author: "info@hikari-shoken.example", at: "2026-11-28T09:00:00+09:00", text: "いつもご利用ありがとうございます。2026 年分の年間取引報告書の電子交付について、1 月中旬のご案内を予定しております。" },
      ]),
    },
    "証券会社からの書類のお知らせで、歯医者の予約とは関係がない。",
  ),
  easy(
    11,
    "紐づける",
    ["gmail", "メール", "締切の再送", "管理会社"],
    ["第 12 期通常総会"],
    {
      task: task(
        "task-b11",
        "マンションの管理組合の総会の出欠を返す",
        "案内は届いている。出席できないので委任状に記入して返送する",
        [{ id: "f-b11-1", source: "gmail", kind: "メール", title: "第 12 期通常総会 開催のご案内" }],
        [step("委任状を書いて返送する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-b11-2", "gmail", "メール", "【再送】第 12 期通常総会 出欠票ご提出のお願い（12/5 締切）", null, ["自分: To に入っている"], [
        { author: "kanri@sumai-kanri.example", at: "2026-11-28T10:30:00+09:00", text: "区分所有者各位　第 12 期通常総会の出欠票・委任状が未提出の方へ再送しております。12 月 5 日（金）までにご提出ください。" },
      ]),
    },
    "出欠を返そうとしている総会について、管理会社から同じ出欠票の提出を求める再送が届いた。",
  ),
  easy(
    12,
    "紐づけない",
    ["notion", "ページ", "家計簿", "私用"],
    ["家計簿 2026 年 11 月"],
    {
      task: task(
        "task-b12",
        "技術ブログの記事「Effect 入門」の下書きを書く",
        "構成は決めた。サンプルコードを動かしながら本文を書く",
        [{ id: "f-b12-1", source: "notion", kind: "ページ", title: "ブログネタ: Effect 入門の構成" }],
        [step("構成を決める", { done: true }), step("サンプルコードを書く"), step("本文を書く", { completes: true, effort: "hard" })],
      ),
      fact: fact("f-b12-2", "notion", "ページ", "家計簿 2026 年 11 月", "https://notion.example/me/kakeibo-2026-11", ["作成: 自分", "更新: 2026-11-28"], [
        { author: "自分", at: null, text: "食費 42,300 / 日用品 6,800 / 光熱費 11,200" },
      ]),
    },
    "毎月の家計簿のページで、ブログ記事の下書きとは関係がない。",
  ),
  easy(
    13,
    "紐づける",
    ["slack", "DM", "主催者からの連絡", "勉強会"],
    ["プロジェクターは HDMI のみ"],
    {
      task: task(
        "task-b13",
        "社内勉強会の発表資料を作る",
        "12/10 の勉強会で型安全なエラー処理の話をする。スライドの骨子だけある",
        [{ id: "f-b13-1", source: "slack", kind: "スレッド", title: "#study 12 月の勉強会 発表者募集" }],
        [step("骨子を作る", { done: true }), step("スライドを作る", { effort: "normal" }), step("当日発表する", { completes: true })],
        day("12/10", "2026-12-10"),
      ),
      fact: fact("f-b13-2", "slack", "DM", "西村 との DM", "https://acme.slack.example/archives/D03NSM/p1764320000", ["参加者: 自分・西村"], [
        { author: "西村 菜央", at: "2026-11-27T15:45:00+09:00", text: "12/10 の勉強会、発表は 20 分 + 質疑 5 分でお願いします！会議室のプロジェクターは HDMI のみなので変換アダプタあると安心です" },
      ]),
    },
    "発表する勉強会の主催者から、同じ発表の持ち時間と機材の連絡が来ている。",
  ),
  easy(
    14,
    "紐づけない",
    ["github", "issue", "別リポジトリのバグ", "英語"],
    ["misaligned on Safari"],
    {
      task: task(
        "task-b14",
        "CLI ツールの README のセットアップ手順を直す",
        "Node のバージョン指定が古いと issue で言われた。手順を 22 系に合わせる",
        [{ id: "f-b14-1", source: "github", kind: "issue", title: "README setup steps mention Node 18 #57" }],
        [step("手順を直す PR を出す", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-b14-2", "github", "issue", "Login button misaligned on Safari #340", "https://github.example/acme/storefront/issues/340", ["状態: open", "自分: assign された"], [
        { author: "qa-reina", at: "2026-11-28T01:10:00Z", text: "On Safari 19 the login button overlaps the footer on the checkout page. Screenshot attached." },
      ]),
    },
    "別リポジトリ（storefront）のログインボタンの表示崩れで、CLI の README を直す件とは別。",
  ),
  easy(
    15,
    "紐づける",
    ["calendar", "予定", "海外チーム", "英語"],
    ["Release planning sync (JP/US)"],
    {
      task: task(
        "task-b15",
        "US チームと v3.0 のリリース計画を確認する",
        "日本側の作業の締切を US 側と合わせたい。打ち合わせで日程を詰める",
        [{ id: "f-b15-1", source: "slack", kind: "スレッド", title: "#release v3.0 のスケジュール相談" }],
        [step("日本側の作業の見積もりを出す", { done: true }), step("US チームと打ち合わせる", { completes: true })],
      ),
      fact: fact("f-b15-2", "calendar", "予定", "Release planning sync (JP/US)", "https://calendar.example/event/ev-relsync", [
        "日時: 2026-12-02 09:00〜09:45",
        "参加者: 自分・dana@acme-labs.example・ほか 3 名",
        "自分: 招待された（未返答）",
      ], [{ author: "dana@acme-labs.example", at: null, text: "Let's lock the v3.0 milestones. Please bring your team's estimates." }]),
    },
    "US チームとの v3.0 リリース計画の打ち合わせそのものの予定で、Task の計画の一歩にあたる。",
  ),
  easy(
    16,
    "紐づけない",
    ["slack", "bot", "監視アラート", "英語"],
    ["api-gateway 5xx rate"],
    {
      task: task(
        "task-b16",
        "11 月分の交通費を経費精算に出す",
        "交通系 IC の履歴は出した。精算システムに入力するだけ",
        [{ id: "f-b16-1", source: "gmail", kind: "メール", title: "【経理】11 月分経費精算の締切について" }],
        [step("精算システムに入力して申請する", { completes: true, effort: "easy" })],
        day("12/3 まで", "2026-12-03"),
      ),
      fact: fact("f-b16-2", "slack", "メッセージ", "#alerts-prod", "https://acme.slack.example/archives/C04ALRT/p1764330000", ["チャンネル: #alerts-prod", "作者: bot"], [
        { author: "alertbot", at: "2026-11-28T02:14:00Z", text: "[FIRING] api-gateway 5xx rate > 2% for 5m (prod-tokyo)" },
      ]),
    },
    "本番の監視アラートで、交通費の経費精算とは関係がない。",
  ),
  easy(
    17,
    "紐づける",
    ["gmail", "メール", "審査完了の通知", "サービスの通知"],
    ["審査が完了しました"],
    {
      task: task(
        "task-b17",
        "Android アプリの 2.4.0 をストアに公開する",
        "審査に出した。通ったら段階公開を 20% で始める",
        [{ id: "f-b17-1", source: "github", kind: "PR", title: "Release 2.4.0 #640" }],
        [step("審査に提出する", { done: true }), step("審査が通ったら 20% で段階公開する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-b17-2", "gmail", "メール", "アプリ（v2.4.0）の審査が完了しました", null, ["自分: To に入っている"], [
        { author: "no-reply@appstore-review.example", at: "2026-11-28T08:05:00+09:00", text: "ご提出いただいたアプリ「Tsumiki ノート」v2.4.0 の審査が完了しました。公開の準備ができています。" },
      ]),
    },
    "ストアに出そうとしている 2.4.0 の審査が通った知らせで、Task の次の一手に直結する。",
  ),
  easy(
    18,
    "紐づけない",
    ["gmail", "メール", "ニュースレター", "英語"],
    ["Your weekly digest from DevWeekly"],
    {
      task: task(
        "task-b18",
        "取引先の田村さんに業務委託契約書の修正版を返す",
        "第 5 条の再委託の文言を直してほしいと言われた。法務の確認が済んだので修正版を送る",
        [{ id: "f-b18-1", source: "gmail", kind: "メール", title: "業務委託契約書（案）へのコメント" }],
        [step("法務に確認する", { done: true }), step("修正版を田村さんに送る", { completes: true })],
      ),
      fact: fact("f-b18-2", "gmail", "メール", "Your weekly digest from DevWeekly", null, ["自分: To に入っている", "種類: ニュースレター"], [
        { author: "digest@devweekly.example", at: "2026-11-28T00:00:00Z", text: "This week: 7 tips for faster CI, a deep dive into WebGPU, and the state of edge databases." },
      ]),
    },
    "技術ニュースレターの配信で、契約書の修正版を返す件とは関係がない。",
  ),
  easy(
    19,
    "紐づける",
    ["slack", "チャンネル", "会場の手配", "同僚"],
    ["3F の大会議室おさえました"],
    {
      task: task(
        "task-b19",
        "チームの年末振り返り会を企画する",
        "日程は 12/19 で決まり。会場と進め方がまだ",
        [{ id: "f-b19-1", source: "slack", kind: "スレッド", title: "#team-sakura 振り返り会いつにする？" }],
        [step("日程を決める", { done: true }), step("会場をおさえる"), step("進め方を決めて共有する", { completes: true })],
        day("12/19", "2026-12-19"),
      ),
      fact: fact("f-b19-2", "slack", "メッセージ", "#team-sakura", "https://acme.slack.example/archives/C05SKR/p1764340000", ["チャンネル: #team-sakura", "自分: メンションされた"], [
        { author: "大野 さくら", at: "2026-11-28T13:20:00+09:00", text: "@自分 12/19 の振り返り会、3F の大会議室おさえました！15〜17 時です" },
      ]),
    },
    "企画している振り返り会の会場が取れたという、計画の一歩が済んだ知らせ。",
  ),
  easy(
    20,
    "紐づけない",
    ["calendar", "予定", "スプリントレビュー"],
    ["Sprint Review #42"],
    {
      task: task(
        "task-b20",
        "保育園の入園申請書類を区役所に出す",
        "就労証明書を会社にもらった。申請書を書いて窓口に持っていく",
        [{ id: "f-b20-1", source: "gmail", kind: "メール", title: "就労証明書の発行について（人事）" }],
        [step("就労証明書をもらう", { done: true }), step("申請書を書く"), step("区役所の窓口に出す", { completes: true })],
        day("12/12 まで", "2026-12-12"),
      ),
      fact: fact("f-b20-2", "calendar", "予定", "Sprint Review #42", "https://calendar.example/event/ev-sprint42", ["日時: 2026-12-04 15:00〜16:00", "参加者: 自分・開発チーム 8 名"], []),
    },
    "開発チームのスプリントレビューの予定で、保育園の申請書類とは別件。",
  ),
  easy(
    21,
    "紐づける",
    ["gmail", "メール", "自治体の窓口", "配送日の確認"],
    ["返礼品の配送日"],
    {
      task: task(
        "task-b21",
        "ふるさと納税の返礼品の配送日を指定する",
        "カニを頼んだ。年末に家にいる日を指定したい",
        [{ id: "f-b21-1", source: "gmail", kind: "メール", title: "寄附受付完了のお知らせ（みなと町）" }],
        [step("配送日を指定する", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-b21-2", "gmail", "メール", "返礼品の配送日のご希望について（みなと町）", null, ["自分: To に入っている"], [
        { author: "furusato@minato-town.example", at: "2026-11-27T14:00:00+09:00", text: "このたびはご寄附ありがとうございます。返礼品の配送日のご希望がございましたら、12/10 までに下記フォームよりお知らせください。" },
      ]),
    },
    "寄附したみなと町から、Task でやろうとしている返礼品の配送日指定の案内が届いた。",
  ),
  easy(
    22,
    "紐づけない",
    ["github", "discussion", "ドキュメントのテーマ", "英語"],
    ["switch the docs site to a new theme"],
    {
      task: task(
        "task-b22",
        "Terraform で staging の VPC を作る",
        "サブネット設計は済んだ。モジュールを書いて plan を回す",
        [{ id: "f-b22-1", source: "notion", kind: "ページ", title: "staging ネットワーク設計" }],
        [step("サブネットを設計する", { done: true }), step("Terraform を書く", { effort: "normal" }), step("apply する", { completes: true })],
      ),
      fact: fact("f-b22-2", "github", "discussion", "Proposal: switch the docs site to a new theme", "https://github.example/acme/docs/discussions/88", ["状態: open"], [
        { author: "lena-k", at: "2026-11-27T12:00:00Z", text: "The current theme has poor mobile support. I'd like to switch the docs site to a new theme before the next release. Thoughts?" },
      ]),
    },
    "ドキュメントサイトのテーマ変更の提案で、staging の VPC を作る件とは関係がない。",
  ),
  easy(
    23,
    "紐づける",
    ["slack", "Slack Connect", "ベンダーからの催促", "英語"],
    ["SAML metadata URL"],
    {
      task: task(
        "task-b23",
        "ベンダーに SSO 連携の設定値を送る",
        "先方の Kumo HR に SAML の設定値を渡す必要がある。IdP の管理画面から取ってくる",
        [{ id: "f-b23-1", source: "gmail", kind: "メール", title: "SSO setup for Kumo HR" }],
        [step("IdP から設定値を取る"), step("先方に送る", { completes: true, effort: "easy" })],
      ),
      fact: fact("f-b23-2", "slack", "DM", "Kumo HR (Slack Connect)", "https://acme.slack.example/archives/D06KUMO/p1764350000", ["参加者: 自分・mike@kumo-hr.example", "種類: 外部の組織"], [
        { author: "mike@kumo-hr.example", at: "2026-11-28T01:30:00Z", text: "Hi! Just checking in — did you get a chance to grab the SAML metadata URL for us? We'd like to test SSO this week." },
      ]),
    },
    "SSO の設定値を送る相手のベンダーから、同じ設定値の催促が来ている。",
  ),
  easy(
    24,
    "紐づけない",
    ["notion", "ページ", "障害報告"],
    ["決済 API 遅延"],
    {
      task: task(
        "task-b24",
        "年賀状の送り先リストを整える",
        "去年のリストに、今年もらった喪中はがきを反映する",
        [{ id: "f-b24-1", source: "notion", kind: "ページ", title: "年賀状リスト 2026" }],
        [step("喪中の人を外す"), step("住所が変わった人を直す", { completes: true })],
      ),
      fact: fact("f-b24-2", "notion", "ページ", "障害報告: 11/27 決済 API 遅延", "https://notion.example/acme/incident-1127", ["作成: 清水", "自分: メンションされた"], [
        { author: "清水 亮", at: "2026-11-28T10:00:00+09:00", text: "11/27 20:10〜20:45 に決済 API のレイテンシが悪化。原因は DB のコネクション枯渇。再発防止策を記載しました。" },
      ]),
    },
    "仕事の障害報告のページで、私用の年賀状リストとは関係がない。",
  ),
  easy(
    25,
    "紐づける",
    ["calendar", "予定", "健康診断の予約"],
    ["けやき台クリニック"],
    {
      task: task(
        "task-b25",
        "今年の健康診断を受ける",
        "会社指定の病院に web で予約した。当日は朝食抜き",
        [{ id: "f-b25-1", source: "gmail", kind: "メール", title: "【人事】2026 年度 定期健康診断の受診のお願い" }],
        [step("予約する", { done: true }), step("受診する", { completes: true })],
      ),
      fact: fact("f-b25-2", "calendar", "予定", "健康診断（けやき台クリニック）", "https://calendar.example/event/ev-kenshin", ["日時: 2026-12-08 09:00〜11:00", "参加者: 自分"], [
        { author: "自分", at: null, text: "前日 21 時以降は絶食。問診票を忘れない" },
      ]),
    },
    "受けようとしている健康診断そのものの予定が入った。",
  ),
  easy(
    26,
    "紐づけない",
    ["gmail", "メール", "美容院の予約確認"],
    ["カット＋カラー"],
    {
      task: task(
        "task-b26",
        "クレジットカードの見覚えのない請求をカード会社に問い合わせる",
        "11 月の明細に 12,800 円の知らない請求がある。カード会社のサポートに電話する",
        [{ id: "f-b26-1", source: "gmail", kind: "メール", title: "【ご利用明細】11 月分のご請求額確定のお知らせ" }],
        [step("サポートに電話する", { effort: "easy" }), step("必要なら再発行する", { completes: true })],
      ),
      fact: fact("f-b26-2", "gmail", "メール", "ご予約確認（12/1 11:00〜）", null, ["自分: To に入っている"], [
        { author: "yoyaku@hair-lumiere.example", at: "2026-11-28T19:00:00+09:00", text: "ご予約ありがとうございます。12 月 1 日（月）11:00〜 カット＋カラー 担当: 森" },
      ]),
    },
    "美容院の予約確認で、カードの不明な請求の問い合わせとは関係がない。",
  ),
  easy(
    27,
    "紐づける",
    ["github", "PR", "設計に関わる PoC"],
    ["fluent-bit の設定を追加"],
    {
      task: task(
        "task-b27",
        "ログ基盤の移行の設計ドキュメントを書く",
        "今の収集エージェントから fluent-bit に移す案で設計を書いている。PoC の結果を待って性能の節を埋める",
        [{ id: "f-b27-1", source: "notion", kind: "ページ", title: "ログ基盤移行 設計（ドラフト）" }],
        [step("現状と課題を書く", { done: true }), step("PoC の結果で性能の節を書く"), step("レビューに出す", { completes: true })],
      ),
      fact: fact("f-b27-2", "github", "PR", "ログ基盤移行の PoC: fluent-bit の設定を追加 #233", "https://github.example/acme/infra/pull/233", ["状態: open", "自分: レビューを頼まれた"], [
        { author: "arai-ken", at: "2026-11-28T16:00:00+09:00", text: "ログ基盤移行の設計に向けた PoC です。1 万件/秒で CPU 12% でした。数字は設計ドキュメントの性能の節に使ってください。" },
      ]),
    },
    "設計を書いているログ基盤移行の PoC で、待っていた性能の数字が出ており、Task の計画の次の一手に使う。",
  ),
  easy(
    28,
    "紐づけない",
    ["slack", "チャンネル", "総務からの全体連絡"],
    ["年末調整の書類"],
    {
      task: task(
        "task-b28",
        "Rust の勉強として Markdown のリンクチェッカーを作る",
        "週末にちょっとずつ。HTTP の並列取得まで書いた",
        [{ id: "f-b28-1", source: "github", kind: "リポジトリ", title: "me/md-linkcheck" }],
        [step("HTTP を並列で取る", { done: true }), step("結果を表で出す"), step("crates に公開する", { completes: true })],
      ),
      fact: fact("f-b28-2", "slack", "メッセージ", "#general", "https://acme.slack.example/archives/C00GEN/p1764360000", ["チャンネル: #general"], [
        { author: "総務 佐々木", at: "2026-11-28T09:30:00+09:00", text: "【全社】年末調整の書類は 12/6（金）までに総務へ提出してください。" },
      ]),
    },
    "総務からの年末調整の連絡で、趣味の Rust のツール作りとは関係がない。",
  ),
  easy(
    29,
    "紐づける",
    ["notion", "ページ", "パートナーのレビュー", "英語"],
    ["Partner API docs – review notes"],
    {
      task: task(
        "task-b29",
        "パートナー向け API ドキュメントを英語で整える",
        "英訳の初版をパートナーに見てもらっている。指摘が来たら直す",
        [{ id: "f-b29-1", source: "notion", kind: "ページ", title: "Partner API docs (EN draft)" }],
        [step("英訳の初版を作る", { done: true }), step("パートナーの指摘を反映する", { completes: true, effort: "normal" })],
      ),
      fact: fact("f-b29-2", "notion", "ページ", "Partner API docs – review notes", "https://notion.example/acme/partner-api-review", ["作成: kevin@tidepool-systems.example", "自分: メンションされた"], [
        {
          author: "kevin@tidepool-systems.example",
          at: "2026-11-27T23:00:00Z",
          text: "Went through the EN draft. Main points: the auth section skips token refresh, and the pagination examples use the old cursor format.",
        },
      ]),
    },
    "見てもらっている英語版 API ドキュメントに、パートナーから指摘がまとまって届いた。",
  ),
  easy(
    30,
    "紐づけない",
    ["calendar", "予定", "顧客との定例", "英語"],
    ["Q4 Business Review – Hoshizora"],
    {
      task: task(
        "task-b30",
        "年末の大掃除で換気扇を掃除する",
        "重曹とつけ置き用の袋は買った。土曜の午前にやる",
        [{ id: "f-b30-1", source: "notion", kind: "ページ", title: "大掃除リスト" }],
        [step("道具を買う", { done: true }), step("換気扇をつけ置きして洗う", { completes: true, effort: "tedious" })],
      ),
      fact: fact("f-b30-2", "calendar", "予定", "Q4 Business Review – Hoshizora", "https://calendar.example/event/ev-qbr-hoshizora", [
        "日時: 2026-12-09 10:00〜11:00",
        "参加者: 自分・account team・ほか 4 名",
      ], [{ author: "jordan@hoshizora.example", at: null, text: "Agenda: usage trends, renewal timeline, roadmap preview." }]),
    },
    "顧客との四半期レビューの予定で、家の換気扇の掃除とは関係がない。",
  ),
];

// やりすぎの検出（trap）: 「済んだ・不要になったという知らせも含む」と広げたので、同じ相手・似た場面だが別の件が済んだ知らせを置く
const trap = (n: number, variation: ReadonlyArray<string>, distinctive: ReadonlyArray<string>, input: Input, rationale: string): BenchCase<Input> => ({
  id: "bel-t-" + String(n).padStart(2, "0"),
  difficulty: "hard",
  kind: "trap",
  split: "dev",
  origin: "合成",
  variation,
  distinctive,
  input,
  expected: "紐づけない",
  acceptable: ["紐づけない"],
  rationale,
});

export const factBelongsToTaskTraps: ReadonlyArray<BenchCase<Input>> = [
  trap(1, ["slack", "DM", "同じ相手の別件が不要になった"], ["#98 の件"], {
    task: task("task-bt01", "山田さんの PR #120（検索のページ送り）をレビューする", "まだ読んでいない。今日中に一度目を通す", [{ id: "f-bt01-1", source: "github", kind: "PR", title: "検索結果のページ送りを直す #120" }], [step("PR #120 を読んでコメントする", { completes: true, effort: "normal" })]),
    fact: fact("f-bt01-2", "slack", "DM", "山田 との DM", null, ["参加者: 自分・山田"], [
      { author: "山田 恵太", at: "2026-11-28T15:10:00+09:00", text: "前にお願いしてた #98 の件、方針が変わって不要になったのでクローズしました！お騒がせしました🙇" },
    ]),
  }, "同じ山田さんからだが、不要になったのは別の PR #98 で、レビュー中の #120 の件ではない"),
  trap(2, ["gmail", "メール", "似た場面の別の予約が取りやめ"], ["カットのご予約"], {
    task: task("task-bt02", "さくら歯科の定期検診の予約を取り直す", "12/3 の予約に行けなくなった。別の日に取り直す", [{ id: "f-bt02-1", source: "gmail", kind: "メール", title: "さくら歯科 ご予約確認（12/3）" }], [step("電話して日を変える", { completes: true, effort: "easy" })]),
    fact: fact("f-bt02-2", "gmail", "メール", "【ヘアサロン Lumo】ご予約キャンセルのお知らせ", null, ["自分: To に入っている"], [
      { author: "Lumo 予約システム <noreply@lumo-salon.example>", at: "2026-11-28T09:00:00+09:00", text: "12/3（木）11:00 のカットのご予約はキャンセルされました。またのご来店をお待ちしております。" },
    ]),
  }, "同じ日の予約の取りやめの知らせだが、美容院の予約で、歯科の予約を取り直す件ではない"),
];
