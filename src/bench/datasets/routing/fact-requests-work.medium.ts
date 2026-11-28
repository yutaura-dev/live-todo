import type { FactContent } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

type Label = "作業を切り出す" | "事実として持つだけ";

interface Draft {
  readonly n: number;
  readonly expected: Label;
  readonly kind?: "regression" | "adversarial";
  readonly variation: ReadonlyArray<string>;
  readonly distinctive: ReadonlyArray<string>;
  readonly fact: FactContent;
  readonly rationale: string;
}

// medium は答えが 1 つに決まる例だけなので acceptable は正解だけ。split は 01〜20 を dev、21〜30 を heldout にする
const medium = (d: Draft): BenchCase<{ readonly fact: FactContent }> => ({
  id: `req-m-${String(d.n).padStart(2, "0")}`,
  difficulty: "medium",
  kind: d.kind ?? "regression",
  split: d.n <= 20 ? "dev" : "heldout",
  origin: "合成",
  variation: d.variation,
  distinctive: d.distinctive,
  input: { fact: d.fact },
  expected: d.expected,
  acceptable: [d.expected],
  rationale: d.rationale,
});

export const factRequestsWorkMediumCases: ReadonlyArray<BenchCase<{ readonly fact: FactContent }>> = [
  medium({
    "n": 1,
    "expected": "作業を切り出す",
    "variation": [
      "gmail",
      "メール",
      "依頼が本文の途中",
      "敬語",
      "取引先"
    ],
    "distinctive": [
      "見積書の再提出",
      "保守費用の内訳"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "Re: 次期システム更改のお打ち合わせ御礼",
      "appLines": [
        "自分: To に入っている",
        "スレッド: 4 通"
      ],
      "external": [
        {
          "author": "ishida@kirameki-sangyo.example.co.jp",
          "at": "2026-11-27T18:05:00+09:00",
          "text": "いつも大変お世話になっております。きらめき産業の石田でございます。\n\n本日はお忙しいところ、お打ち合わせのお時間をいただき誠にありがとうございました。\nいただいたご提案につきましては社内でも好評で、特に移行スケジュールの段階的な進め方について部長からも前向きな意見が出ております。\n\nつきましては、本日お話のあった保守費用の内訳を分けた形で、見積書の再提出をお願いできますでしょうか。社内稟議の都合上、12/4 頃までにいただけますと助かります。\n\nなお、次回のお打ち合わせは年明けを想定しておりますので、日程は改めてご連絡いたします。\n引き続きどうぞよろしくお願いいたします。"
        }
      ]
    },
    "rationale": "お礼のメールだが、途中で保守費用の内訳を分けた見積書を 12/4 頃までに出し直すよう自分に頼んでいる。"
  }),
  medium({
    "n": 2,
    "expected": "事実として持つだけ",
    "variation": [
      "gmail",
      "メール",
      "To に入っているが全員への知らせ",
      "情シス",
      "メンテナンス"
    ],
    "distinctive": [
      "経費精算システムの停止",
      "12/6（日）2:00〜6:00"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "【情報システム部】経費精算システムの停止について（12/6 深夜）",
      "appLines": [
        "自分: To に入っている",
        "宛先: 全社員（42 名）"
      ],
      "external": [
        {
          "author": "it-support@acme.example.com",
          "at": "2026-11-26T10:30:00+09:00",
          "text": "社員各位\n\nサーバ移設に伴い、下記の時間帯は経費精算システムがご利用いただけません。\n\n停止日時: 12/6（日）2:00〜6:00\n\n停止中に申請中だったデータは保持されますので、特別な操作は不要です。\nご不便をおかけしますが、ご理解のほどよろしくお願いいたします。"
        }
      ]
    },
    "rationale": "全社員あての停止の知らせで、特別な操作は不要と書かれており、自分に求めることはない。"
  }),
  medium({
    "n": 3,
    "expected": "作業を切り出す",
    "variation": [
      "gmail",
      "メール",
      "CC だが本文で名指し",
      "社内"
    ],
    "distinctive": [
      "展示会ブースの電源容量"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "展示会ブースの準備について",
      "appLines": [
        "自分: CC に入っている",
        "To: 営業 前田"
      ],
      "external": [
        {
          "author": "kondo@acme.example.com",
          "at": "2026-11-28T11:12:00+09:00",
          "text": "前田さん\n\n来月の展示会ブースの件、レイアウトは添付の案で進めます。ノベルティの発注は前田さんにお任せします。\n\nあと、CC の自分さん、デモ機を何台置くかで展示会ブースの電源容量が変わるので、必要な台数と消費電力を 12/2 までに教えてください。\n\n近藤"
        }
      ]
    },
    "rationale": "自分は CC だが、本文でデモ機の台数と消費電力を 12/2 までに教えるよう名指しで頼まれている。"
  }),
  medium({
    "n": 4,
    "expected": "事実として持つだけ",
    "variation": [
      "gmail",
      "メール",
      "CC で他の人への依頼",
      "社内"
    ],
    "distinctive": [
      "名刺の発注",
      "新しい肩書き"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "名刺の発注をお願いします",
      "appLines": [
        "自分: CC に入っている",
        "To: 総務 井上"
      ],
      "external": [
        {
          "author": "fujita@acme.example.com",
          "at": "2026-11-27T09:40:00+09:00",
          "text": "井上さん\n\n12/1 付けで異動になるので、新しい肩書きで名刺の発注をお願いできますか。部署名は「プロダクト企画部」です。\n念のため上長の自分さんを CC に入れています。\n\n藤田"
        }
      ]
    },
    "rationale": "名刺の発注は総務の井上さんへの依頼で、自分は上長として CC に入っているだけ。"
  }),
  medium({
    "n": 5,
    "expected": "作業を切り出す",
    "variation": [
      "slack",
      "スレッド",
      "スレッドの途中から",
      "口語",
      "メンション"
    ],
    "distinctive": [
      "ステージングの環境変数",
      "PAYMENT_SANDBOX_KEY"
    ],
    "fact": {
      "source": "slack",
      "kind": "スレッド",
      "title": "#team-backend",
      "appLines": [
        "ワークスペース: acme",
        "自分: メンションされた",
        "スレッド: 8 件の返信"
      ],
      "external": [
        {
          "author": "小松 遼",
          "at": "2026-11-29T13:02:00+09:00",
          "text": "↑の件、原因わかりました。ステージングの環境変数で PAYMENT_SANDBOX_KEY が古いままでした"
        },
        {
          "author": "小松 遼",
          "at": "2026-11-29T13:03:00+09:00",
          "text": "@自分 たしか前回のキー更新やってくれてましたよね？手順わかるならこれも差し替えお願いできます？ 自分だと権限なくて…"
        }
      ]
    },
    "rationale": "スレッドの途中で、自分が名指しでステージングのキーの差し替えを頼まれている。"
  }),
  medium({
    "n": 6,
    "expected": "事実として持つだけ",
    "variation": [
      "slack",
      "DM",
      "絵文字だけの返事",
      "自分の質問への返事"
    ],
    "distinctive": [
      "社内勉強会の枠"
    ],
    "fact": {
      "source": "slack",
      "kind": "DM",
      "title": "岡田 誠 との DM",
      "appLines": [
        "自分: DM の相手",
        "ワークスペース: acme",
        "直前の発言: 自分"
      ],
      "external": [
        {
          "author": "自分",
          "at": "2026-11-28T16:20:00+09:00",
          "text": "来週の社内勉強会の枠、僕が 15 分もらう形で大丈夫ですか？"
        },
        {
          "author": "岡田 誠",
          "at": "2026-11-28T16:45:00+09:00",
          "text": "👍"
        }
      ]
    },
    "rationale": "自分の質問に相手が了承の絵文字で答えただけで、新たに自分に求めていることはない。"
  }),
  medium({
    "n": 7,
    "expected": "作業を切り出す",
    "variation": [
      "gmail",
      "メール",
      "対応が要る自動メール",
      "期限切れの予告",
      "サービスの通知"
    ],
    "distinctive": [
      "ドメインの有効期限",
      "yuta-notes.example.net"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "【重要】ドメインの有効期限が近づいています（yuta-notes.example.net）",
      "appLines": [
        "自分: To に入っている",
        "自動更新: 無効"
      ],
      "external": [
        {
          "author": "info@sakura-domain.example.com",
          "at": "2026-11-25T08:00:00+09:00",
          "text": "お客様が管理されている以下のドメインの有効期限が近づいています。\n\nドメイン名: yuta-notes.example.net\n有効期限: 2026/12/10\n\n自動更新が設定されていないため、期限までに更新手続きを行わない場合、ドメインは失効します。コントロールパネルから更新手続きを行ってください。"
        }
      ]
    },
    "rationale": "自分のドメインが自動更新なしで 12/10 に失効するため、期限までに更新手続きをする必要がある。"
  }),
  medium({
    "n": 8,
    "expected": "事実として持つだけ",
    "variation": [
      "github",
      "PR",
      "自分の PR がマージされた",
      "英語",
      "bot"
    ],
    "distinctive": [
      "pagination cursor for the audit log"
    ],
    "fact": {
      "source": "github",
      "kind": "PR",
      "title": "Use pagination cursor for the audit log API",
      "appLines": [
        "状態: merged",
        "自分: 作成者",
        "レビュー: 承認 2 件"
      ],
      "external": [
        {
          "author": "lena-park",
          "at": "2026-11-28T08:10:00Z",
          "text": "LGTM, nice cleanup 🙌"
        },
        {
          "author": "merge-queue-bot",
          "at": "2026-11-28T08:31:00Z",
          "text": "This pull request was merged into main via the merge queue."
        }
      ]
    },
    "rationale": "自分の PR が承認されてマージされたという結果の知らせで、残る作業はない。"
  }),
  medium({
    "n": 9,
    "expected": "作業を切り出す",
    "variation": [
      "calendar",
      "予定",
      "説明文に事前の依頼",
      "社内"
    ],
    "distinctive": [
      "料金改定のたたき台",
      "事前にコメント"
    ],
    "fact": {
      "source": "calendar",
      "kind": "予定",
      "title": "料金改定 方針決め",
      "appLines": [
        "日時: 2026-12-03 14:00〜15:00",
        "参加者: 自分・村上・石井・青木",
        "自分の出欠: 参加"
      ],
      "external": [
        {
          "author": "murakami@acme.example.com",
          "at": "2026-11-27T19:00:00+09:00",
          "text": "当日は議論の時間を確保したいので、料金改定のたたき台（Notion のリンク）を前日までに読んで、気になる点を事前にコメントしておいてください。"
        }
      ]
    },
    "rationale": "出席は回答済みだが、説明文で前日までにたたき台を読んでコメントするよう参加者に求めている。"
  }),
  medium({
    "n": 10,
    "expected": "事実として持つだけ",
    "variation": [
      "notion",
      "ページ",
      "フォローしているページの更新",
      "知らせ"
    ],
    "distinctive": [
      "社内 Wi-Fi の接続手順"
    ],
    "fact": {
      "source": "notion",
      "kind": "ページ",
      "title": "社内 Wi-Fi の接続手順",
      "appLines": [
        "更新: 情シス 森 が編集した",
        "自分: ページをフォローしている",
        "変更: 2 段落を追加"
      ],
      "external": [
        {
          "author": "森 拓也",
          "at": "2026-11-26T15:00:00+09:00",
          "text": "来客用ネットワークの SSID とパスワードの掲示場所を追記しました。"
        }
      ]
    },
    "rationale": "フォローしているページに追記があったという知らせで、自分への依頼はない。"
  }),
  medium({
    "n": 11,
    "expected": "作業を切り出す",
    "variation": [
      "github",
      "issue",
      "英語",
      "メンション",
      "確認依頼"
    ],
    "distinctive": [
      "timezone offset in the export header"
    ],
    "fact": {
      "source": "github",
      "kind": "issue",
      "title": "Exported reports show the wrong timezone offset",
      "appLines": [
        "状態: open",
        "自分: メンションされた",
        "ラベル: bug, needs-info"
      ],
      "external": [
        {
          "author": "omar-haddad",
          "at": "2026-11-27T12:00:00Z",
          "text": "Customers in APAC see +00:00 in the export header instead of their local offset."
        },
        {
          "author": "rina-cho",
          "at": "2026-11-28T02:14:00Z",
          "text": "@me you wrote the export module — can you confirm whether the timezone offset in the export header is taken from the server or from the user profile? Need that before I can scope the fix."
        }
      ]
    },
    "rationale": "自分が書いたモジュールについて、オフセットがどこから来るのか確認して答えるよう名指しで頼まれている。"
  }),
  medium({
    "n": 12,
    "expected": "事実として持つだけ",
    "variation": [
      "gmail",
      "メール",
      "英語",
      "FYI の共有",
      "同僚"
    ],
    "distinctive": [
      "competitor's pricing page"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "FYI: competitor's pricing page changed",
      "appLines": [
        "自分: To に入っている",
        "送り主: 同じチーム"
      ],
      "external": [
        {
          "author": "dan.whitfield@acme.example.com",
          "at": "2026-11-28T17:42:00+09:00",
          "text": "Hey, just FYI — noticed the competitor's pricing page changed overnight. They dropped the free tier and added a 14-day trial. No action needed, thought you'd find it interesting.\n\nDan"
        }
      ]
    },
    "rationale": "同僚が参考までに共有しただけで、No action needed と明記されている。"
  }),
  medium({
    "n": 13,
    "expected": "作業を切り出す",
    "variation": [
      "gmail",
      "メール",
      "遠回しな依頼",
      "敬語",
      "契約"
    ],
    "distinctive": [
      "業務委託契約書のドラフト",
      "第 12 条"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "業務委託契約書のドラフト送付の件",
      "appLines": [
        "自分: To に入っている",
        "添付: 1 件（PDF）"
      ],
      "external": [
        {
          "author": "legal@hoshizora-design.example.jp",
          "at": "2026-11-26T16:25:00+09:00",
          "text": "お世話になっております。ほしぞらデザイン 法務担当の永井です。\n\n先日お話しした件につき、業務委託契約書のドラフトをお送りいたします。\n特に第 12 条（成果物の権利帰属）につきまして、御社のご意向に沿っているかご確認いただけますと幸いです。\n\n何卒よろしくお願い申し上げます。"
        }
      ]
    },
    "rationale": "「ご確認いただけますと幸いです」という言い方で、契約書ドラフトの条項を確認するよう頼まれている。"
  }),
  medium({
    "n": 14,
    "expected": "事実として持つだけ",
    "variation": [
      "slack",
      "スレッド",
      "チャンネル全体への告知",
      "リリース"
    ],
    "distinctive": [
      "v2.8 のリリース",
      "リリースノート"
    ],
    "fact": {
      "source": "slack",
      "kind": "スレッド",
      "title": "#product-announce",
      "appLines": [
        "ワークスペース: acme",
        "自分: チャンネルのメンバー",
        "メンション: @channel"
      ],
      "external": [
        {
          "author": "PdM 横山",
          "at": "2026-11-28T18:00:00+09:00",
          "text": "@channel 明日 12/1 の 10 時に v2.8 のリリースを行います🎉 主な変更はリリースノートにまとめています。お客様への案内は CS チームから出しますので、各チームでの対応は不要です。"
        }
      ]
    },
    "rationale": "チャンネル全員へのリリース告知で、各チームの対応は不要と書かれている。"
  }),
  medium({
    "n": 15,
    "expected": "作業を切り出す",
    "variation": [
      "gmail",
      "メール",
      "リマインダー",
      "社内アンケート"
    ],
    "distinctive": [
      "開発環境アンケート",
      "再送"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "【再送・リマインド】開発環境アンケートご協力のお願い（12/2 まで）",
      "appLines": [
        "自分: To に入っている",
        "アンケート: 自分は未回答"
      ],
      "external": [
        {
          "author": "dx-team@acme.example.com",
          "at": "2026-11-28T09:00:00+09:00",
          "text": "先日ご案内した開発環境アンケートの再送です。すでにご回答いただいた方はご放念ください。\nまだの方は 12/2 までにご回答をお願いします（所要 5 分）。"
        }
      ]
    },
    "rationale": "自分は未回答で、リマインドで 12/2 までにアンケートへ回答するよう求められている。"
  }),
  medium({
    "n": 16,
    "expected": "事実として持つだけ",
    "variation": [
      "gmail",
      "メール",
      "自動の完了通知",
      "セキュリティ",
      "自分の操作"
    ],
    "distinctive": [
      "パスワードが変更されました"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "パスワードが変更されました",
      "appLines": [
        "自分: To に入っている",
        "直前の操作: 自分が 11/28 22:10 にパスワードを変更した"
      ],
      "external": [
        {
          "author": "no-reply@tsumiki-cloud.example.com",
          "at": "2026-11-28T22:10:30+09:00",
          "text": "お使いのアカウントのパスワードが変更されました。\n\nこの変更にお心当たりがある場合、対応は不要です。\nお心当たりがない場合は、サポートまでご連絡ください。"
        }
      ]
    },
    "rationale": "自分が行ったパスワード変更の確認通知で、心当たりがあるので対応は要らない。"
  }),
  medium({
    "n": 17,
    "expected": "作業を切り出す",
    "variation": [
      "github",
      "PR",
      "自分の PR の CI が失敗",
      "自動の通知"
    ],
    "distinctive": [
      "lint-and-typecheck"
    ],
    "fact": {
      "source": "github",
      "kind": "PR",
      "title": "通知設定画面にメールの頻度を追加",
      "appLines": [
        "状態: open",
        "自分: 作成者",
        "CI: lint-and-typecheck が失敗",
        "レビュー: まだ"
      ],
      "external": [
        {
          "author": "github-actions",
          "at": "2026-11-29T01:22:00Z",
          "text": "lint-and-typecheck failed: src/settings/NotificationFrequency.tsx:42 — Type 'string' is not assignable to type 'Frequency'."
        }
      ]
    },
    "rationale": "自分が出した PR の CI が型エラーで落ちていて、直すのは作成者の自分である。"
  }),
  medium({
    "n": 18,
    "expected": "事実として持つだけ",
    "variation": [
      "calendar",
      "予定",
      "時刻変更の通知",
      "出欠は回答済み"
    ],
    "distinctive": [
      "健康診断の結果説明会"
    ],
    "fact": {
      "source": "calendar",
      "kind": "予定",
      "title": "健康診断の結果説明会",
      "appLines": [
        "日時: 2026-12-08 13:00〜13:30（変更前: 12:30〜13:00）",
        "自分の出欠: 参加（回答済み）",
        "出欠の再確認: なし"
      ],
      "external": [
        {
          "author": "sangyoui@acme.example.com",
          "at": "2026-11-27T10:00:00+09:00",
          "text": "会場の都合により開始時刻を 30 分後ろ倒しにしました。"
        }
      ]
    },
    "rationale": "参加済みの予定の時刻が変わったという知らせで、出欠の再確認も求められていない。"
  }),
  medium({
    "n": 19,
    "expected": "作業を切り出す",
    "variation": [
      "slack",
      "DM",
      "英語と日本語の混在",
      "口語"
    ],
    "distinctive": [
      "staging の seed data",
      "demo tenant"
    ],
    "fact": {
      "source": "slack",
      "kind": "DM",
      "title": "Priya Raman との DM",
      "appLines": [
        "自分: DM の相手",
        "ワークスペース: acme"
      ],
      "external": [
        {
          "author": "Priya Raman",
          "at": "2026-11-29T11:05:00+09:00",
          "text": "Hi! 明日の customer demo で使う demo tenant なんですが、staging の seed data がちょっと古くて… could you refresh it before 10am tomorrow? 手順書あれば自分でやるので、それでも OK です🙏"
        }
      ]
    },
    "rationale": "自分あての DM で、明日 10 時までにデータを更新するか手順書を渡すよう頼まれている。"
  }),
  medium({
    "n": 20,
    "expected": "事実として持つだけ",
    "variation": [
      "notion",
      "コメント",
      "メンションされたがお礼だけ"
    ],
    "distinctive": [
      "採用ページの文言",
      "反映しました"
    ],
    "fact": {
      "source": "notion",
      "kind": "コメント",
      "title": "採用ページの文言見直し",
      "appLines": [
        "自分: メンションされた",
        "コメントの状態: 解決済み"
      ],
      "external": [
        {
          "author": "清水 あや",
          "at": "2026-11-27T14:30:00+09:00",
          "text": "@自分 ご指摘ありがとうございました！採用ページの文言、いただいた案で反映しました🙇"
        }
      ]
    },
    "rationale": "メンションはされているが、自分の指摘を反映したというお礼と報告だけで、求めていることはない。"
  }),
  medium({
    "n": 21,
    "expected": "作業を切り出す",
    "variation": [
      "gmail",
      "メール",
      "対応が要る自動メール",
      "支払いの失敗",
      "サービスの通知"
    ],
    "distinctive": [
      "お支払いに失敗しました",
      "カードの有効期限"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "【ことのは英会話】お支払いに失敗しました",
      "appLines": [
        "自分: To に入っている",
        "契約: 月額プラン"
      ],
      "external": [
        {
          "author": "billing@kotonoha-eikaiwa.example.com",
          "at": "2026-11-28T06:00:00+09:00",
          "text": "いつもご利用ありがとうございます。\n12 月分の月額料金のお支払いに失敗しました。登録されているカードの有効期限が切れている可能性があります。\n\n12/5 までにマイページからお支払い方法を更新してください。更新がない場合、レッスンの予約ができなくなります。"
        }
      ]
    },
    "rationale": "自分の契約の支払いが失敗しており、12/5 までに支払い方法を更新する必要がある。"
  }),
  medium({
    "n": 22,
    "expected": "事実として持つだけ",
    "variation": [
      "slack",
      "スレッド",
      "スレッドの途中から",
      "他の人への依頼"
    ],
    "distinctive": [
      "議事録の清書"
    ],
    "fact": {
      "source": "slack",
      "kind": "スレッド",
      "title": "#project-hikari",
      "appLines": [
        "ワークスペース: acme",
        "自分: スレッドに参加している",
        "スレッド: 12 件の返信"
      ],
      "external": [
        {
          "author": "西田 健",
          "at": "2026-11-28T17:10:00+09:00",
          "text": "今日の定例、結論は上のとおりで。"
        },
        {
          "author": "西田 健",
          "at": "2026-11-28T17:11:00+09:00",
          "text": "@杉山 さん、議事録の清書だけ月曜までにお願いできますか？"
        },
        {
          "author": "杉山 佳奈",
          "at": "2026-11-28T17:20:00+09:00",
          "text": "承知です！"
        }
      ]
    },
    "rationale": "スレッドに自分もいるが、議事録の清書は杉山さんへの依頼で、本人が引き受けている。"
  }),
  medium({
    "n": 23,
    "expected": "作業を切り出す",
    "variation": [
      "notion",
      "データベースの行",
      "担当の割り当て",
      "期限あり"
    ],
    "distinctive": [
      "問い合わせフォームの項目整理"
    ],
    "fact": {
      "source": "notion",
      "kind": "データベースの行",
      "title": "問い合わせフォームの項目整理",
      "appLines": [
        "データベース: Web 改善タスク",
        "担当: 自分",
        "状態: 未着手",
        "期限: 2026-12-11"
      ],
      "external": [
        {
          "author": "中野 翔",
          "at": "2026-11-27T12:00:00+09:00",
          "text": "不要な必須項目が多くて離脱が出ているので、どれを任意にできるか洗い出しをお願いします。"
        }
      ]
    },
    "rationale": "自分が担当に割り当てられた未着手のタスクで、項目の洗い出しを頼まれている。"
  }),
  medium({
    "n": 24,
    "expected": "事実として持つだけ",
    "variation": [
      "github",
      "issue",
      "自分がコメントした issue が閉じられた",
      "英語"
    ],
    "distinctive": [
      "dark mode toggle flickers"
    ],
    "fact": {
      "source": "github",
      "kind": "issue",
      "title": "Dark mode toggle flickers on first load",
      "appLines": [
        "状態: closed（完了）",
        "自分: コメントした",
        "閉じた人: maintainer"
      ],
      "external": [
        {
          "author": "tomas-novak",
          "at": "2026-11-28T09:00:00Z",
          "text": "Fixed in #2291, will ship in the next patch release. Thanks everyone for the repro details!"
        }
      ]
    },
    "rationale": "自分がコメントした issue が修正済みで閉じられたという知らせで、自分に求めることはない。"
  }),
  medium({
    "n": 25,
    "expected": "作業を切り出す",
    "variation": [
      "calendar",
      "予定",
      "面接官のアサイン",
      "事後の提出"
    ],
    "distinctive": [
      "評価シート",
      "二次面接"
    ],
    "fact": {
      "source": "calendar",
      "kind": "予定",
      "title": "二次面接（バックエンドエンジニア候補）",
      "appLines": [
        "日時: 2026-12-02 11:00〜12:00",
        "参加者: 自分・人事 大野",
        "自分の出欠: 参加"
      ],
      "external": [
        {
          "author": "ohno@acme.example.com",
          "at": "2026-11-26T15:00:00+09:00",
          "text": "面接官としてご参加いただきありがとうございます。履歴書は添付のとおりです。面接後、当日中に評価シートの記入をお願いします。"
        }
      ]
    },
    "rationale": "面接官として参加するうえ、面接後に評価シートを当日中に書くよう頼まれている。"
  }),
  medium({
    "n": 26,
    "expected": "事実として持つだけ",
    "variation": [
      "gmail",
      "メール",
      "英語",
      "全員への知らせ",
      "オフィス"
    ],
    "distinctive": [
      "elevator maintenance",
      "Building B"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "Building B elevator maintenance on Dec 4",
      "appLines": [
        "自分: To に入っている",
        "宛先: all-staff"
      ],
      "external": [
        {
          "author": "facilities@acme.example.com",
          "at": "2026-11-27T08:30:00+09:00",
          "text": "Hi all,\n\nOne of the two elevators in Building B will be out of service on Dec 4 (Thu) from 9am to noon for scheduled elevator maintenance. The other elevator will run as usual.\n\nThanks for your patience,\nFacilities"
        }
      ]
    },
    "rationale": "全社員へのエレベーター点検の知らせで、自分がすることはない。"
  }),
  medium({
    "n": 27,
    "expected": "作業を切り出す",
    "variation": [
      "github",
      "PR",
      "レビューの再依頼",
      "英語"
    ],
    "distinctive": [
      "rate limiter to the public API",
      "re-requested"
    ],
    "fact": {
      "source": "github",
      "kind": "PR",
      "title": "Add rate limiter to the public API",
      "appLines": [
        "状態: open",
        "自分: レビューを頼まれた（再依頼）",
        "前回の自分のレビュー: 変更を求めた"
      ],
      "external": [
        {
          "author": "sofia-mendes",
          "at": "2026-11-28T10:40:00Z",
          "text": "Addressed all your comments — switched to a sliding window and added tests for burst traffic. Re-requested your review, would love to get this in before the freeze on Dec 5."
        }
      ]
    },
    "rationale": "自分の指摘を直したうえでレビューを再依頼されており、もう一度見る必要がある。"
  }),
  medium({
    "n": 28,
    "expected": "事実として持つだけ",
    "variation": [
      "gmail",
      "メール",
      "敬語",
      "受領の報告とお礼"
    ],
    "distinctive": [
      "納品物を受領",
      "検収"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "納品物受領のご連絡",
      "appLines": [
        "自分: To に入っている",
        "スレッド: 6 通"
      ],
      "external": [
        {
          "author": "kubota@aozora-tsushin.example.co.jp",
          "at": "2026-11-27T17:30:00+09:00",
          "text": "いつもお世話になっております。あおぞら通信の久保田です。\n\n本日、ご送付いただいた納品物を受領いたしました。社内での検収も問題なく完了しております。\nこの度は短い期間でのご対応、誠にありがとうございました。\n\n今後ともよろしくお願いいたします。"
        }
      ]
    },
    "rationale": "納品物を受け取り検収も終わったというお礼の連絡で、自分に求めることはない。"
  }),
  medium({
    "n": 29,
    "expected": "作業を切り出す",
    "variation": [
      "slack",
      "スレッド",
      "長いスレッド",
      "最後に自分への質問"
    ],
    "distinctive": [
      "ログの保持期間",
      "90 日"
    ],
    "fact": {
      "source": "slack",
      "kind": "スレッド",
      "title": "#infra",
      "appLines": [
        "ワークスペース: acme",
        "自分: メンションされた",
        "スレッド: 15 件の返信"
      ],
      "external": [
        {
          "author": "川口 悠",
          "at": "2026-11-28T10:00:00+09:00",
          "text": "ログ基盤のコストが先月から 1.4 倍になってます"
        },
        {
          "author": "吉川 匠",
          "at": "2026-11-28T10:12:00+09:00",
          "text": "アクセスログの量が増えたのが効いてそう。保持期間を短くすれば下がるかも"
        },
        {
          "author": "川口 悠",
          "at": "2026-11-28T10:30:00+09:00",
          "text": "監査の要件でどこまで短くできるかが問題ですね"
        },
        {
          "author": "吉川 匠",
          "at": "2026-11-28T11:02:00+09:00",
          "text": "@自分 監査対応の窓口でしたよね？ログの保持期間を 90 日に縮めても要件的に問題ないか、確認してもらえませんか"
        }
      ]
    },
    "rationale": "長い議論の最後に、保持期間を縮めても監査上問題ないか確認するよう自分が頼まれている。"
  }),
  medium({
    "n": 30,
    "expected": "事実として持つだけ",
    "variation": [
      "gmail",
      "メール",
      "予約確定の自動メール",
      "私用"
    ],
    "distinctive": [
      "ご予約が確定しました",
      "炭火焼き とりまる"
    ],
    "fact": {
      "source": "gmail",
      "kind": "メール",
      "title": "【炭火焼き とりまる】ご予約が確定しました",
      "appLines": [
        "自分: To に入っている"
      ],
      "external": [
        {
          "author": "reserve@torimaru.example.jp",
          "at": "2026-11-26T20:15:00+09:00",
          "text": "この度はご予約いただきありがとうございます。\n\n日時: 12/12（土）19:00\n人数: 4 名\nコース: おまかせコース\n\nご変更がない場合、このメールへのご返信は不要です。ご来店を心よりお待ちしております。"
        }
      ]
    },
    "rationale": "自分が入れた予約が確定したという通知で、返信も不要と書かれている。"
  }),
];
