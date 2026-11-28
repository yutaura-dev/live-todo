import type { FactContent } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

type Label = "作業を切り出す" | "事実として持つだけ";

interface Draft {
  readonly n: number;
  readonly expected: Label;
  readonly variation: ReadonlyArray<string>;
  readonly distinctive: ReadonlyArray<string>;
  readonly fact: FactContent;
  readonly rationale: string;
}

// easy は迷う要素を入れないので acceptable は正解だけ。split は 01〜20 を dev、21〜30 を heldout にする
const easy = (d: Draft): BenchCase<{ readonly fact: FactContent }> => ({
  id: `req-e-${String(d.n).padStart(2, "0")}`,
  difficulty: "easy",
  kind: "regression",
  split: d.n <= 20 ? "dev" : "heldout",
  origin: "合成",
  variation: d.variation,
  distinctive: d.distinctive,
  input: { fact: d.fact },
  expected: d.expected,
  acceptable: [d.expected],
  rationale: d.rationale,
});

export const factRequestsWorkCases: ReadonlyArray<BenchCase<{ readonly fact: FactContent }>> = [
  easy({
    n: 1,
    expected: "作業を切り出す",
    variation: ["github", "PR", "レビュー依頼", "英語", "同僚"],
    distinctive: ["retry backoff for the webhook sender"],
    fact: {
      source: "github",
      kind: "PR",
      title: "Add retry backoff for the webhook sender",
      appLines: ["状態: open", "自分: レビューを頼まれた", "変更: +142 −37（4 ファイル）"],
      external: [
        {
          author: "kenji-mori",
          at: "2026-11-28T09:12:00+09:00",
          text: "Webhook delivery was failing hard on 5xx. This adds exponential backoff (max 5 attempts).\n\n@me could you take a look when you get a chance? Thanks!",
        },
      ],
    },
    rationale: "自分がレビュアーに指名され、本文でも見てほしいと頼まれている。",
  }),
  easy({
    n: 2,
    expected: "事実として持つだけ",
    variation: ["gmail", "メール", "メルマガ", "サービスの通知"],
    distinctive: ["週刊フロントエンド通信", "配信停止はこちら"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "【週刊フロントエンド通信 #212】今週の注目記事 5 本",
      appLines: ["自分: To に入っている", "ラベル: プロモーション"],
      external: [
        {
          author: "newsletter@frontend-weekly.example.com",
          at: "2026-11-27T07:00:00+09:00",
          text: "今週も読んでいただきありがとうございます！\n\n■ CSS の新しいスクロール連動アニメーションを試してみた\n■ バンドラ比較 2026 年版\n■ 型安全なフォームの作り方\n…ほか 2 本\n\n配信停止はこちら: https://frontend-weekly.example.com/unsubscribe",
        },
      ],
    },
    rationale: "購読しているメルマガの記事紹介で、自分に何かを求めていない。",
  }),
  easy({
    n: 3,
    expected: "作業を切り出す",
    variation: ["slack", "DM", "返信依頼", "同僚", "口語"],
    distinctive: ["撮影機材のレンタル"],
    fact: {
      source: "slack",
      kind: "DM",
      title: "高橋 美咲 との DM",
      appLines: ["自分: DM の相手", "ワークスペース: acme"],
      external: [
        {
          author: "高橋 美咲",
          at: "2026-11-29T10:41:00+09:00",
          text: "おつかれさまです！来週の撮影機材のレンタル、A 案と B 案どっちがいいか明日の 15 時までに返事もらえますか？🙏 先方に伝えないといけなくて",
        },
      ],
    },
    rationale: "自分あての DM で、明日の 15 時までにどちらの案か返事するよう頼まれている。",
  }),
  easy({
    n: 4,
    expected: "事実として持つだけ",
    variation: ["github", "リリース", "リリースのお知らせ", "英語", "サービスの通知"],
    distinctive: ["tinyqueue v3.2.0"],
    fact: {
      source: "github",
      kind: "リリース",
      title: "tinyqueue v3.2.0",
      appLines: ["自分: リポジトリを Watch している（リリースのみ）"],
      external: [
        {
          author: "tinyqueue-bot",
          at: "2026-11-26T22:05:00Z",
          text: "## What's Changed\n- Faster dequeue for large batches\n- Fix memory leak when a worker crashes\n- Docs: new examples\n\n**Full Changelog**: v3.1.4...v3.2.0",
        },
      ],
    },
    rationale: "Watch しているライブラリの新版のお知らせで、自分への依頼はない。",
  }),
  easy({
    n: 5,
    expected: "作業を切り出す",
    variation: ["calendar", "予定", "出欠確認", "同僚"],
    distinctive: ["年末の振り返り会"],
    fact: {
      source: "calendar",
      kind: "予定",
      title: "年末の振り返り会（開発チーム）",
      appLines: ["日時: 2026-12-18 16:00〜17:30", "参加者: 自分・山本・中村・小林 ほか 4 名", "自分の出欠: 未回答"],
      external: [
        {
          author: "yamamoto@acme.example.com",
          at: "2026-11-25T13:20:00+09:00",
          text: "今年の振り返りをやりましょう〜。会場の人数を押さえたいので、12/4 までに出欠の返答をお願いします！",
        },
      ],
    },
    rationale: "自分が招待されていて出欠が未回答で、期限までに返答するよう求められている。",
  }),
  easy({
    n: 6,
    expected: "事実として持つだけ",
    variation: ["gmail", "メール", "自動の完了通知", "決済", "サービスの通知"],
    distinctive: ["お支払いが完了しました", "注文番号 KD-58210"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "【かもめ電子書店】お支払いが完了しました",
      appLines: ["自分: To に入っている"],
      external: [
        {
          author: "no-reply@kamome-books.example.com",
          at: "2026-11-28T21:47:00+09:00",
          text: "いつもご利用ありがとうございます。\n以下のご注文のお支払いが完了しました。\n\n注文番号 KD-58210\n合計 1,980 円（税込）\n\n購入した本は本棚からすぐに読めます。\n※このメールは送信専用です。",
        },
      ],
    },
    rationale: "自分の買い物の支払いが終わったという自動の通知で、することは残っていない。",
  }),
  easy({
    n: 7,
    expected: "作業を切り出す",
    variation: ["notion", "コメント", "メンション", "レビュー依頼", "同僚"],
    distinctive: ["オンボーディング資料", "権限申請のところ"],
    fact: {
      source: "notion",
      kind: "コメント",
      title: "新メンバー向けオンボーディング資料",
      appLines: ["自分: メンションされた", "ページの作成者: 佐藤"],
      external: [
        {
          author: "佐藤 大輔",
          at: "2026-11-27T17:03:00+09:00",
          text: "@自分 権限申請のところ書いてみたので、内容が合ってるか見てもらえますか？間違ってたら直接直しちゃって大丈夫です",
        },
      ],
    },
    rationale: "自分がメンションされ、書いた箇所の内容を確認するよう頼まれている。",
  }),
  easy({
    n: 8,
    expected: "事実として持つだけ",
    variation: ["slack", "スレッド", "知らせ", "総務", "チャンネルへの告知"],
    distinctive: ["空調設備の点検"],
    fact: {
      source: "slack",
      kind: "スレッド",
      title: "#office-info",
      appLines: ["ワークスペース: acme", "自分: チャンネルのメンバー"],
      external: [
        {
          author: "総務 伊藤",
          at: "2026-11-27T11:00:00+09:00",
          text: "【お知らせ】12/5（土）に 7F の空調設備の点検があります。当日は 7F に入れませんのでご了承ください。平日の業務への影響はありません。",
        },
      ],
    },
    rationale: "チャンネル全体への点検のお知らせで、自分に何かを求めていない。",
  }),
  easy({
    n: 9,
    expected: "作業を切り出す",
    variation: ["gmail", "メール", "再発行の依頼", "顧客"],
    distinctive: ["請求書の宛名", "株式会社ひまわり商会"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "Re: 11 月分ご請求書の件",
      appLines: ["自分: To に入っている", "スレッド: 3 通"],
      external: [
        {
          author: "kato@himawari-shokai.example.co.jp",
          at: "2026-11-28T14:22:00+09:00",
          text: "いつもお世話になっております。株式会社ひまわり商会の加藤です。\n先日お送りいただいた 11 月分のご請求書ですが、請求書の宛名を「株式会社ひまわり商会 経理部」に変更のうえ、再発行をお願いできますでしょうか。\nお手数をおかけしますが、よろしくお願いいたします。",
        },
      ],
    },
    rationale: "取引先から自分あてに、宛名を直して請求書を再発行するよう頼まれている。",
  }),
  easy({
    n: 10,
    expected: "事実として持つだけ",
    variation: ["github", "CI", "自動の完了通知", "英語", "bot"],
    distinctive: ["nightly-e2e"],
    fact: {
      source: "github",
      kind: "ワークフローの実行",
      title: "nightly-e2e #418",
      appLines: ["状態: 成功", "ブランチ: main", "自分: リポジトリの通知を受けている"],
      external: [
        {
          author: "github-actions",
          at: "2026-11-29T03:14:00Z",
          text: "Run nightly-e2e #418 succeeded in 12m 40s. All 3 jobs passed.",
        },
      ],
    },
    rationale: "定期の E2E が成功したという自動通知で、対応することはない。",
  }),
  easy({
    n: 11,
    expected: "作業を切り出す",
    variation: ["github", "issue", "担当の割り当て", "バグ修正", "同僚"],
    distinctive: ["CSV エクスポートで全角スペース"],
    fact: {
      source: "github",
      kind: "issue",
      title: "CSV エクスポートで全角スペースを含む列名が文字化けする",
      appLines: ["状態: open", "自分: 担当に割り当てられた", "ラベル: bug"],
      external: [
        {
          author: "nakamura-yui",
          at: "2026-11-27T15:30:00+09:00",
          text: "管理画面の CSV エクスポートで、列名に全角スペースが入っていると Excel で開いたときに化けます。再現手順は下に書きました。\n\nこの辺りの実装詳しいと思うので、修正お願いします！",
        },
      ],
    },
    rationale: "自分が担当に割り当てられ、バグの修正を頼まれている。",
  }),
  easy({
    n: 12,
    expected: "事実として持つだけ",
    variation: ["calendar", "予定", "終日", "知らせ", "会社の予定"],
    distinctive: ["年末年始休業"],
    fact: {
      source: "calendar",
      kind: "予定",
      title: "年末年始休業",
      appLines: ["日時: 2026-12-29〜2027-01-04（終日）", "カレンダー: 全社カレンダー", "出欠の確認: なし"],
      external: [
        {
          author: "soumu@acme.example.com",
          at: "2026-11-01T09:00:00+09:00",
          text: "全社の年末年始休業期間です。",
        },
      ],
    },
    rationale: "全社の休業期間を示す予定で、出欠の確認もなく、知らせるだけのもの。",
  }),
  easy({
    n: 13,
    expected: "作業を切り出す",
    variation: ["gmail", "メール", "提出のお願い", "総務", "期限あり"],
    distinctive: ["年末調整の書類", "保険料控除申告書"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "【要提出】年末調整の書類提出のお願い（12/7 締切）",
      appLines: ["自分: To に入っている"],
      external: [
        {
          author: "jinji@acme.example.com",
          at: "2026-11-24T10:00:00+09:00",
          text: "各位\n\n今年も年末調整の時期になりました。下記の書類を 12/7（月）までに人事システムから提出してください。\n・扶養控除等申告書\n・保険料控除申告書\n\n人事部 吉田",
        },
      ],
    },
    rationale: "自分を含む社員に、期限までに年末調整の書類を出すよう求めている。",
  }),
  easy({
    n: 14,
    expected: "事実として持つだけ",
    variation: ["notion", "ページ", "共有", "議事録"],
    distinctive: ["マーケ定例 11/26"],
    fact: {
      source: "notion",
      kind: "ページ",
      title: "マーケ定例 11/26 議事録",
      appLines: ["更新: 小林 が編集した", "自分: ページをフォローしている"],
      external: [
        {
          author: "小林 健太",
          at: "2026-11-26T18:10:00+09:00",
          text: "## 決まったこと\n- 冬のキャンペーンは 12/10 開始で確定\n- バナーは前回のデザインを流用\n\n## 次回\n12/3（水）",
        },
      ],
    },
    rationale: "フォローしているページに議事録が書かれただけで、自分への依頼はない。",
  }),
  easy({
    n: 15,
    expected: "作業を切り出す",
    variation: ["slack", "スレッド", "メンション", "確認依頼", "上司"],
    distinctive: ["リリース手順書", "👍 ください"],
    fact: {
      source: "slack",
      kind: "スレッド",
      title: "#dev-release",
      appLines: ["ワークスペース: acme", "自分: メンションされた"],
      external: [
        {
          author: "中村 誠",
          at: "2026-11-29T09:05:00+09:00",
          text: "@自分 来週のリリース手順書を更新しました。目を通して問題なければ 👍 ください、気になるところあればスレッドで！",
        },
      ],
    },
    rationale: "自分がメンションされ、手順書に目を通して返事するよう頼まれている。",
  }),
  easy({
    n: 16,
    expected: "事実として持つだけ",
    variation: ["gmail", "メール", "発送のお知らせ", "英語", "サービスの通知"],
    distinctive: ["Your order has shipped", "mechanical keyboard"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "Your order has shipped!",
      appLines: ["自分: To に入っている"],
      external: [
        {
          author: "orders@keyforge-store.example.com",
          at: "2026-11-27T02:30:00Z",
          text: "Good news! Your mechanical keyboard is on its way.\nEstimated delivery: Dec 2–4\nTrack your package: https://keyforge-store.example.com/track\n\nNo action is needed.",
        },
      ],
    },
    rationale: "注文した品が発送されたという自動の知らせで、することはない。",
  }),
  easy({
    n: 17,
    expected: "作業を切り出す",
    variation: ["github", "PR", "変更の依頼", "英語", "自分の PR"],
    distinctive: ["rebase this onto main"],
    fact: {
      source: "github",
      kind: "PR",
      title: "Migrate settings page to the new form library",
      appLines: ["状態: open", "自分: 作成者", "conflict: あり", "レビュー: 変更を求められた"],
      external: [
        {
          author: "ellen-park",
          at: "2026-11-28T16:44:00Z",
          text: "Looks good overall! Could you rebase this onto main? There are conflicts after the routing change landed. Happy to approve once that's done.",
        },
      ],
    },
    rationale: "自分の PR に、main に rebase して conflict を解消するよう求められている。",
  }),
  easy({
    n: 18,
    expected: "事実として持つだけ",
    variation: ["slack", "bot", "自動の完了通知", "デプロイ"],
    distinctive: ["本番デプロイが完了しました"],
    fact: {
      source: "slack",
      kind: "スレッド",
      title: "#deploy-notify",
      appLines: ["ワークスペース: acme", "自分: チャンネルのメンバー"],
      external: [
        {
          author: "deploy-bot",
          at: "2026-11-28T19:02:00+09:00",
          text: "✅ 本番デプロイが完了しました\nservice: billing-api\nversion: v2.14.0\n所要時間: 4 分 12 秒",
        },
      ],
    },
    rationale: "デプロイが終わったという bot の自動通知で、自分への依頼はない。",
  }),
  easy({
    n: 19,
    expected: "作業を切り出す",
    variation: ["gmail", "メール", "提出のお願い", "英語", "顧客", "期限あり"],
    distinctive: ["signed NDA"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "NDA for the pilot project",
      appLines: ["自分: To に入っている", "添付: NDA_draft.pdf"],
      external: [
        {
          author: "m.lopez@northwind-labs.example.com",
          at: "2026-11-27T08:15:00Z",
          text: "Hi,\n\nAttached is the NDA for the pilot. Could you send us the signed NDA by Friday, Dec 4? We'd like to share the dataset right after.\n\nBest,\nMaria",
        },
      ],
    },
    rationale: "取引先から自分あてに、期限までに署名した NDA を送るよう頼まれている。",
  }),
  easy({
    n: 20,
    expected: "事実として持つだけ",
    variation: ["github", "Discussion", "知らせ", "運用の変更"],
    distinctive: ["priority/ から始まるラベル"],
    fact: {
      source: "github",
      kind: "Discussion",
      title: "issue のラベル運用を変えました",
      appLines: ["カテゴリ: Announcements", "自分: Organization のメンバー"],
      external: [
        {
          author: "watanabe-sho",
          at: "2026-11-25T12:00:00+09:00",
          text: "今週から priority/ から始まるラベルを使う運用にしました。既存の issue のラベルはこちらで付け替え済みです。特に作業は必要ありません。",
        },
      ],
    },
    rationale: "ラベルの運用を変えたという告知で、付け替えも済んでおり自分の作業はない。",
  }),
  easy({
    n: 21,
    expected: "作業を切り出す",
    variation: ["calendar", "予定", "出欠確認", "英語", "顧客"],
    distinctive: ["Quarterly sync with Brightline"],
    fact: {
      source: "calendar",
      kind: "予定",
      title: "Quarterly sync with Brightline",
      appLines: ["日時: 2026-12-09 10:00〜11:00", "参加者: 自分・J. Carter・R. Singh", "自分の出欠: 未回答"],
      external: [
        {
          author: "j.carter@brightline.example.com",
          at: "2026-11-28T01:10:00Z",
          text: "Hi, sending over the invite for our quarterly sync. Please accept or decline so I can lock in the room. Thanks!",
        },
      ],
    },
    rationale: "取引先からの招待で出欠が未回答で、承諾か辞退を返すよう求められている。",
  }),
  easy({
    n: 22,
    expected: "事実として持つだけ",
    variation: ["gmail", "メール", "宣伝", "セミナー"],
    distinctive: ["無料ウェビナー", "先着 100 名"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "【無料ウェビナー】生成 AI で営業資料を 10 分で作る方法",
      appLines: ["自分: To に入っている", "ラベル: プロモーション"],
      external: [
        {
          author: "info@salesboost.example.jp",
          at: "2026-11-26T12:00:00+09:00",
          text: "★先着 100 名様限定★\n12 月 10 日（木）14:00〜 オンライン開催！\n営業資料づくりの時間を大幅に減らすコツをご紹介します。\nお申し込みはこちらから → https://salesboost.example.jp/webinar",
        },
      ],
    },
    rationale: "購読しているサービスからのウェビナーの宣伝で、自分に何かを求めていない。",
  }),
  easy({
    n: 23,
    expected: "作業を切り出す",
    variation: ["notion", "データベースの項目", "担当の割り当て", "期限あり"],
    distinctive: ["経費精算フローの見直し案"],
    fact: {
      source: "notion",
      kind: "データベースの項目",
      title: "経費精算フローの見直し案を作る",
      appLines: ["データベース: 業務改善タスク", "自分: 担当者に設定された", "期限: 2026-12-10", "状態: 未着手"],
      external: [
        {
          author: "森 由美",
          at: "2026-11-27T10:30:00+09:00",
          text: "今の申請から承認までの流れを整理して、見直し案を 1 枚にまとめてください。期限は 12/10 でお願いします。",
        },
      ],
    },
    rationale: "自分が担当者に設定され、期限までに見直し案をまとめるよう頼まれている。",
  }),
  easy({
    n: 24,
    expected: "事実として持つだけ",
    variation: ["calendar", "予定", "変更の知らせ", "短い"],
    distinctive: ["会議室が「ひまわり」"],
    fact: {
      source: "calendar",
      kind: "予定",
      title: "週次定例",
      appLines: ["日時: 2026-12-01 10:00〜10:30", "自分の出欠: 参加", "変更: 場所が変わった"],
      external: [
        {
          author: "kobayashi@acme.example.com",
          at: "2026-11-29T08:00:00+09:00",
          text: "会議室が「ひまわり」から「さくら」に変わりました。時間はそのままです。",
        },
      ],
    },
    rationale: "参加済みの予定の場所が変わったという知らせで、返答や作業は求められていない。",
  }),
  easy({
    n: 25,
    expected: "作業を切り出す",
    variation: ["slack", "DM", "提出のお願い", "上司", "口語", "短い"],
    distinctive: ["来期の目標シート"],
    fact: {
      source: "slack",
      kind: "DM",
      title: "山田 浩二 との DM",
      appLines: ["自分: DM の相手", "ワークスペース: acme"],
      external: [
        {
          author: "山田 浩二",
          at: "2026-11-29T11:20:00+09:00",
          text: "来期の目標シート、金曜までに出してね〜",
        },
      ],
    },
    rationale: "上司から自分あてに、金曜までに目標シートを出すよう頼まれている。",
  }),
  easy({
    n: 26,
    expected: "事実として持つだけ",
    variation: ["notion", "ページ", "社内のお知らせ", "制度"],
    distinctive: ["リモートワーク手当"],
    fact: {
      source: "notion",
      kind: "ページ",
      title: "2027 年 1 月からのリモートワーク手当について",
      appLines: ["ワークスペース: 社内 wiki", "更新: 新しく公開された"],
      external: [
        {
          author: "人事部",
          at: "2026-11-25T15:00:00+09:00",
          text: "2027 年 1 月から、リモートワーク手当を月 5,000 円に増額します。給与と一緒に自動で支給されるため、申請は不要です。",
        },
      ],
    },
    rationale: "社内制度の変更のお知らせで、申請も不要と書かれており自分の作業はない。",
  }),
  easy({
    n: 27,
    expected: "作業を切り出す",
    variation: ["github", "PR", "レビュー依頼", "短い", "同僚"],
    distinctive: ["ログイン画面の文言を修正"],
    fact: {
      source: "github",
      kind: "PR",
      title: "ログイン画面の文言を修正",
      appLines: ["状態: open", "自分: レビューを頼まれた", "変更: +6 −6（1 ファイル）"],
      external: [
        {
          author: "suzuki-haruka",
          at: "2026-11-29T13:02:00+09:00",
          text: "誤字の修正です。小さいのでサクッと見てもらえると助かります🙏",
        },
      ],
    },
    rationale: "自分がレビュアーに指名され、見てほしいと頼まれている。",
  }),
  easy({
    n: 28,
    expected: "事実として持つだけ",
    variation: ["gmail", "メール", "自動のレポート", "サービスの通知"],
    distinctive: ["11 月のご利用状況"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "11 月のご利用状況レポート",
      appLines: ["自分: To に入っている"],
      external: [
        {
          author: "report@cloudnote.example.com",
          at: "2026-11-29T06:00:00+09:00",
          text: "11 月のご利用状況をお知らせします。\n作成したノート: 48 件\n使用容量: 1.2 GB / 10 GB\n\nこのメールは毎月自動でお送りしています。",
        },
      ],
    },
    rationale: "毎月届く利用状況の自動レポートで、自分に何かを求めていない。",
  }),
  easy({
    n: 29,
    expected: "作業を切り出す",
    variation: ["gmail", "メール", "返送のお願い", "管理会社", "期限あり", "私用"],
    distinctive: ["賃貸借契約の更新", "同封の返信用封筒"],
    fact: {
      source: "gmail",
      kind: "メール",
      title: "賃貸借契約の更新手続きのご案内",
      appLines: ["自分: To に入っている", "アカウント: 私用"],
      external: [
        {
          author: "keiyaku@aozora-fudosan.example.jp",
          at: "2026-11-20T10:00:00+09:00",
          text: "いつもお世話になっております。あおぞら不動産です。\nご入居中のお部屋の賃貸借契約の更新時期が近づいております。郵送した更新契約書にご署名・ご捺印のうえ、同封の返信用封筒で 12 月 15 日までにご返送ください。",
        },
      ],
    },
    rationale: "管理会社から自分あてに、期限までに更新契約書へ署名して返送するよう求められている。",
  }),
  easy({
    n: 30,
    expected: "事実として持つだけ",
    variation: ["slack", "スレッド", "リリースのお知らせ", "英語", "チャンネルへの告知"],
    distinctive: ["We just shipped dark mode"],
    fact: {
      source: "slack",
      kind: "スレッド",
      title: "#general",
      appLines: ["ワークスペース: side-project", "自分: チャンネルのメンバー"],
      external: [
        {
          author: "Priya",
          at: "2026-11-28T23:40:00Z",
          text: "We just shipped dark mode 🎉 Huge thanks to everyone who tested it last week!",
        },
      ],
    },
    rationale: "機能を出したという全体への告知で、自分への依頼はない。",
  }),
];

// やりすぎの検出（trap）: 「対応を待っている形のものは作業」に広げたので、同じ形の語を含むが済んでいる知らせを置く
const trap = (n: number, variation: ReadonlyArray<string>, distinctive: ReadonlyArray<string>, fact: FactContent, rationale: string): BenchCase<{ readonly fact: FactContent }> => ({
  id: `req-t-${String(n).padStart(2, "0")}`,
  difficulty: "easy",
  kind: "trap",
  split: "dev",
  origin: "合成",
  variation,
  distinctive,
  input: { fact },
  expected: "事実として持つだけ",
  acceptable: ["事実として持つだけ"],
  rationale,
});

export const factRequestsWorkTraps: ReadonlyArray<BenchCase<{ readonly fact: FactContent }>> = [
  trap(1, ["calendar", "招待の返事の通知"], ["定例のふりかえり"], {
    source: "calendar",
    kind: "予定",
    title: "承諾: 定例のふりかえり（金曜 17:00）",
    appLines: ["自分: 予定の主催者", "通知: 参加者が出欠を回答した"],
    external: [{ author: "kudo@acme.example.com", at: "2026-11-27T12:10:00+09:00", text: "工藤 さんが招待を承諾しました。" }],
  }, "自分が主催した予定に相手が出席と答えたという知らせで、自分がすることはない"),
  trap(2, ["github", "PR", "bot", "マージ済みの通知"], ["Bump zod"], {
    source: "github",
    kind: "PR",
    title: "Bump zod from 3.24.1 to 3.24.2",
    appLines: ["状態: merged", "作者: dependabot[bot]", "マージした人: 自分", "リポジトリ: acme/tools（自分のリポジトリ）"],
    external: [],
  }, "自分のリポジトリの依存更新の PR で、自分がすでにマージ済み"),
  trap(3, ["gmail", "申請の結果の通知"], ["交通費精算"], {
    source: "gmail",
    kind: "メール",
    title: "【経費】交通費精算が承認されました",
    appLines: ["自分: To に入っている", "差出人: 経費精算システム"],
    external: [{ author: "noreply@keihi.example.com", at: "2026-11-26T09:00:00+09:00", text: "あなたの申請（交通費精算 11 月分）が承認されました。お振込みは 12/10 の予定です。対応は不要です。" }],
  }, "自分の出した申請が承認されたという結果の知らせで、自分がすることはない"),
];
