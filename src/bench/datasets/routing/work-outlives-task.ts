import type { PlanLine, TaskMaterial, Work } from "../../../llm/shared/materials.js";
import type { DueDate } from "../../../llm/shared/vocabulary.js";
import type { BenchCase } from "../../dataset.js";

type Input = { readonly work: Work; readonly task: TaskMaterial };
type Label = "計画に足す" | "新しい Task の候補にする";

const onDay = (text: string, date: string): DueDate => ({
  text,
  earliest: `${date}T00:00:00+09:00`,
  latest: `${date}T23:59:59+09:00`,
  precision: "日",
});

const line = (title: string, opts: Partial<Omit<PlanLine, "title">> = {}): PlanLine => ({
  title,
  status: "まだ",
  completes: false,
  effort: null,
  due: null,
  depth: 0,
  ...opts,
});
const finish = (title: string, opts: Partial<Omit<PlanLine, "title" | "completes">> = {}): PlanLine => line(title, { ...opts, completes: true });

const task = (t: Pick<TaskMaterial, "id" | "title" | "brief" | "plan" | "facts"> & Partial<TaskMaterial>): TaskMaterial => ({
  status: "やること",
  completion: "まだ",
  due: null,
  blocksOthers: false,
  ...t,
});

const fact = (id: string, source: string, kind: string, title: string) => ({ id, source, kind, title });

const easy = (
  n: number,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
): BenchCase<Input> => ({
  id: `out-e-${String(n).padStart(2, "0")}`,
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

export const workOutlivesTaskCases: ReadonlyArray<BenchCase<Input>> = [
  easy(
    1,
    "計画に足す",
    ["github", "PR", "レビュー指摘", "同僚"],
    ["正しい形式で入力してください"],
    {
      work: {
        title: "メールアドレス欄のエラー文言を直す",
        detail: "PR #412 のレビューで小林さんから「形式エラーの文言、『正しい形式で入力してください』に揃えてもらえると」とコメントがついた",
        due: null,
      },
      task: task({
        id: "task-login-validation",
        title: "ログイン画面のバリデーション改修 PR をマージする",
        brief: "実装は出して、レビュー待ち。指摘が来たら直してマージ",
        plan: [line("バリデーションを実装して PR を出す", { status: "済んだ" }), line("レビューの指摘に対応する"), finish("PR をマージする")],
        facts: [fact("gh-pr-412", "github", "PR", "ログインフォームのバリデーションを改修")],
      }),
    },
    "PR のレビュー指摘への対応で、PR をマージすれば一緒に要らなくなる Task の中の一手順だから。",
  ),
  easy(
    2,
    "新しい Task の候補にする",
    ["gmail", "メール", "総務", "別の届け出"],
    ["住所変更届"],
    {
      work: {
        title: "引っ越しに伴う住所変更届を出す",
        detail: "年末調整の件の返信で、総務の中島さんから「あと来月お引っ越しですよね？住所変更届も別で出しておいてください〜」",
        due: onDay("12/25 まで", "2026-12-25"),
      },
      task: task({
        id: "task-nencho",
        title: "年末調整の書類を総務に出す",
        brief: "保険料控除の証明書はそろった。申告書に書いて出すだけ",
        due: onDay("12/5", "2026-12-05"),
        plan: [line("控除証明書を集める", { status: "済んだ" }), line("申告書を書く", { effort: "normal" }), finish("総務に書類を提出する")],
        facts: [fact("gm-nencho", "gmail", "メール", "【総務】年末調整書類の提出のお願い")],
      }),
    },
    "住所変更届は年末調整の書類を出しても済まない別の届け出なので、Task が終わってもやる必要が残るから。",
  ),
  easy(
    3,
    "計画に足す",
    ["slack", "スレッド", "インフラ作業の手順", "口語"],
    ["スナップショット取っといて"],
    {
      work: {
        title: "移行前にステージング DB のスナップショットを取る",
        detail: "#infra のスレッドで森さん「上げる前に一応スナップショット取っといてね、戻せるように」",
        due: null,
      },
      task: task({
        id: "task-stg-pg16",
        title: "ステージング DB を PostgreSQL 16 に上げる",
        brief: "手順書は書いた。今週中に作業する",
        plan: [line("手順書を書く", { status: "済んだ" }), line("アップグレードを実行する", { effort: "normal" }), finish("アプリの疎通を確認する")],
        facts: [fact("sl-infra-pg16", "slack", "スレッド", "#infra stg の PG16 化")],
      }),
    },
    "アップグレード作業の前段の手順で、アップグレードが終われば一緒に要らなくなるから。",
  ),
  easy(
    4,
    "新しい Task の候補にする",
    ["calendar", "予定", "別イベント", "来月"],
    ["キックオフ合宿", "宿の候補"],
    {
      work: {
        title: "1 月のキックオフ合宿の宿の候補を出す",
        detail: "カレンダーの招待「1/22-23 キックオフ合宿（幹事: 自分・西村）」の説明欄に「宿の候補を 12 月中に 3 つほど」",
        due: onDay("12 月中", "2026-12-31"),
      },
      task: task({
        id: "task-bonenkai",
        title: "12/10 のチーム忘年会の店を予約する",
        brief: "人数は 14 人で確定。候補の 2 店に空きを聞いている",
        due: onDay("12/3", "2026-12-03"),
        plan: [line("参加人数を確定する", { status: "済んだ" }), finish("店を予約する")],
        facts: [fact("cal-bonenkai", "calendar", "予定", "チーム忘年会")],
      }),
    },
    "1 月の合宿は 12 月の忘年会とは別のイベントで、忘年会の店を予約しても宿の準備は残るから。",
  ),
  easy(
    5,
    "計画に足す",
    ["notion", "ページ", "コメント", "英語"],
    ["local env setup", "docker compose up"],
    {
      work: {
        title: "Add a local env setup section to the onboarding guide",
        detail: "Dana commented on the draft page: \"Can we get a short section on local env setup? New folks always get stuck before docker compose up.\"",
        due: null,
      },
      task: task({
        id: "task-onboarding-guide",
        title: "Write the onboarding guide for new backend hires",
        brief: "Draft is about 70% done. Collecting feedback before publishing.",
        plan: [line("Write the first draft", { status: "済んだ" }), line("Address feedback on the draft"), finish("Publish the guide to the team space")],
        facts: [fact("nt-onboarding", "notion", "ページ", "Backend onboarding guide (draft)")],
      }),
    },
    "ガイドの下書きへのフィードバックで、ガイドを公開すれば一緒に要らなくなる中の一手順だから。",
  ),
  easy(
    6,
    "新しい Task の候補にする",
    ["github", "issue", "bot", "英語", "別の作業"],
    ["payments-sdk v5"],
    {
      work: {
        title: "Upgrade payments-sdk to v5 before v4 is deprecated",
        detail: "An issue opened by deps-bot: \"payments-sdk v4 reaches end of support on 2027-03-31. Please migrate to payments-sdk v5.\"",
        due: onDay("2027-03-31", "2027-03-31"),
      },
      task: task({
        id: "task-flaky-checkout",
        title: "Fix the flaky checkout e2e test",
        brief: "Suspect a race in the cart fixture. Adding retries is not the fix.",
        plan: [line("Reproduce the flake locally", { status: "済んだ" }), line("Fix the race in the cart fixture"), finish("Merge the fix and see CI green")],
        facts: [fact("gh-issue-301", "github", "issue", "checkout e2e fails intermittently")],
      }),
    },
    "SDK の更新は e2e テストの修正とは別の作業で、テストを直しても残るから。",
  ),
  easy(
    7,
    "計画に足す",
    ["gmail", "メール", "顧客", "見積書の修正"],
    ["購買部", "宛名"],
    {
      work: {
        title: "見積書の宛名を購買部あてに直す",
        detail: "acme の田村様から「お見積書の宛名ですが、『株式会社アクメ 購買部 御中』でお願いできますでしょうか」",
        due: null,
      },
      task: task({
        id: "task-acme-quote",
        title: "acme 社に保守費用の見積書を送る",
        brief: "金額は上長の確認が取れた。体裁を整えて送るだけ",
        due: onDay("12/2", "2026-12-02"),
        plan: [line("金額を上長に確認する", { status: "済んだ" }), line("見積書を作る", { effort: "easy" }), finish("見積書を送る")],
        facts: [fact("gm-acme-quote", "gmail", "メール", "Re: 保守費用のお見積りについて")],
      }),
    },
    "送る前の見積書を直す作業で、見積書を送れば一緒に要らなくなるから。",
  ),
  easy(
    8,
    "新しい Task の候補にする",
    ["gmail", "メール", "顧客", "来期の契約"],
    ["来期の保守契約"],
    {
      work: {
        title: "来期の保守契約の見積もりを出す",
        detail: "架空商事の大野様から「納品ありがとうございます。それとは別に、来期の保守契約のお見積りを 2 月末までにいただけますか」",
        due: onDay("2 月末", "2027-02-26"),
      },
      task: task({
        id: "task-kaku-delivery",
        title: "架空商事のサイト改修を納品する",
        brief: "本番反映済み。先方の検収待ち",
        status: "完了待ち",
        plan: [line("本番に反映する", { status: "済んだ" }), finish("先方の検収を受ける")],
        facts: [fact("gm-kaku-delivery", "gmail", "メール", "サイト改修 納品のご連絡")],
      }),
    },
    "来期の保守契約の見積もりは今回の納品とは別の用件で、検収が済んでも残るから。",
  ),
  easy(
    9,
    "計画に足す",
    ["calendar", "予定", "通知", "会議の準備"],
    ["会議室が設定されていません"],
    {
      work: {
        title: "設計レビュー会の会議室を取る",
        detail: "カレンダーの通知「12/3（木）設計レビュー: 会議室が設定されていません」",
        due: onDay("12/3", "2026-12-03"),
      },
      task: task({
        id: "task-design-review",
        title: "12/3 の設計レビュー会を開く",
        brief: "資料は共有済み。参加者 6 人",
        due: onDay("12/3", "2026-12-03"),
        plan: [line("資料を共有する", { status: "済んだ" }), finish("レビュー会を開いて結論を残す")],
        facts: [fact("cal-design-review", "calendar", "予定", "設計レビュー（検索 API）")],
      }),
    },
    "レビュー会を開くための準備の一つで、会を開けば一緒に要らなくなるから。",
  ),
  easy(
    10,
    "新しい Task の候補にする",
    ["slack", "メッセージ", "上長", "予算"],
    ["出張予定"],
    {
      work: {
        title: "来年度の予算シートに自分の出張予定を書く",
        detail: "#dev-leads で部長の松本さん「来年度予算、各自の出張予定をシートに入れといて。年内で」",
        due: onDay("年内", "2026-12-28"),
      },
      task: task({
        id: "task-git-training",
        title: "新卒研修の Git 入門の講師をする",
        brief: "スライドは 8 割。演習用リポジトリを用意する",
        due: onDay("12/8", "2026-12-08"),
        plan: [line("スライドを作る", { status: "済んだ" }), line("演習用リポジトリを用意する"), finish("研修を実施する")],
        facts: [fact("sl-training", "slack", "スレッド", "#new-grad-training Git 入門の担当")],
      }),
    },
    "予算シートへの記入は研修とは関係のない別の用件で、研修を終えても残るから。",
  ),
  easy(
    11,
    "計画に足す",
    ["github", "PR", "CI", "bot"],
    ["no-unused-vars"],
    {
      work: {
        title: "CI の lint エラーを直す",
        detail: "GitHub Actions: lint が失敗。src/server/auth.ts で no-unused-vars が 2 件",
        due: null,
      },
      task: task({
        id: "task-vuln-bump",
        title: "jsonwebtoken の脆弱性対応 PR をマージする",
        brief: "バージョンを上げた PR を出した。CI を通してマージ",
        plan: [line("バージョンを上げて PR を出す", { status: "済んだ" }), line("CI を通す"), finish("PR をマージする")],
        facts: [fact("gh-pr-530", "github", "PR", "chore: bump jsonwebtoken")],
      }),
    },
    "PR の CI を通すための修正で、PR をマージすれば一緒に要らなくなるから。",
  ),
  easy(
    12,
    "新しい Task の候補にする",
    ["notion", "ページ", "社内イベント", "別の発表"],
    ["LT 会", "発表テーマ"],
    {
      work: {
        title: "2 月の社内 LT 会の発表テーマを登録する",
        detail: "Notion の「2 月 LT 会 エントリー」ページで、運営の石井さんがメンション「@自分 テーマだけ先に書いてもらえると助かります！」",
        due: onDay("1/15", "2027-01-15"),
      },
      task: task({
        id: "task-effect-blog",
        title: "技術ブログ「Effect 入門」を公開する",
        brief: "本文は書けた。レビューをもらって公開",
        plan: [line("本文を書く", { status: "済んだ" }), line("レビューをもらう"), finish("ブログを公開する")],
        facts: [fact("nt-blog", "notion", "ページ", "ブログ下書き: Effect 入門")],
      }),
    },
    "LT 会の発表はブログ公開とは別のイベントの準備で、ブログを公開しても残るから。",
  ),
  easy(
    13,
    "計画に足す",
    ["slack", "スレッド", "QA", "英語"],
    ["Shift_JIS"],
    {
      work: {
        title: "Fix CSV export so Excel opens it without garbled text",
        detail: "QA in #release-csv: \"exported file shows mojibake in Excel on Windows, looks like it needs Shift_JIS or a BOM\"",
        due: null,
      },
      task: task({
        id: "task-csv-export",
        title: "Ship the CSV export feature",
        brief: "In QA on staging. Release planned for next week.",
        plan: [line("Implement export", { status: "済んだ" }), line("Fix issues found in QA"), finish("Release to production")],
        facts: [fact("sl-release-csv", "slack", "スレッド", "#release-csv QA feedback")],
      }),
    },
    "リリース前の QA で見つかった不具合の修正で、リリースすれば一緒に要らなくなる手順だから。",
  ),
  easy(
    14,
    "新しい Task の候補にする",
    ["gmail", "メール", "サービスの通知", "契約更新"],
    ["自動更新", "お支払い方法"],
    {
      work: {
        title: "レンタルサーバーの年間契約の支払い方法を確認する",
        detail: "サーバー会社からの通知「ご契約は 2027/02/14 に自動更新されます。登録のクレジットカードの有効期限が切れています。お支払い方法をご確認ください」",
        due: onDay("2/14", "2027-02-14"),
      },
      task: task({
        id: "task-dns-switch",
        title: "example-shop.jp の DNS を新しいサーバーに切り替える",
        brief: "TTL を短くした。週末に切り替える",
        plan: [line("TTL を短くする", { status: "済んだ" }), line("レコードを切り替える"), finish("新サーバーで表示されるのを確かめる")],
        facts: [fact("gm-dns", "gmail", "メール", "DNS 設定変更のご案内")],
      }),
    },
    "契約の支払い方法の確認は DNS の切り替えとは別の用件で、切り替えが終わっても残るから。",
  ),
  easy(
    15,
    "計画に足す",
    ["gmail", "メール", "業者", "私用", "日程調整"],
    ["開通工事"],
    {
      work: {
        title: "開通工事の希望日を 3 つ業者に返す",
        detail: "回線業者から「開通工事の日程調整のため、ご希望日を第 3 希望までご返信ください」",
        due: onDay("12/4", "2026-12-04"),
      },
      task: task({
        id: "task-internet",
        title: "引っ越し先のネット回線を開通させる",
        brief: "申し込みは済んだ。工事日を決める",
        plan: [line("回線を申し込む", { status: "済んだ" }), line("工事日を決める"), finish("回線が使えるのを確かめる")],
        facts: [fact("gm-internet", "gmail", "メール", "【お申し込み受付】光回線")],
      }),
    },
    "開通のための日程調整で、回線が開通すれば一緒に要らなくなる中の一手順だから。",
  ),
  easy(
    16,
    "新しい Task の候補にする",
    ["calendar", "予定", "英語", "出張"],
    ["Fukuoka offsite"],
    {
      work: {
        title: "Book flights for the Fukuoka offsite in January",
        detail: "Calendar invite \"Fukuoka offsite (Jan 19-21)\" from Priya: \"Please book your own flights by Dec 20 and submit them to travel.\"",
        due: onDay("Dec 20", "2026-12-20"),
      },
      task: task({
        id: "task-allhands-slides",
        title: "Prepare slides for the Dec 8 all-hands",
        brief: "Outline agreed with the manager. Need charts for Q4 numbers.",
        due: onDay("Dec 8", "2026-12-08"),
        plan: [line("Agree on the outline", { status: "済んだ" }), line("Make the Q4 charts"), finish("Present at the all-hands")],
        facts: [fact("cal-allhands", "calendar", "予定", "All-hands (Dec 8)")],
      }),
    },
    "1 月の出張の手配は 12 月の全体会議の発表とは別件で、発表を終えても残るから。",
  ),
  easy(
    17,
    "計画に足す",
    ["github", "PR", "レビュー指摘", "英語"],
    ["expired sessions"],
    {
      work: {
        title: "Add a test case for expired sessions",
        detail: "Review comment by kenta-dev on PR #77: \"LGTM overall. Could you add a test for expired sessions before we merge?\"",
        due: null,
      },
      task: task({
        id: "task-session-store",
        title: "Migrate auth middleware to the new session store",
        brief: "PR is up and mostly approved.",
        plan: [line("Implement the migration", { status: "済んだ" }), line("Respond to review"), finish("Merge PR #77")],
        facts: [fact("gh-pr-77", "github", "PR", "Move sessions to the new store")],
      }),
    },
    "マージ前に求められたテストの追加で、PR をマージすれば一緒に要らなくなるから。",
  ),
  easy(
    18,
    "新しい Task の候補にする",
    ["slack", "メッセージ", "bot", "社内システム"],
    ["勤怠システム"],
    {
      work: {
        title: "新しい勤怠システムの初期設定をする",
        detail: "#general に総務 bot「1 月から勤怠システムが切り替わります。12/20 までに各自ログインして初期設定をお願いします」",
        due: onDay("12/20", "2026-12-20"),
      },
      task: task({
        id: "task-expense-nov",
        title: "11 月分の経費精算を出す",
        brief: "領収書はそろった。申請を出すだけ",
        due: onDay("12/5", "2026-12-05"),
        plan: [line("領収書を集める", { status: "済んだ" }), finish("精算を申請する")],
        facts: [fact("sl-expense", "slack", "メッセージ", "#keihi 11 月締めのお知らせ")],
      }),
    },
    "勤怠システムの初期設定は経費精算とは別の用件で、精算を出しても残るから。",
  ),
  easy(
    19,
    "計画に足す",
    ["notion", "ページ", "私用", "手続きの書類"],
    ["戸籍謄本"],
    {
      work: {
        title: "パスポート申請用に戸籍謄本を取り寄せる",
        detail: "自分の Notion の「パスポート更新」チェックリストに、家族から「戸籍謄本いるよ、本籍地の役所から郵送で取れる」とコメント",
        due: null,
      },
      task: task({
        id: "task-passport",
        title: "パスポートを更新する",
        brief: "写真は撮った。書類をそろえて申請",
        plan: [line("写真を撮る", { status: "済んだ" }), line("必要な書類をそろえる"), line("申請する"), finish("新しいパスポートを受け取る")],
        facts: [fact("nt-passport", "notion", "ページ", "パスポート更新")],
      }),
    },
    "申請に要る書類をそろえる作業で、パスポートを受け取れば一緒に要らなくなるから。",
  ),
  easy(
    20,
    "新しい Task の候補にする",
    ["github", "issue", "アサイン", "別の不具合"],
    ["ページング"],
    {
      work: {
        title: "検索結果のページングの不具合を直す",
        detail: "issue #95「2 ページ目以降で同じ結果が重複して出る」に、自分がアサインされた",
        due: null,
      },
      task: task({
        id: "task-review-88",
        title: "山田さんの PR #88 をレビューする",
        brief: "差分は小さい。今日中に見る",
        plan: [finish("レビューを返す")],
        facts: [fact("gh-pr-88", "github", "PR", "通知設定画面の追加")],
      }),
    },
    "自分にアサインされた別の不具合で、他人の PR のレビューを返しても残るから。",
  ),
  easy(
    21,
    "新しい Task の候補にする",
    ["gmail", "メール", "サービスの通知", "別イベント"],
    ["CFP"],
    {
      work: {
        title: "5 月のカンファレンスの CFP を出す",
        detail: "運営事務局からのメール「Frontend Kaigi 2027（架空）の CFP 締切は 1/31 です」",
        due: onDay("1/31", "2027-01-31"),
      },
      task: task({
        id: "task-conf-talk",
        title: "12/14 のカンファレンス登壇資料を仕上げる",
        brief: "デモ部分がまだ。リハを 1 回やる",
        due: onDay("12/14", "2026-12-14"),
        plan: [line("デモを作る"), line("リハーサルをする"), finish("登壇する")],
        facts: [fact("gm-conf", "gmail", "メール", "登壇者向けのご案内")],
      }),
    },
    "5 月の別のカンファレンスへの応募で、12 月の登壇を終えても残るから。",
  ),
  easy(
    22,
    "計画に足す",
    ["slack", "スレッド", "障害対応", "口語"],
    ["14:05 のアラート"],
    {
      work: {
        title: "ポストモーテムのタイムラインに最初のアラートを追記する",
        detail: "#incident-1127 で SRE の上田さん「タイムライン、14:05 のアラート発火が抜けてるので足しといてもらえます？」",
        due: null,
      },
      task: task({
        id: "task-postmortem",
        title: "11/27 の本番障害のポストモーテムを書く",
        brief: "下書きを共有した。指摘を反映して確定",
        plan: [line("下書きを書く", { status: "済んだ" }), line("指摘を反映する"), finish("ポストモーテムを全体に共有する")],
        facts: [fact("sl-incident", "slack", "スレッド", "#incident-1127 決済 API のエラー増加")],
      }),
    },
    "ポストモーテムの下書きへの指摘の反映で、共有すれば一緒に要らなくなるから。",
  ),
  easy(
    23,
    "新しい Task の候補にする",
    ["notion", "ページ", "英語", "マネジメント"],
    ["1on1 cadence"],
    {
      work: {
        title: "Set up a 1on1 cadence with the new hire joining in January",
        detail: "HR left a note on the hiring page: \"Taro starts Jan 6. Please set up a recurring 1on1 cadence before his first week.\"",
        due: onDay("Jan 6", "2027-01-06"),
      },
      task: task({
        id: "task-okr-review",
        title: "Review the Q1 OKR draft for my team",
        brief: "Read once. Need to leave comments on KR2.",
        due: onDay("Dec 4", "2026-12-04"),
        plan: [line("Read the draft", { status: "済んだ" }), finish("Submit review comments")],
        facts: [fact("nt-okr", "notion", "ページ", "Q1 OKR draft")],
      }),
    },
    "新しく入る人との 1on1 の設定は OKR のレビューとは別件で、レビューを返しても残るから。",
  ),
  easy(
    24,
    "計画に足す",
    ["calendar", "予定", "顧客", "会議の準備"],
    ["議題を事前に"],
    {
      work: {
        title: "打ち合わせの議題を先方に送る",
        detail: "予定「架空工業さま 定例」の説明欄に先方の佐野様から「議題を事前にいただけると社内で準備できます」",
        due: onDay("12/4", "2026-12-04"),
      },
      task: task({
        id: "task-kakuu-meeting",
        title: "12/5 の架空工業さまとの打ち合わせをする",
        brief: "前回の宿題は片付いた",
        due: onDay("12/5", "2026-12-05"),
        plan: [finish("打ち合わせをして決まったことを残す")],
        facts: [fact("cal-kakuu", "calendar", "予定", "架空工業さま 定例")],
      }),
    },
    "打ち合わせのための事前準備で、打ち合わせを終えれば一緒に要らなくなるから。",
  ),
  easy(
    25,
    "新しい Task の候補にする",
    ["github", "通知", "組織の管理者", "セキュリティ設定"],
    ["two-factor authentication"],
    {
      work: {
        title: "GitHub のアカウントで 2 段階認証を有効にする",
        detail: "GitHub からの通知: \"The example-org organization will require two-factor authentication for all members starting Dec 20.\"",
        due: onDay("12/20", "2026-12-20"),
      },
      task: task({
        id: "task-readme-en",
        title: "README の英訳を出す",
        brief: "半分訳した",
        plan: [line("英訳する"), finish("英訳の PR をマージする")],
        facts: [fact("gh-issue-12", "github", "issue", "Add English README")],
      }),
    },
    "アカウントの 2 段階認証の設定は README の英訳とは別の用件で、英訳を出しても残るから。",
  ),
  easy(
    26,
    "計画に足す",
    ["github", "PR", "リリース", "英語"],
    ["--dry-run flag"],
    {
      work: {
        title: "Write the CHANGELOG entry for the --dry-run flag",
        detail: "Release checklist comment by maintainer: \"Missing CHANGELOG entry for the new --dry-run flag, please add before tagging.\"",
        due: null,
      },
      task: task({
        id: "task-cli-release",
        title: "Release v2.3.0 of the CLI",
        brief: "All PRs merged. Preparing release notes.",
        plan: [line("Update the CHANGELOG"), line("Tag v2.3.0"), finish("Publish v2.3.0 to npm")],
        facts: [fact("gh-pr-140", "github", "PR", "Release v2.3.0")],
      }),
    },
    "タグを打つ前のリリース手順の一つで、リリースすれば一緒に要らなくなるから。",
  ),
  easy(
    27,
    "新しい Task の候補にする",
    ["calendar", "予定", "私用", "健康"],
    ["人間ドック"],
    {
      work: {
        title: "年明けの人間ドックを申し込む",
        detail: "カレンダーのリマインダー「人間ドック 申し込み（健保の補助は 1 月受付分まで）」",
        due: onDay("1 月", "2027-01-31"),
      },
      task: task({
        id: "task-dentist",
        title: "歯の治療を終える",
        brief: "残り 1 回。12/9 に予約あり",
        due: onDay("12/9", "2026-12-09"),
        plan: [line("詰め物を作る", { status: "済んだ" }), finish("最後の通院をする")],
        facts: [fact("cal-dentist", "calendar", "予定", "歯科 12/9 10:30")],
      }),
    },
    "人間ドックの申し込みは歯の治療とは別の用件で、治療が終わっても残るから。",
  ),
  easy(
    28,
    "計画に足す",
    ["notion", "ページ", "採用", "評価の記入"],
    ["コーディング課題の欄"],
    {
      work: {
        title: "評価シートのコーディング課題の欄を埋める",
        detail: "採用担当の河合さんが Notion の評価シートにコメント「コーディング課題の欄だけ空いてます！」",
        due: onDay("12/4", "2026-12-04"),
      },
      task: task({
        id: "task-interview-eval",
        title: "12/2 の面接の評価を出す",
        brief: "面接は終わった。評価シートを書いて提出",
        due: onDay("12/4", "2026-12-04"),
        plan: [line("面接をする", { status: "済んだ" }), line("評価シートを書く"), finish("評価を提出する")],
        facts: [fact("nt-interview", "notion", "ページ", "選考 評価シート（バックエンド）")],
      }),
    },
    "評価シートの書き残しを埋める作業で、評価を提出すれば一緒に要らなくなるから。",
  ),
  easy(
    29,
    "新しい Task の候補にする",
    ["slack", "メッセージ", "英語", "シフト"],
    ["on-call rotation"],
    {
      work: {
        title: "Plan the holiday on-call rotation for Dec 28 - Jan 4",
        detail: "Manager in #team-platform: \"can you put together the holiday on-call rotation? need it by Dec 18\"",
        due: onDay("Dec 18", "2026-12-18"),
      },
      task: task({
        id: "task-staging-deploy",
        title: "Fix the broken staging deploy",
        brief: "Fails at the migration step. Looking into the lock timeout.",
        blocksOthers: true,
        plan: [line("Find the cause of the lock timeout"), finish("Staging deploy succeeds")],
        facts: [fact("sl-staging", "slack", "スレッド", "#team-platform staging deploy failing")],
      }),
    },
    "年末年始のオンコール当番表はステージングのデプロイ修正とは別の用件で、デプロイを直しても残るから。",
  ),
  easy(
    30,
    "計画に足す",
    ["gmail", "メール", "不動産会社", "私用", "書類の不備"],
    ["連帯保証人の署名"],
    {
      work: {
        title: "更新書類に連帯保証人の署名をもらう",
        detail: "管理会社の担当から「更新契約書の連帯保証人の署名欄が空欄でしたので、ご記入のうえご返送ください」",
        due: onDay("12/15", "2026-12-15"),
      },
      task: task({
        id: "task-lease-renewal",
        title: "賃貸契約の更新手続きをする",
        brief: "書類は一度送ったが不備で戻ってきた",
        due: onDay("12/15", "2026-12-15"),
        plan: [line("更新書類を書く", { status: "済んだ" }), finish("更新書類を返送して受理される")],
        facts: [fact("gm-lease", "gmail", "メール", "【更新のご案内】賃貸借契約")],
      }),
    },
    "更新書類の不備を直す作業で、書類が受理されれば一緒に要らなくなるから。",
  ),
];
