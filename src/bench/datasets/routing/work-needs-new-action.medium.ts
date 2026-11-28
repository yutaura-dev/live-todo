import type { FactContent, Work } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const workNeedsNewActionMediumCases: ReadonlyArray<BenchCase<{ readonly work: Work; readonly fact: FactContent }>> = [
  {
    "id": "act-m-01",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "依頼が本文の途中",
      "敬語",
      "長文"
    ],
    "distinctive": [
      "請求先住所の変更届"
    ],
    "input": {
      "work": {
        "title": "請求先住所の変更届を返送する",
        "detail": "取引先の月次報告メールの途中で、12/4 までに変更届を返送するよう求められている",
        "due": {
          "text": "12月4日（金）まで",
          "earliest": "2026-12-04T00:00:00+09:00",
          "latest": "2026-12-04T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【月次ご報告】11月分 保守運用レポート",
        "appLines": [
          "自分: To に入っている",
          "差出人: 株式会社あおぞらシステム 営業部",
          "添付: 変更届.pdf"
        ],
        "external": [
          {
            "author": "kudo@aozora-sys.example.com",
            "at": "2026-11-27T17:05:00+09:00",
            "text": "いつも大変お世話になっております。あおぞらシステムの工藤でございます。\n\n11月分の保守運用レポートをお送りいたします。今月は障害対応 0 件、問い合わせ対応 3 件でございました。詳細は添付の通りです。\n\nなお、先日お電話でお伺いしました本社移転の件につきまして、弊社側の請求書送付先を更新する必要がございます。つきましては、添付の請求先住所の変更届にご記入のうえ、12月4日（金）までにご返送いただけますでしょうか。\n\n来月は年末年始の体制についても別途ご案内いたします。\n引き続きどうぞよろしくお願い申し上げます。"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "報告メールの途中で、自分あてに変更届の記入と返送が期限つきで求められており、自分が返送しないと請求先が更新されない。"
  },
  {
    "id": "act-m-02",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "To に入っているが全員への知らせ",
      "社内"
    ],
    "distinctive": [
      "SSID"
    ],
    "input": {
      "work": {
        "title": "社内 Wi-Fi の切り替えに対応する",
        "detail": "情シスから、社内 Wi-Fi の SSID が変わると全社員あてに知らされている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【情シス】社内 Wi-Fi の SSID 変更について",
        "appLines": [
          "自分: To に入っている",
          "宛先: 全社員（all@acme.example.com）"
        ],
        "external": [
          {
            "author": "it-support@acme.example.com",
            "at": "2026-11-26T11:00:00+09:00",
            "text": "各位\n\n12/1 夜間に社内 Wi-Fi の SSID を「acme-office」から「acme-corp」に変更します。会社支給の端末は MDM で設定が自動配信されるため、皆さんの操作は不要です。\n私物端末は社内 Wi-Fi に接続できない規程ですので、そちらも対応不要です。\n\n情報システム部"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "全社員あての知らせで、会社支給の端末は自動で切り替わり、操作は不要と書かれている。"
  },
  {
    "id": "act-m-03",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "CC だが本文で名指し",
      "議事録"
    ],
    "distinctive": [
      "粗利率の数字"
    ],
    "input": {
      "work": {
        "title": "議事録の粗利率の数字を確かめる",
        "detail": "CC で届いた議事録のメールで、本文で自分が名指しされ数字の確認を頼まれている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "議事録: 12月度 事業計画レビュー",
        "appLines": [
          "自分: CC に入っている",
          "To: 事業企画部 3 名"
        ],
        "external": [
          {
            "author": "hirano@acme.example.com",
            "at": "2026-11-27T19:22:00+09:00",
            "text": "事業企画の皆さん\n\n本日の議事録を共有します（Notion にも貼りました）。\n決定事項は 3 点で、詳細は下記の通りです。\n\n（中略）\n\nCC の佐伯さん、すみませんが 2 ページ目の粗利率の数字だけ、経理側の数字と合っているか見ていただけますか。月曜の役員報告に使います。\n\n平野"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "CC ではあるが本文で自分（佐伯）が名指しされ、月曜までに数字の確認を頼まれている。"
  },
  {
    "id": "act-m-04",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "自動メール",
      "期限切れの通知",
      "支払い"
    ],
    "distinctive": [
      "自動更新に失敗"
    ],
    "input": {
      "work": {
        "title": "ドメインの支払い方法を更新する",
        "detail": "レジストラから、カードの期限切れでドメインの自動更新に失敗したと通知されている",
        "due": {
          "text": "7 日以内",
          "earliest": "2026-12-05T00:00:00+09:00",
          "latest": "2026-12-05T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "[重要] ドメインの自動更新に失敗しました: hobby-notes.example.com",
        "appLines": [
          "自分: To に入っている",
          "差出人: noreply@registrar.example.com",
          "送信者認証: 成功"
        ],
        "external": [
          {
            "author": "noreply@registrar.example.com",
            "at": "2026-11-28T06:00:00+09:00",
            "text": "お客様のドメイン hobby-notes.example.com の自動更新に失敗しました。\n原因: 登録済みのクレジットカードの有効期限切れ\n\n有効期限日から 7 日以内に、管理画面からお支払い方法を更新して手動で更新手続きを行ってください。期限を過ぎるとドメインが失効し、第三者に取得される可能性があります。\n\n※本メールは送信専用です。"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分のドメインの更新が失敗しており、自分が支払い方法を更新しないと失効する。"
  },
  {
    "id": "act-m-05",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "絵文字だけの返事",
      "自分が頼んだ側"
    ],
    "distinctive": [
      "read-only ロール"
    ],
    "input": {
      "work": {
        "title": "ステージング DB の read-only ロールを付けてもらう",
        "detail": "自分がインフラ担当に権限の付与を頼み、相手が ✅ だけで返している",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "スレッド",
        "title": "#infra-requests ステージング DB の権限",
        "appLines": [
          "チャンネル: #infra-requests",
          "自分: スレッドを始めた"
        ],
        "external": [
          {
            "author": "自分",
            "at": "2026-11-27T10:03:00+09:00",
            "text": "すみません、ステージング DB に read-only ロールを付けてもらえますか？調査で SELECT だけしたいです🙏"
          },
          {
            "author": "inoue (infra)",
            "at": "2026-11-27T10:41:00+09:00",
            "text": "👀"
          },
          {
            "author": "inoue (infra)",
            "at": "2026-11-27T11:15:00+09:00",
            "text": "✅"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "頼んだ作業は担当者が ✅ で済ませたと返しており、自分がやることは残っていない。"
  },
  {
    "id": "act-m-06",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "Issue",
      "assign された",
      "英語"
    ],
    "distinctive": [
      "flaky snapshot test"
    ],
    "input": {
      "work": {
        "title": "flaky な snapshot テストを直す",
        "detail": "Issue に自分がアサインされ、メンテナーからリリースを止めているので見てほしいと頼まれている",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "Issue",
        "title": "Flaky snapshot test in DatePicker blocks release/2.8 #1043",
        "appLines": [
          "状態: open",
          "自分: assignee",
          "ラベル: release-blocker"
        ],
        "external": [
          {
            "author": "mira-dev",
            "at": "2026-11-27T22:10:00+09:00",
            "text": "The DatePicker flaky snapshot test fails ~1 in 5 runs on CI. Looks timezone-related."
          },
          {
            "author": "mira-dev",
            "at": "2026-11-28T09:02:00+09:00",
            "text": "@me assigning this to you since you wrote the original test — can you take it? It's blocking the release/2.8 branch."
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分がアサインされ、リリースを止めている不具合を直すよう頼まれている。"
  },
  {
    "id": "act-m-07",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "calendar",
      "予定",
      "中止",
      "準備が要らなくなった"
    ],
    "distinctive": [
      "【中止】"
    ],
    "input": {
      "work": {
        "title": "設計レビューの資料を準備する",
        "detail": "設計レビューの予定に、資料を事前に共有するよう書かれていた",
        "due": null
      },
      "fact": {
        "source": "calendar",
        "kind": "予定",
        "title": "【中止】通知基盤 設計レビュー",
        "appLines": [
          "日時: 2026-12-02 16:00〜17:00",
          "状態: キャンセルされた",
          "主催者: nakai@acme.example.com"
        ],
        "external": [
          {
            "author": "nakai@acme.example.com",
            "at": null,
            "text": "【中止】要件の見直しが入ったため、今回のレビューは中止します。再設定は年明けを予定しています。\n（元の説明）資料は前日までに共有フォルダへ置いてください。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "予定そのものが中止されており、資料を準備する必要がなくなった。"
  },
  {
    "id": "act-m-08",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "notion",
      "コメント",
      "メンション"
    ],
    "distinctive": [
      "料金表の差し替え"
    ],
    "input": {
      "work": {
        "title": "LP の料金表を最新版に差し替える",
        "detail": "Notion の LP 原稿ページのコメントで、自分がメンションされ差し替えを頼まれている",
        "due": null
      },
      "fact": {
        "source": "notion",
        "kind": "ページのコメント",
        "title": "LP 原稿 v3（年末キャンペーン）",
        "appLines": [
          "自分: メンションされた",
          "ページの状態: レビュー中"
        ],
        "external": [
          {
            "author": "岡部 さやか",
            "at": "2026-11-28T13:40:00+09:00",
            "text": "@自分 ここの料金表の差し替えお願いできますか？12月から Standard が 1,980 円になってるので、最新版の表に替えたいです！"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "コメントで自分が名指しされ、料金表の差し替えを頼まれている。"
  },
  {
    "id": "act-m-09",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "リマインダー",
      "人事",
      "未回答者あて"
    ],
    "distinctive": [
      "エンゲージメントサーベイ"
    ],
    "input": {
      "work": {
        "title": "エンゲージメントサーベイに回答する",
        "detail": "人事から、未回答者あてに締切つきで回答を促すリマインドが来ている",
        "due": {
          "text": "12/2（水）",
          "earliest": "2026-12-02T00:00:00+09:00",
          "latest": "2026-12-02T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【リマインド】エンゲージメントサーベイご回答のお願い（12/2 締切）",
        "appLines": [
          "自分: To に入っている",
          "宛先: 未回答者（BCC 一斉送信）"
        ],
        "external": [
          {
            "author": "hr@acme.example.com",
            "at": "2026-11-27T10:00:00+09:00",
            "text": "まだご回答いただいていない方にお送りしています。\nエンゲージメントサーベイの締切は 12/2（水）です。所要時間は 10 分程度です。下記フォームよりご回答をお願いいたします。\n\n人事部"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "未回答者あてのリマインドで、自分が回答しないと終わらない。"
  },
  {
    "id": "act-m-10",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "スレッドの途中から",
      "ほかの人が済ませた"
    ],
    "distinctive": [
      "障害報告のメール"
    ],
    "input": {
      "work": {
        "title": "顧客に障害報告のメールを送る",
        "detail": "スレッドで、顧客への障害報告を送る必要があると話されていた",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "スレッド",
        "title": "#cs-escalation 昨夜の決済遅延",
        "appLines": [
          "チャンネル: #cs-escalation",
          "自分: スレッドに参加している"
        ],
        "external": [
          {
            "author": "kato",
            "at": "2026-11-28T09:12:00+09:00",
            "text": "…で、対象のお客様には障害報告のメール送らないとですよね"
          },
          {
            "author": "自分",
            "at": "2026-11-28T09:20:00+09:00",
            "text": "ですね、文面どうしましょう"
          },
          {
            "author": "kato",
            "at": "2026-11-28T09:25:00+09:00",
            "text": "あ、それ昨日の夜のうちに小野さんがテンプレで送ってくれてました！なので大丈夫です🙆"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "障害報告のメールはすでにほかの人が送っており、自分の行動は要らない。"
  },
  {
    "id": "act-m-11",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "CI 失敗",
      "ほかの人の PR",
      "watch しているだけ"
    ],
    "distinctive": [
      "lint step"
    ],
    "input": {
      "work": {
        "title": "CI の lint 失敗を直す",
        "detail": "ほかの人の PR で CI の lint が落ちたという通知が届いている",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "PR",
        "title": "Refactor billing webhook handler #377",
        "appLines": [
          "状態: open",
          "作成者: yoshida-t",
          "自分: リポジトリを watch している（レビュアーではない）",
          "CI: 失敗（lint）"
        ],
        "external": [
          {
            "author": "github-actions[bot]",
            "at": "2026-11-28T14:02:00+09:00",
            "text": "❌ lint step failed: 3 problems (2 errors, 1 warning)"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "落ちているのはほかの人の PR の CI で、自分はレビュアーでも作成者でもなく、直すのは作成者。"
  },
  {
    "id": "act-m-12",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "自動メール",
      "英語",
      "期限つき"
    ],
    "distinctive": [
      "rotate your API key"
    ],
    "input": {
      "work": {
        "title": "API キーをローテーションする",
        "detail": "SaaS から、API キーが 3 日後に失効するのでダッシュボードで作り直すよう通知されている",
        "due": {
          "text": "in 3 days",
          "earliest": "2026-12-01T00:00:00+09:00",
          "latest": "2026-12-01T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "Action required: your API key expires in 3 days",
        "appLines": [
          "自分: To に入っている",
          "差出人: no-reply@mapforge.example.com",
          "自分: アカウントのオーナー"
        ],
        "external": [
          {
            "author": "no-reply@mapforge.example.com",
            "at": "2026-11-28T08:00:00+09:00",
            "text": "Hi,\n\nThe API key \"prod-tiles\" on your account will expire on Dec 1. To avoid service interruption, please rotate your API key from the dashboard and update it in your application.\n\n— The Mapforge team"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分がオーナーのアカウントの本番用キーが失効し、自分が作り直して差し替えないとサービスが止まる。"
  },
  {
    "id": "act-m-13",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "DM",
      "遠回しな依頼",
      "後輩"
    ],
    "distinctive": [
      "環境構築メモ"
    ],
    "input": {
      "work": {
        "title": "新人向けの環境構築メモをレビューする",
        "detail": "後輩から DM で、手が空いたら環境構築メモを見てほしいと控えめに頼まれている",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "DM",
        "title": "DM: 村井",
        "appLines": [
          "自分: DM の相手"
        ],
        "external": [
          {
            "author": "村井",
            "at": "2026-11-27T18:47:00+09:00",
            "text": "お疲れさまです！もしお手すきのときがあればでいいんですけど、来月入る新人さん向けの環境構築メモ、ちょっとだけ見てもらえたらうれしいです…🙇 自分だと Intel Mac の手順が合ってるか自信なくて"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "言い方は控えめだが、自分あての DM でメモの確認を頼まれており、自分が見ないと進まない。"
  },
  {
    "id": "act-m-14",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "自動メール",
      "定期購入",
      "手続き不要"
    ],
    "distinctive": [
      "次回お届け予定日"
    ],
    "input": {
      "work": {
        "title": "コーヒー豆の定期便の受け取りを把握する",
        "detail": "定期購入のショップから、次回お届け予定日の案内が来ている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【まめのわ】次回お届け予定日のお知らせ",
        "appLines": [
          "自分: To に入っている",
          "差出人: shop@mamenowa.example.com"
        ],
        "external": [
          {
            "author": "shop@mamenowa.example.com",
            "at": "2026-11-28T07:30:00+09:00",
            "text": "いつもご利用ありがとうございます。\n定期便の次回お届け予定日は 12月5日（土）です。内容の変更やスキップをご希望の場合のみ、12月1日までにマイページからお手続きください。変更がない場合、お手続きは不要です。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "変えたいときだけ手続きが要る案内で、何もしなければそのまま届く。"
  },
  {
    "id": "act-m-15",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "calendar",
      "予定",
      "自分が発表者",
      "準備"
    ],
    "distinctive": [
      "5分デモ"
    ],
    "input": {
      "work": {
        "title": "スプリントレビューのデモを用意する",
        "detail": "スプリントレビューの予定で、各担当がデモを用意するよう書かれ、自分も発表者に入っている",
        "due": null
      },
      "fact": {
        "source": "calendar",
        "kind": "予定",
        "title": "Sprint 24 Review",
        "appLines": [
          "日時: 2026-12-03 15:00〜16:00",
          "参加者: 開発チーム 8 名",
          "自分: 発表者の一覧に入っている"
        ],
        "external": [
          {
            "author": "pm-hasegawa@acme.example.com",
            "at": null,
            "text": "発表順: 1. 検索改善（大西） 2. 通知設定（自分） 3. 管理画面（陳）\n各自 5分デモ を用意してください。スライドは不要、実機でお願いします。"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分が発表者に入っており、デモを用意しないとレビューで発表できない。"
  },
  {
    "id": "act-m-16",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "PR",
      "閉じられた",
      "レビュー依頼"
    ],
    "distinctive": [
      "superseded by"
    ],
    "input": {
      "work": {
        "title": "PR「Add CSV export」をレビューする",
        "detail": "PR で自分がレビュアーに指名されていた",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "PR",
        "title": "Add CSV export to reports page #512",
        "appLines": [
          "状態: closed（マージされていない）",
          "自分: レビューを頼まれた"
        ],
        "external": [
          {
            "author": "ren-k",
            "at": "2026-11-25T11:00:00+09:00",
            "text": "Adds CSV export. @me could you review?"
          },
          {
            "author": "ren-k",
            "at": "2026-11-27T16:30:00+09:00",
            "text": "Closing — superseded by #530 which does export via the new reports API."
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "PR はマージされずに閉じられ、別の PR に置き換えられたので、レビューする必要はなくなった。"
  },
  {
    "id": "act-m-17",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "英語",
      "登壇",
      "期限つき"
    ],
    "distinctive": [
      "speaker bio"
    ],
    "input": {
      "work": {
        "title": "登壇の参加確認とプロフィールを送る",
        "detail": "カンファレンスから、登壇が採択されたので参加確認とプロフィールを 12/5 までに出すよう求められている",
        "due": {
          "text": "by Dec 5",
          "earliest": "2026-12-05T00:00:00+09:00",
          "latest": "2026-12-05T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "Your talk has been accepted — next steps",
        "appLines": [
          "自分: To に入っている",
          "差出人: cfp@devconf.example.org"
        ],
        "external": [
          {
            "author": "cfp@devconf.example.org",
            "at": "2026-11-27T02:14:00+09:00",
            "text": "Congratulations! Your talk \"Offline-first sync in practice\" has been accepted.\n\nNext steps:\n1. Confirm your attendance in the speaker portal\n2. Submit your speaker bio and headshot\n\nPlease complete both by Dec 5, otherwise we may offer the slot to a waitlisted speaker."
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "採択の連絡で、自分が期限までに参加確認とプロフィールを出さないと枠を失う。"
  },
  {
    "id": "act-m-18",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "bot",
      "アラート",
      "解消済み"
    ],
    "distinctive": [
      "disk usage"
    ],
    "input": {
      "work": {
        "title": "本番サーバのディスク使用率を下げる",
        "detail": "#alerts の bot が、ディスク使用率が高いと警告していた",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "チャンネルのメッセージ",
        "title": "#alerts api-prod-2 disk usage",
        "appLines": [
          "チャンネル: #alerts",
          "自分: チャンネルのメンバー"
        ],
        "external": [
          {
            "author": "monitor-bot",
            "at": "2026-11-28T03:12:00+09:00",
            "text": "⚠️ WARNING: api-prod-2 disk usage 87% (threshold 85%)"
          },
          {
            "author": "monitor-bot",
            "at": "2026-11-28T03:40:00+09:00",
            "text": "✅ RESOLVED: api-prod-2 disk usage 61% (log rotation completed)"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "警告はログのローテーションで自動的に解消しており、自分がやることは残っていない。"
  },
  {
    "id": "act-m-19",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "notion",
      "データベース",
      "担当の変更"
    ],
    "distinctive": [
      "担当者が変更"
    ],
    "input": {
      "work": {
        "title": "請求書テンプレートを刷新する",
        "detail": "Notion のタスク DB で、このタスクの担当が自分からほかの人に変わったと通知されている",
        "due": null
      },
      "fact": {
        "source": "notion",
        "kind": "データベースの項目",
        "title": "請求書テンプレートの刷新",
        "appLines": [
          "データベース: 経理改善タスク",
          "担当: 自分 → 森 由紀",
          "状態: 未着手"
        ],
        "external": [
          {
            "author": "森 由紀",
            "at": "2026-11-27T15:00:00+09:00",
            "text": "担当者が変更されました。こちら私が引き取りますね、今月は余裕あるので！"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "担当がほかの人に移っており、自分はもう担当していない。"
  },
  {
    "id": "act-m-20",
    "difficulty": "medium",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "英語と日本語の混在",
      "海外チーム",
      "期限つき"
    ],
    "distinctive": [
      "onboarding screens"
    ],
    "input": {
      "work": {
        "title": "オンボーディング画面の日本語訳を確かめる",
        "detail": "海外のデザインチームから、水曜までに日本語の文言を確かめてほしいと頼まれている",
        "due": {
          "text": "before Wed",
          "earliest": "2026-12-02T00:00:00+09:00",
          "latest": "2026-12-02T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "JP copy review for onboarding screens",
        "appLines": [
          "自分: To に入っている",
          "差出人: design team（Lisbon office）"
        ],
        "external": [
          {
            "author": "ines@acme.example.com",
            "at": "2026-11-27T23:50:00+09:00",
            "text": "Hi! Could you double-check the Japanese copy for the onboarding screens before Wed? 特に「はじめる」ボタンと最後の画面の文言が自然かどうか気になってます。Figma link is in the doc. Thanks a lot!"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分あてに期限つきで日本語の文言の確認を頼まれており、自分が見ないと進まない。"
  },
  {
    "id": "act-m-21",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "gmail",
      "CC",
      "ほかの人への依頼"
    ],
    "distinctive": [
      "見積もりの再提出"
    ],
    "input": {
      "work": {
        "title": "見積もりを再提出する",
        "detail": "CC で届いたメールで、上長が部下に見積もりの再提出を頼んでいる",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "Re: 物流倉庫案件 お見積りについて",
        "appLines": [
          "自分: CC に入っている",
          "To: 川口"
        ],
        "external": [
          {
            "author": "sugimoto@acme.example.com",
            "at": "2026-11-27T12:30:00+09:00",
            "text": "川口さん\n先方から運送費の前提を変えてほしいと連絡がありました。見積もりの再提出をお願いします。来週火曜までで大丈夫です。\nCC の皆さんは共有のみです。\n杉本"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "見積もりの再提出は川口さんへの依頼で、CC の自分は共有のみと明記されている。"
  },
  {
    "id": "act-m-22",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "slack",
      "DM",
      "英語",
      "承認"
    ],
    "distinctive": [
      "sign off"
    ],
    "input": {
      "work": {
        "title": "契約書のドラフトを承認する",
        "detail": "DM で、契約書のドラフトに金曜までに承認を出すよう頼まれている",
        "due": {
          "text": "by Friday",
          "earliest": "2026-12-04T00:00:00+09:00",
          "latest": "2026-12-04T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "slack",
        "kind": "DM",
        "title": "DM: daniel",
        "appLines": [
          "自分: DM の相手"
        ],
        "external": [
          {
            "author": "daniel",
            "at": "2026-11-27T20:05:00+09:00",
            "text": "hey, the vendor contract draft is in the shared drive (Legal > 2026 > Vendors). can you sign off by Friday? legal already reviewed it, just need your OK as budget owner"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "予算の責任者である自分の承認が要ると頼まれており、自分が承認しないと契約が進まない。"
  },
  {
    "id": "act-m-23",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "github",
      "セキュリティ通知",
      "自動メール",
      "自分のリポジトリ"
    ],
    "distinctive": [
      "secret scanning"
    ],
    "input": {
      "work": {
        "title": "漏れたアクセスキーを無効にする",
        "detail": "secret scanning が、自分のリポジトリにアクセスキーがコミットされたと警告している",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "セキュリティアラート",
        "title": "Secret scanning alert: cloud access key in config/dev.env",
        "appLines": [
          "状態: open",
          "リポジトリ: 自分の個人リポジトリ（public）",
          "自分: オーナー"
        ],
        "external": [
          {
            "author": "github",
            "at": "2026-11-28T21:44:00+09:00",
            "text": "A cloud access key was found in config/dev.env (commit 3f9a1c2). Revoke the key with the provider and remove it from the repository history."
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分のリポジトリでキーが公開されており、自分がキーを無効にしないと悪用される恐れがある。"
  },
  {
    "id": "act-m-24",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "calendar",
      "予定",
      "回答済み"
    ],
    "distinctive": [
      "輪読会"
    ],
    "input": {
      "work": {
        "title": "輪読会の出欠を返す",
        "detail": "輪読会の招待に、出欠を回答するよう書かれている",
        "due": null
      },
      "fact": {
        "source": "calendar",
        "kind": "予定",
        "title": "設計の本 輪読会 #5",
        "appLines": [
          "日時: 2026-12-04 19:00〜20:00",
          "自分: 出席で回答済み",
          "参加者: 6 名"
        ],
        "external": [
          {
            "author": "ueda@acme.example.com",
            "at": null,
            "text": "出欠のご回答をお願いします。担当章は前回決めた通りです（今回は自分以外の 2 人が発表）。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "自分はすでに出席で回答しており、出欠を返す作業は済んでいる。"
  },
  {
    "id": "act-m-25",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "gmail",
      "自動メール",
      "引き落とし完了"
    ],
    "distinctive": [
      "口座振替"
    ],
    "input": {
      "work": {
        "title": "水道料金を支払う",
        "detail": "水道局から、今月分の料金のお知らせが届いている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【水道料金】口座振替のお知らせ（11月分）",
        "appLines": [
          "自分: To に入っている",
          "差出人: info@water.city.example.jp"
        ],
        "external": [
          {
            "author": "info@water.city.example.jp",
            "at": "2026-11-26T09:00:00+09:00",
            "text": "11月分の水道料金 4,312 円を、11月25日にご指定の口座から振替いたしました。お手続きは不要です。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "料金はすでに口座から引き落とされており、支払う必要はない。"
  },
  {
    "id": "act-m-26",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "slack",
      "長いスレッド",
      "依頼が途中に埋もれる",
      "雑談"
    ],
    "distinctive": [
      "朝会のファシリ"
    ],
    "input": {
      "work": {
        "title": "明日の朝会のファシリをする",
        "detail": "雑談のスレッドの途中で、明日の朝会のファシリを頼まれ、自分が 👍 で引き受けている",
        "due": {
          "text": "明日の朝",
          "earliest": "2026-11-30T00:00:00+09:00",
          "latest": "2026-11-30T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "slack",
        "kind": "スレッド",
        "title": "#team-kitchen 昼ごはんどこ行く",
        "appLines": [
          "チャンネル: #team-kitchen",
          "自分: スレッドに参加している"
        ],
        "external": [
          {
            "author": "hara",
            "at": "2026-11-28T11:50:00+09:00",
            "text": "今日カレー行く人〜"
          },
          {
            "author": "kimura",
            "at": "2026-11-28T11:51:00+09:00",
            "text": "行く！"
          },
          {
            "author": "自分",
            "at": "2026-11-28T11:52:00+09:00",
            "text": "いきます🍛"
          },
          {
            "author": "hara",
            "at": "2026-11-28T11:58:00+09:00",
            "text": "あ、ついでにごめん、明日の朝会のファシリお願いしてもいい？私午前休になった"
          },
          {
            "author": "自分",
            "at": "2026-11-28T12:01:00+09:00",
            "text": "👍"
          },
          {
            "author": "kimura",
            "at": "2026-11-28T12:02:00+09:00",
            "text": "じゃあ 12:10 にエントランスで"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "雑談の途中で朝会の進行を頼まれ、自分が引き受けているので、自分がやらないと朝会が回らない。"
  },
  {
    "id": "act-m-27",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "notion",
      "議事録",
      "宿題がほかの人"
    ],
    "distinctive": [
      "競合調査"
    ],
    "input": {
      "work": {
        "title": "競合調査をまとめる",
        "detail": "Notion の定例議事録の宿題に、競合調査が挙がっている",
        "due": null
      },
      "fact": {
        "source": "notion",
        "kind": "ページ",
        "title": "プロダクト定例 11/27",
        "appLines": [
          "自分: 参加者",
          "ページの状態: 確定"
        ],
        "external": [
          {
            "author": "西田 亮",
            "at": null,
            "text": "## 宿題\n- 競合調査（主要 3 社の料金と機能比較）: 森\n- 問い合わせ分析のダッシュボード: 西田\n- 自分: 今回は宿題なし"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "競合調査の担当は森さんで、自分には宿題がないと書かれている。"
  },
  {
    "id": "act-m-28",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "gmail",
      "敬語",
      "遠回しな依頼",
      "私用"
    ],
    "distinctive": [
      "二次会"
    ],
    "input": {
      "work": {
        "title": "結婚式の出欠を返信する",
        "detail": "友人から、結婚式の出欠を 12/10 までに返信してほしいと頼まれている",
        "due": {
          "text": "12月10日まで",
          "earliest": "2026-12-10T00:00:00+09:00",
          "latest": "2026-12-10T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "結婚式のご案内",
        "appLines": [
          "自分: To に入っている"
        ],
        "external": [
          {
            "author": "aki.t@mail.example.com",
            "at": "2026-11-25T21:30:00+09:00",
            "text": "ご無沙汰しております。\nこの度、来年3月に結婚式を挙げることになりました。ささやかではございますが、ぜひご列席いただけますと嬉しいです。\n二次会もあわせて予定しております。\nお手数ですが、Web 招待状から 12月10日までにご出欠をご返信いただけますと幸いです。"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "遠回しな言い方だが、自分が出欠を返さないと先方の準備が進まない。"
  },
  {
    "id": "act-m-29",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "github",
      "Issue",
      "英語",
      "重複で閉じた"
    ],
    "distinctive": [
      "duplicate of"
    ],
    "input": {
      "work": {
        "title": "ツールチップのはみ出しを直す",
        "detail": "Issue でツールチップが画面からはみ出す不具合が報告されていた",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "Issue",
        "title": "Tooltip overflows viewport on small screens #142",
        "appLines": [
          "状態: closed",
          "自分: assignee だった"
        ],
        "external": [
          {
            "author": "lena-ux",
            "at": "2026-11-24T10:00:00+09:00",
            "text": "Tooltip goes off-screen on iPhone SE width."
          },
          {
            "author": "maintainer-bot",
            "at": "2026-11-26T09:00:00+09:00",
            "text": "Closing as duplicate of #88, which is already fixed in v1.12."
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "重複として閉じられ、元の不具合はすでに直っているので、自分が直す必要はない。"
  },
  {
    "id": "act-m-30",
    "difficulty": "medium",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "slack",
      "@channel",
      "全員への知らせだが各自の作業"
    ],
    "distinctive": [
      "勤怠の締め"
    ],
    "input": {
      "work": {
        "title": "今月の勤怠を締める",
        "detail": "@channel で、各自金曜までに勤怠を締めるよう告知されている",
        "due": {
          "text": "今週金曜まで",
          "earliest": "2026-12-04T00:00:00+09:00",
          "latest": "2026-12-04T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "slack",
        "kind": "チャンネルのメッセージ",
        "title": "#all-hands 勤怠締めのお願い",
        "appLines": [
          "チャンネル: #all-hands",
          "自分: @channel で通知された"
        ],
        "external": [
          {
            "author": "総務 井口",
            "at": "2026-11-28T09:00:00+09:00",
            "text": "@channel 11月分の勤怠の締めを今週金曜までに各自お願いします！未申請の残業がある方は申請も忘れずに〜"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "全員への告知だが、勤怠は各自が締めるもので、自分が締めないと終わらない。"
  }
];
