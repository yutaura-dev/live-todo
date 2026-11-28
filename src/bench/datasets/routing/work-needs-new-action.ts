import type { FactContent, Work } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const workNeedsNewActionCases: ReadonlyArray<BenchCase<{ readonly work: Work; readonly fact: FactContent }>> = [
  {
    "id": "act-e-01",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "PR",
      "レビュー依頼",
      "英語"
    ],
    "distinctive": [
      "retry jitter"
    ],
    "input": {
      "work": {
        "title": "PR「Add retry jitter to webhook sender」をレビューする",
        "detail": "PR で自分がレビュアーに指名されている",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "PR",
        "title": "Add retry jitter to webhook sender #482",
        "appLines": [
          "状態: open",
          "自分: レビューを頼まれた",
          "作成者: kenta-ishida"
        ],
        "external": [
          {
            "author": "kenta-ishida",
            "at": "2026-11-28T10:12:00+09:00",
            "text": "Webhook retries were hammering the receiver at the same instant. This adds exponential backoff with jitter.\n\n@me could you take a look when you get a chance? 🙏"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分がレビュアーに指名された open の PR なので、自分がレビューしないと進まない。"
  },
  {
    "id": "act-e-02",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "チャンネル",
      "社内告知"
    ],
    "distinctive": [
      "空調設備の点検"
    ],
    "input": {
      "work": {
        "title": "オフィスの空調点検の日程を把握する",
        "detail": "#general の総務からの告知で、空調設備の点検があると知らされている",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "スレッド",
        "title": "#general 空調設備の点検について",
        "appLines": [
          "チャンネル: #general",
          "自分: チャンネルのメンバー"
        ],
        "external": [
          {
            "author": "総務 小松",
            "at": "2026-11-27T09:30:00+09:00",
            "text": "【お知らせ】12/3(木) 午前中にビルの空調設備の点検が入ります。一時的に空調が止まるので、寒い方は上着をご用意ください〜。皆さんの対応は特に不要です！"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "総務からの知らせで、本人の対応は不要と明記されている。"
  },
  {
    "id": "act-e-03",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "顧客",
      "再送依頼"
    ],
    "distinctive": [
      "見積書の宛名"
    ],
    "input": {
      "work": {
        "title": "見積書を宛名を直して再送する",
        "detail": "顧客から、見積書の宛名が旧社名なので直して送り直してほしいと頼まれている",
        "due": {
          "text": "今週中に",
          "earliest": "2026-11-30T00:00:00+09:00",
          "latest": "2026-12-04T23:59:59+09:00",
          "precision": "週"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "Re: お見積りの件",
        "appLines": [
          "自分: To に入っている",
          "差出人: 株式会社ひだまり商会 経理部"
        ],
        "external": [
          {
            "author": "maeda@hidamari-shokai.example.com",
            "at": "2026-11-28T15:40:00+09:00",
            "text": "いつもお世話になっております。ひだまり商会の前田です。\n先日いただいた見積書ですが、見積書の宛名が旧社名のままになっておりました。お手数ですが、修正のうえ今週中に再送いただけますでしょうか。\nよろしくお願いいたします。"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "顧客が自分あてに見積書の修正と再送を頼んでおり、自分が送らないと進まない。"
  },
  {
    "id": "act-e-04",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "PR",
      "bot",
      "自動マージ済み"
    ],
    "distinctive": [
      "lodash-es"
    ],
    "input": {
      "work": {
        "title": "依存更新の PR をマージする",
        "detail": "Dependabot の PR で lodash-es の更新が提案されていた",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "PR",
        "title": "Bump lodash-es from 4.17.21 to 4.17.22 #219",
        "appLines": [
          "状態: merged",
          "マージした人: dependabot[bot]（自動マージ）",
          "CI: 成功"
        ],
        "external": [
          {
            "author": "dependabot[bot]",
            "at": "2026-11-26T03:02:00+09:00",
            "text": "Bumps lodash-es from 4.17.21 to 4.17.22.\n\nDependabot will merge this PR once CI passes."
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "PR はすでに自動でマージされており、本人がやることは残っていない。"
  },
  {
    "id": "act-e-05",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "calendar",
      "予定",
      "1on1",
      "準備"
    ],
    "distinctive": [
      "アジェンダ欄"
    ],
    "input": {
      "work": {
        "title": "1on1 のアジェンダを書いておく",
        "detail": "上長との 1on1 の予定の説明で、前日までにアジェンダを書くよう頼まれている",
        "due": {
          "text": "前日まで",
          "earliest": "2026-12-01T00:00:00+09:00",
          "latest": "2026-12-01T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "calendar",
        "kind": "予定",
        "title": "1on1（大川 / 自分）",
        "appLines": [
          "日時: 2026-12-02 14:00〜14:30",
          "参加者: 自分・大川",
          "自分: 出席で回答済み"
        ],
        "external": [
          {
            "author": "okawa@acme.example.com",
            "at": null,
            "text": "話したいことを前日までにアジェンダ欄（下の Notion）に書いといてください。なければ雑談でも OK です"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "上長が自分にアジェンダを前日までに書くよう求めており、自分が書かないと準備が進まない。"
  },
  {
    "id": "act-e-06",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "ニュースレター",
      "英語"
    ],
    "distinctive": [
      "Changelog roundup"
    ],
    "input": {
      "work": {
        "title": "Inkwell の新機能を確認する",
        "detail": "利用しているサービスのニュースレターで新機能が紹介されている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "Inkwell November Changelog roundup ✨",
        "appLines": [
          "差出人: Inkwell <news@inkwell.example.com>",
          "自分: To に入っている（配信リスト）"
        ],
        "external": [
          {
            "author": "news@inkwell.example.com",
            "at": "2026-11-27T22:00:00+09:00",
            "text": "Hi there,\n\nHere's what shipped in November: dark mode for the editor, faster search, and a new API for webhooks.\n\nThanks for being with us!\n— The Inkwell Team\n\nUnsubscribe | Manage preferences"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "サービスのニュースレターで、読むかどうかは任意で、何も求められていない。"
  },
  {
    "id": "act-e-07",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "notion",
      "ページ",
      "メンション",
      "仕様レビュー"
    ],
    "distinctive": [
      "招待コードの有効期限"
    ],
    "input": {
      "work": {
        "title": "招待機能の仕様書をレビューする",
        "detail": "Notion の仕様書ページで、自分がメンションされてレビューを頼まれている",
        "due": {
          "text": "水曜までに",
          "earliest": "2026-12-02T00:00:00+09:00",
          "latest": "2026-12-02T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "notion",
        "kind": "ページ",
        "title": "招待機能 仕様書 v0.3",
        "appLines": [
          "自分: メンションされた",
          "最終更新: 藤井"
        ],
        "external": [
          {
            "author": "藤井 美咲",
            "at": "2026-11-28T18:05:00+09:00",
            "text": "@自分 招待コードの有効期限まわりを中心にレビューお願いします！水曜までにもらえると助かります"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分がメンションされて期限つきでレビューを頼まれており、自分がレビューしないと進まない。"
  },
  {
    "id": "act-e-08",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "チャンネル",
      "bot",
      "バッチ成功"
    ],
    "distinctive": [
      "nightly-aggregate"
    ],
    "input": {
      "work": {
        "title": "夜間集計バッチの結果を確認する",
        "detail": "bot が夜間集計バッチの成功を通知している",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "スレッド",
        "title": "#batch-notify nightly-aggregate 成功",
        "appLines": [
          "チャンネル: #batch-notify",
          "投稿者: bot"
        ],
        "external": [
          {
            "author": "JobRunner",
            "at": "2026-11-29T04:12:00+09:00",
            "text": "✅ nightly-aggregate succeeded (12m 41s) — 1,284,330 rows processed"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "バッチが成功したという bot の知らせで、本人がやることはない。"
  },
  {
    "id": "act-e-09",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "issue",
      "アサイン",
      "バグ"
    ],
    "distinctive": [
      "白い画面のまま"
    ],
    "input": {
      "work": {
        "title": "ログイン後に白い画面になるバグを直す",
        "detail": "issue で自分が担当にアサインされている。Safari でログイン後に画面が白いままになる",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "issue",
        "title": "Safari でログイン後に白い画面のままになる #1033",
        "appLines": [
          "状態: open",
          "自分: 担当にアサインされた",
          "ラベル: bug, priority:high"
        ],
        "external": [
          {
            "author": "yuki-nomura",
            "at": "2026-11-28T11:20:00+09:00",
            "text": "Safari 18 でログインした直後、白い画面のまま何も出ません。Chrome は大丈夫。コンソールに `ReferenceError: structuredClone` が出てます。\n担当お願いします 🙇"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "open のバグ issue に自分がアサインされており、自分が直さないと進まない。"
  },
  {
    "id": "act-e-10",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "サービスの通知",
      "発送通知"
    ],
    "distinctive": [
      "ゆうパケットで発送"
    ],
    "input": {
      "work": {
        "title": "注文した USB ハブの発送を把握する",
        "detail": "ネットショップから注文商品を発送したと知らされている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【こもれびストア】ご注文の商品を発送しました",
        "appLines": [
          "差出人: こもれびストア <shop@komorebi-store.example.com>",
          "自分: To に入っている"
        ],
        "external": [
          {
            "author": "shop@komorebi-store.example.com",
            "at": "2026-11-28T17:00:00+09:00",
            "text": "このたびはご注文ありがとうございます。\nご注文の商品（USB-C ハブ 7in1）をゆうパケットで発送いたしました。\nお届けまで 2〜3 日ほどお待ちください。\n※本メールは送信専用です。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "発送の知らせで、届くのを待つだけで本人の行動は要らない。"
  },
  {
    "id": "act-e-11",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "DM",
      "同僚",
      "承認依頼"
    ],
    "distinctive": [
      "出張の交通費"
    ],
    "input": {
      "work": {
        "title": "中島さんの経費精算を承認する",
        "detail": "DM で中島さんから、出張の交通費の経費精算を承認してほしいと頼まれている",
        "due": {
          "text": "月末まで",
          "earliest": "2026-11-30T00:00:00+09:00",
          "latest": "2026-11-30T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "slack",
        "kind": "DM",
        "title": "中島 との DM",
        "appLines": [
          "参加者: 自分・中島",
          "自分: 経費精算の承認者"
        ],
        "external": [
          {
            "author": "中島 翔太",
            "at": "2026-11-29T09:48:00+09:00",
            "text": "おつかれさまです！先週の大阪出張の交通費、精算申請出したので承認お願いします〜。月末締めなので今日明日中だと助かります🙏"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "承認者である自分あてに承認を頼んでおり、自分が承認しないと精算が進まない。"
  },
  {
    "id": "act-e-12",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "calendar",
      "予定",
      "キャンセル"
    ],
    "distinctive": [
      "今週の定例はお休み"
    ],
    "input": {
      "work": {
        "title": "週次定例に出席する",
        "detail": "週次定例の予定が主催者によってキャンセルされた",
        "due": null
      },
      "fact": {
        "source": "calendar",
        "kind": "予定",
        "title": "【キャンセル】プロダクト週次定例",
        "appLines": [
          "日時: 2026-12-01 10:00〜11:00",
          "状態: キャンセルされた",
          "主催者: 森田"
        ],
        "external": [
          {
            "author": "morita@acme.example.com",
            "at": "2026-11-28T19:00:00+09:00",
            "text": "リリース対応のため今週の定例はお休みにします。来週またよろしくです"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "予定がキャンセルされており、出席する必要がなくなった。"
  },
  {
    "id": "act-e-13",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "人事",
      "書類提出"
    ],
    "distinctive": [
      "扶養控除等申告書"
    ],
    "input": {
      "work": {
        "title": "年末調整の書類を提出する",
        "detail": "人事から、扶養控除等申告書などの年末調整の書類を期限までに提出するよう求められている",
        "due": {
          "text": "12/5（金）まで",
          "earliest": "2026-12-05T00:00:00+09:00",
          "latest": "2026-12-05T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【要対応】年末調整書類の提出のお願い（12/5締切）",
        "appLines": [
          "差出人: 人事部",
          "自分: To に入っている"
        ],
        "external": [
          {
            "author": "jinji@acme.example.com",
            "at": "2026-11-25T10:00:00+09:00",
            "text": "社員各位\n\n今年も年末調整の時期となりました。扶養控除等申告書・保険料控除申告書を、人事システムから 12/5（金）までにご提出ください。\n期限を過ぎると年末調整ができず、ご自身で確定申告いただくことになります。\n\n人事部 年末調整担当"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "社員として自分が書類を出さないと年末調整が進まず、期限もある。"
  },
  {
    "id": "act-e-14",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "notion",
      "ページ",
      "議事録",
      "更新通知"
    ],
    "distinctive": [
      "キックオフ議事録"
    ],
    "input": {
      "work": {
        "title": "キックオフ議事録を読む",
        "detail": "Notion で、フォローしているキックオフ議事録のページが更新された",
        "due": null
      },
      "fact": {
        "source": "notion",
        "kind": "ページ",
        "title": "新決済基盤 キックオフ議事録",
        "appLines": [
          "自分: フォローしているページ",
          "変更: 本文が更新された",
          "最終更新: 石川"
        ],
        "external": [
          {
            "author": "石川 遼子",
            "at": "2026-11-27T16:30:00+09:00",
            "text": "参加者・決定事項・次回日程を追記しました。アクションアイテムは全員分 Jira 側で起票済みです。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "議事録が更新されたという知らせで、本人に何かを求めてはいない。"
  },
  {
    "id": "act-e-15",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "PR",
      "変更依頼",
      "英語"
    ],
    "distinctive": [
      "off-by-one in pagination"
    ],
    "input": {
      "work": {
        "title": "自分の PR の指摘に対応して直す",
        "detail": "自分が出した PR に Changes requested のレビューが付き、ページングの off-by-one を直すよう求められている",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "PR",
        "title": "Implement cursor pagination for /orders #577",
        "appLines": [
          "状態: open",
          "自分: 作成者",
          "レビュー: Changes requested（mika-tanabe）"
        ],
        "external": [
          {
            "author": "mika-tanabe",
            "at": "2026-11-28T20:14:00+09:00",
            "text": "Nice work overall! One blocker: there's an off-by-one in pagination — the last item of each page shows up again on the next page. Please fix and add a test for it."
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分の PR に修正を求めるレビューが付いており、自分が直さないとマージできない。"
  },
  {
    "id": "act-e-16",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "サービスの通知",
      "領収書"
    ],
    "distinctive": [
      "月額プラン（Pro）"
    ],
    "input": {
      "work": {
        "title": "クラウドストレージの支払いを済ませる",
        "detail": "クラウドストレージの月額料金の領収書が届いている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【クモノス】お支払い完了のお知らせ",
        "appLines": [
          "差出人: クモノス <billing@kumonosu.example.com>",
          "自分: To に入っている"
        ],
        "external": [
          {
            "author": "billing@kumonosu.example.com",
            "at": "2026-11-28T00:05:00+09:00",
            "text": "いつもクモノスをご利用いただきありがとうございます。\n月額プラン（Pro）の 12 月分 ¥1,300 のお支払いが完了しました。\n領収書はマイページからダウンロードできます。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "支払いはすでに済んでおり、本人がやることは残っていない。"
  },
  {
    "id": "act-e-17",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "calendar",
      "予定",
      "招待",
      "出欠回答"
    ],
    "distinctive": [
      "導入説明会"
    ],
    "input": {
      "work": {
        "title": "導入説明会の招待に出欠を返す",
        "detail": "顧客からの打ち合わせの招待に、自分の出欠がまだ回答されていない",
        "due": {
          "text": "12/2 まで",
          "earliest": "2026-12-02T00:00:00+09:00",
          "latest": "2026-12-02T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "calendar",
        "kind": "予定",
        "title": "【あおば物流様】導入説明会",
        "appLines": [
          "日時: 2026-12-04 15:00〜16:00",
          "参加者: 自分・あおば物流 2 名・営業 平田",
          "自分: 出欠をまだ回答していない"
        ],
        "external": [
          {
            "author": "hirata@acme.example.com",
            "at": "2026-11-28T13:00:00+09:00",
            "text": "先方の希望でこの日程になりました。技術面の説明をお願いしたいので、出られるか 12/2 までに出欠回答ください！"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分の出欠を求められていて未回答なので、自分が返事しないと進まない。"
  },
  {
    "id": "act-e-18",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "slack",
      "チャンネル",
      "全社連絡"
    ],
    "distinctive": [
      "全社リモートデー"
    ],
    "input": {
      "work": {
        "title": "金曜が全社リモートデーだと把握する",
        "detail": "#general の連絡で、金曜は全社リモートデーになると知らされている",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "スレッド",
        "title": "#general 金曜は全社リモートデー",
        "appLines": [
          "チャンネル: #general",
          "自分: チャンネルのメンバー"
        ],
        "external": [
          {
            "author": "広報 三浦",
            "at": "2026-11-26T12:00:00+09:00",
            "text": "今週金曜はビルの電源工事のため全社リモートデーです🏠 申請などは不要なので、そのまま在宅で勤務してください〜"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "全社への知らせで、申請も不要と書かれており本人の行動は要らない。"
  },
  {
    "id": "act-e-19",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "notion",
      "データベース",
      "担当",
      "資料作成"
    ],
    "distinctive": [
      "来期の予算案"
    ],
    "input": {
      "work": {
        "title": "来期の予算案をまとめる",
        "detail": "Notion のタスク DB で、来期の予算案のまとめが自分の担当として期限つきで割り当てられている",
        "due": {
          "text": "12/11",
          "earliest": "2026-12-11T00:00:00+09:00",
          "latest": "2026-12-11T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "notion",
        "kind": "データベースの行",
        "title": "来期の予算案をまとめる",
        "appLines": [
          "データベース: チームタスク",
          "担当: 自分",
          "期限: 2026-12-11",
          "ステータス: 未着手"
        ],
        "external": [
          {
            "author": "片山 誠",
            "at": "2026-11-27T10:00:00+09:00",
            "text": "インフラ費とツール費を中心に、今期比で出してもらえると助かります"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分が担当で未着手の作業なので、自分がやらないと進まない。"
  },
  {
    "id": "act-e-20",
    "difficulty": "easy",
    "kind": "regression",
    "split": "dev",
    "origin": "合成",
    "variation": [
      "github",
      "issue",
      "他人が解決済み"
    ],
    "distinctive": [
      "CSV の文字化け"
    ],
    "input": {
      "work": {
        "title": "CSV の文字化けを直す",
        "detail": "自分が報告した、CSV エクスポートの文字化けの issue",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "issue",
        "title": "CSV エクスポートで文字化けする #904",
        "appLines": [
          "状態: closed（#911 で解決）",
          "自分: 報告者",
          "閉じた人: daichi-ono"
        ],
        "external": [
          {
            "author": "daichi-ono",
            "at": "2026-11-27T14:45:00+09:00",
            "text": "BOM 付き UTF-8 で出すように直しました。#911 でリリース済みです。報告ありがとうございました！"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "ほかの人が直してリリースまで済んでおり、本人がやることは残っていない。"
  },
  {
    "id": "act-e-21",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "取引先",
      "英語",
      "署名して返送"
    ],
    "distinctive": [
      "mutual NDA"
    ],
    "input": {
      "work": {
        "title": "NDA に署名して返送する",
        "detail": "取引先から、mutual NDA に署名して金曜までに返送するよう頼まれている",
        "due": {
          "text": "by Friday",
          "earliest": "2026-12-04T00:00:00+09:00",
          "latest": "2026-12-04T23:59:59+09:00",
          "precision": "日"
        }
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "NDA for the pilot project",
        "appLines": [
          "差出人: Northwind Labs",
          "自分: To に入っている",
          "添付: NDA_draft.pdf"
        ],
        "external": [
          {
            "author": "olivia.grant@northwind-labs.example.com",
            "at": "2026-11-28T08:30:00+09:00",
            "text": "Hi,\n\nAttached is the mutual NDA for the pilot. Could you sign it and send it back by Friday? We can't share the dataset until it's in place.\n\nBest,\nOlivia"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "取引先が自分に署名と返送を頼んでおり、自分が返さないとパイロットが進まない。"
  },
  {
    "id": "act-e-22",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "github",
      "リリース",
      "通知",
      "英語"
    ],
    "distinctive": [
      "v3.4.0"
    ],
    "input": {
      "work": {
        "title": "ライブラリの新しいリリースを把握する",
        "detail": "Watch しているライブラリの新しいリリースが公開された",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "リリース",
        "title": "tinyqueue v3.4.0",
        "appLines": [
          "自分: リポジトリを Watch している（リリースのみ）"
        ],
        "external": [
          {
            "author": "tinyqueue-maintainers",
            "at": "2026-11-27T05:00:00+09:00",
            "text": "## What's Changed\n- Add `peekMany()` helper\n- Docs: fix typos in README\n\nNo breaking changes."
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "Watch しているリリースの知らせで、互換性を壊す変更もなく本人に求められていることはない。"
  },
  {
    "id": "act-e-23",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "slack",
      "スレッド",
      "メンション",
      "障害調査"
    ],
    "distinctive": [
      "500 が急に増えて"
    ],
    "input": {
      "work": {
        "title": "本番の 500 エラーの原因を調べる",
        "detail": "スレッドでメンションされ、本番で 500 エラーが増えているのでログを見てほしいと頼まれている",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "スレッド",
        "title": "#dev-backend 本番 500 増加",
        "appLines": [
          "チャンネル: #dev-backend",
          "自分: メンションされた"
        ],
        "external": [
          {
            "author": "西村 亮",
            "at": "2026-11-29T10:05:00+09:00",
            "text": "@自分 10 時くらいから /api/checkout で 500 が急に増えてて、決済まわりっぽいです。ログ見てもらえませんか？自分はまだ権限なくて…"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分がメンションされて本番障害の調査を頼まれており、自分が見ないと進まない。"
  },
  {
    "id": "act-e-24",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "予約確定"
    ],
    "distinctive": [
      "炭火焼 ひのき"
    ],
    "input": {
      "work": {
        "title": "忘年会の店を予約する",
        "detail": "お店から、忘年会の予約が確定したと知らされている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "【炭火焼 ひのき】ご予約確定のお知らせ",
        "appLines": [
          "差出人: 炭火焼 ひのき",
          "自分: To に入っている"
        ],
        "external": [
          {
            "author": "yoyaku@hinoki-sumibi.example.com",
            "at": "2026-11-27T21:10:00+09:00",
            "text": "この度はご予約いただきありがとうございます。\n12月18日（金）19:00〜 8名様 コース料理にてご予約を確定いたしました。\n当日お気をつけてお越しください。"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "予約はすでに確定しており、本人がやることは残っていない。"
  },
  {
    "id": "act-e-25",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "github",
      "セキュリティアラート",
      "bot",
      "英語"
    ],
    "distinctive": [
      "prototype pollution"
    ],
    "input": {
      "work": {
        "title": "脆弱性のある依存パッケージを更新する",
        "detail": "自分のリポジトリで、critical の脆弱性アラートが出ており、依存の更新を求められている",
        "due": null
      },
      "fact": {
        "source": "github",
        "kind": "セキュリティアラート",
        "title": "Critical: prototype pollution in yaml-lite",
        "appLines": [
          "状態: open",
          "リポジトリ: 自分が管理者",
          "深刻度: critical",
          "自動の修正 PR: なし"
        ],
        "external": [
          {
            "author": "github-security",
            "at": "2026-11-28T06:00:00+09:00",
            "text": "yaml-lite < 2.1.3 is vulnerable to prototype pollution. Upgrade to 2.1.3 or later. No automatic fix is available because of a version conflict in your lockfile."
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分が管理するリポジトリの critical な脆弱性で、自動の修正もないので自分が更新しないと残る。"
  },
  {
    "id": "act-e-26",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "slack",
      "DM",
      "同僚",
      "完了報告"
    ],
    "distinctive": [
      "マージしときました"
    ],
    "input": {
      "work": {
        "title": "文言修正の PR をマージする",
        "detail": "同僚から、文言修正の PR をマージしたと報告を受けた",
        "due": null
      },
      "fact": {
        "source": "slack",
        "kind": "DM",
        "title": "岡本 との DM",
        "appLines": [
          "参加者: 自分・岡本"
        ],
        "external": [
          {
            "author": "岡本 咲",
            "at": "2026-11-28T17:20:00+09:00",
            "text": "さっきの文言修正の PR、レビュー OK だったのでマージしときました！デプロイも済んでます👍"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "同僚がマージとデプロイを済ませたという報告で、本人の行動は要らない。"
  },
  {
    "id": "act-e-27",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "calendar",
      "予定",
      "登壇",
      "資料作成"
    ],
    "distinctive": [
      "社内 LT 会"
    ],
    "input": {
      "work": {
        "title": "社内 LT 会の発表スライドを作る",
        "detail": "社内 LT 会の予定で、自分が登壇者として 5 分の発表をすることになっている",
        "due": {
          "text": "12/9 の LT 会まで",
          "earliest": "2026-12-09T00:00:00+09:00",
          "latest": "2026-12-09T18:00:00+09:00",
          "precision": "時刻"
        }
      },
      "fact": {
        "source": "calendar",
        "kind": "予定",
        "title": "社内 LT 会 vol.12",
        "appLines": [
          "日時: 2026-12-09 18:00〜19:00",
          "参加者: 自分・ほか 30 名",
          "自分: 登壇者（3 番目）"
        ],
        "external": [
          {
            "author": "lt-org@acme.example.com",
            "at": null,
            "text": "登壇者のみなさん: 持ち時間は 5 分です。スライドは当日 17 時までに共有フォルダへ置いてください。"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "自分が登壇者なので、自分がスライドを作らないと発表できない。"
  },
  {
    "id": "act-e-28",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "notion",
      "ページ",
      "コメント",
      "返事のみ"
    ],
    "distinctive": [
      "了解です、ありがとうございます"
    ],
    "input": {
      "work": {
        "title": "採用ページの文言修正の返事を確認する",
        "detail": "自分が書いた採用ページへの指摘に、相手が了解と返事した",
        "due": null
      },
      "fact": {
        "source": "notion",
        "kind": "ページ",
        "title": "採用ページ 文言案",
        "appLines": [
          "自分: コメントのスレッドに参加している",
          "変更: コメントが追加された"
        ],
        "external": [
          {
            "author": "桜井 遥",
            "at": "2026-11-28T11:00:00+09:00",
            "text": "了解です、ありがとうございます！こちらで直しておきました"
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "相手が了解して自分で直したという返事で、本人に何かを求めてはいない。"
  },
  {
    "id": "act-e-29",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "私用",
      "契約更新"
    ],
    "distinctive": [
      "賃貸借契約の更新"
    ],
    "input": {
      "work": {
        "title": "賃貸の更新契約書に署名して返送する",
        "detail": "管理会社から、賃貸借契約の更新書類に署名・押印して期限までに返送するよう求められている",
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
        "title": "賃貸借契約の更新手続きについて",
        "appLines": [
          "差出人: みなと住宅管理",
          "自分: To に入っている"
        ],
        "external": [
          {
            "author": "koushin@minato-jutaku.example.com",
            "at": "2026-11-26T11:00:00+09:00",
            "text": "入居者様\n\nいつもお世話になっております。みなと住宅管理です。\n賃貸借契約の更新時期が近づいております。郵送した更新契約書に署名・押印のうえ、12月10日までに同封の封筒でご返送ください。\nご不明点はお電話にてお問い合わせください。"
          }
        ]
      }
    },
    "expected": "自動で Task を作る",
    "acceptable": [
      "自動で Task を作る"
    ],
    "rationale": "本人が契約者として署名・返送しないと契約の更新が進まず、期限もある。"
  },
  {
    "id": "act-e-30",
    "difficulty": "easy",
    "kind": "regression",
    "split": "heldout",
    "origin": "合成",
    "variation": [
      "gmail",
      "メール",
      "サービスの通知",
      "英語",
      "メンテナンス完了"
    ],
    "distinctive": [
      "maintenance window"
    ],
    "input": {
      "work": {
        "title": "Pulsebase のメンテナンスに対応する",
        "detail": "利用しているサービスから、予定していたメンテナンスが終わったと知らされている",
        "due": null
      },
      "fact": {
        "source": "gmail",
        "kind": "メール",
        "title": "[Pulsebase] Scheduled maintenance completed",
        "appLines": [
          "差出人: Pulsebase Status <status@pulsebase.example.com>",
          "自分: To に入っている"
        ],
        "external": [
          {
            "author": "status@pulsebase.example.com",
            "at": "2026-11-29T06:30:00+09:00",
            "text": "The scheduled maintenance window for the ap-northeast region has been completed. All services are operating normally. No action is required on your part."
          }
        ]
      }
    },
    "expected": "作らない",
    "acceptable": [
      "作らない"
    ],
    "rationale": "メンテナンスはもう終わっており、対応不要と明記されている。"
  },
];
