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

const medium = (
  n: number,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
): BenchCase<Input> => ({
  id: `out-m-${String(n).padStart(2, "0")}`,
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

export const workOutlivesTaskMediumCases: ReadonlyArray<BenchCase<Input>> = [
  medium(
    1,
    "計画に足す",
    ["gmail", "メール", "依頼が本文の途中", "敬語", "取引先"],
    ["支払サイトを 60 日"],
    {
      work: {
        title: "業務委託契約書ドラフトの第 5 条を直す",
        detail:
          "架空ソリューションズの法務・大野さんからの返信。冒頭は社内確認が済んだ旨のお礼と、押印の段取りの説明が続き、中ほどで「つきましては、第 5 条の支払サイトを 60 日に修正いただけますと幸いです。他の条項は現行案のままで差し支えございません」とある",
        due: null,
      },
      task: task({
        id: "task-outsourcing-contract",
        title: "架空ソリューションズと業務委託契約を結ぶ",
        brief: "ドラフトは送付済み。先方の法務コメントを反映すれば押印に進める",
        due: onDay("12/15", "2026-12-15"),
        plan: [line("契約書ドラフトを送る", { status: "済んだ" }), line("先方のコメントを反映する", { effort: "easy" }), finish("双方の押印を済ませる")],
        facts: [fact("gm-contract-draft", "gmail", "メール", "Re: 業務委託契約書（ドラフト）のご確認")],
      }),
    },
    "支払条件の修正は締結前に契約書へ反映する手順で、押印を済ませれば一緒に要らなくなるから。",
  ),
  medium(
    2,
    "新しい Task の候補にする",
    ["gmail", "メール", "別件が本文の途中", "敬語", "取引先"],
    ["来年度の発注見込み数量"],
    {
      work: {
        title: "来年度の発注見込み数量を取引先に共有する",
        detail:
          "請求書受領のお礼メールの後半に、架空精機の営業・村上さんから「また、別件で恐縮ですが、生産計画の都合上、来年度の発注見込み数量を 1 月中旬までにご共有いただけますでしょうか」",
        due: onDay("1 月中旬", "2027-01-15"),
      },
      task: task({
        id: "task-dec-invoice",
        title: "架空精機に 12 月分の請求書を送る",
        brief: "請求書は作成済みで、先方から受領の連絡も来た。入金の確認待ち",
        plan: [line("請求書を作って送る", { status: "済んだ" }), finish("入金を確認する")],
        facts: [fact("gm-invoice-ack", "gmail", "メール", "Re: 12 月分ご請求書送付の件")],
      }),
    },
    "来年度の発注数量の共有は今月の請求の入金を確認しても済まない別の用件だから。",
  ),
  medium(
    3,
    "計画に足す",
    ["slack", "スレッドの途中", "口語", "PR"],
    ["ロールバック手順も PR の説明に"],
    {
      work: {
        title: "マイグレーション PR の説明にロールバック手順を書く",
        detail:
          "#backend のスレッドの途中で藤井さん「あ、それなら down の migration 書いてないっぽいから、ロールバック手順も PR の説明に書いといて〜。それあればレビュー通すわ」",
        due: null,
      },
      task: task({
        id: "task-orders-index",
        title: "orders テーブルに複合インデックスを張る PR をマージする",
        brief: "PR は出した。レビュー待ち",
        plan: [line("インデックス追加のマイグレーションを書く", { status: "済んだ" }), line("レビューに対応する"), finish("PR をマージする")],
        facts: [fact("sl-backend-index", "slack", "スレッド", "#backend orders の遅いクエリ")],
      }),
    },
    "レビューを通す条件として求められた PR の説明の追記で、マージすれば一緒に要らなくなるから。",
  ),
  medium(
    4,
    "新しい Task の候補にする",
    ["slack", "スレッドの途中", "口語", "別の頼みごと"],
    ["オンコール代わってもらえない"],
    {
      work: {
        title: "12/20 の週のオンコールを代わる",
        detail: "アラート閾値の話のスレッドで、話が一段落したあとに石田さん「ところで全然関係ないんだけど、12/20 の週のオンコール代わってもらえない？法事が入っちゃって🙏」",
        due: onDay("12/20 の週", "2026-12-20"),
      },
      task: task({
        id: "task-alert-threshold",
        title: "API のレイテンシ監視の閾値を見直す",
        brief: "誤検知が多いので p99 ベースに変える案を出した",
        plan: [line("過去 1 か月の誤検知を数える", { status: "済んだ" }), line("新しい閾値の案を出す", { status: "済んだ" }), finish("新しい閾値を監視設定に反映する")],
        facts: [fact("sl-sre-threshold", "slack", "スレッド", "#sre レイテンシアラートが鳴りすぎる件")],
      }),
    },
    "オンコールの交代は閾値を設定に反映しても済まない、別の頼みごとだから。",
  ),
  medium(
    5,
    "計画に足す",
    ["github", "PR", "bot", "英語", "必須チェック"],
    ["coverage dropped to 76.4%"],
    {
      work: {
        title: "Raise test coverage so the required check passes",
        detail: "coverage-bot commented on the PR: \"Coverage dropped to 76.4% (threshold 80%). The required check `coverage/project` is failing.\"",
        due: null,
      },
      task: task({
        id: "task-retry-client",
        title: "HTTP クライアントのリトライ処理の PR をマージする",
        brief: "実装は終わり、CI の必須チェックが 1 つ落ちている",
        plan: [line("リトライ処理を実装する", { status: "済んだ" }), line("CI を通す"), finish("PR をマージする")],
        facts: [fact("gh-pr-1203", "github", "PR", "Add exponential backoff to HttpClient")],
      }),
    },
    "必須チェックを通さないとマージできず、マージすれば一緒に要らなくなる手順だから。",
  ),
  medium(
    6,
    "新しい Task の候補にする",
    ["github", "PR", "メンション", "日本語", "別の不具合"],
    ["ドキュメントサイトのビルド"],
    {
      work: {
        title: "ドキュメントサイトのビルドが Node 22 で落ちるのを直す",
        detail: "Node 22 化の PR に、坂本さんから「@自分 この PR とは別件だけど、ドキュメントサイトのビルドも Node 22 で落ちてるので見てもらえると助かります。こっちは急ぎじゃないです」",
        due: null,
      },
      task: task({
        id: "task-api-node22",
        title: "API サーバーを Node 22 に上げる PR をマージする",
        brief: "テストは全部通った。最終レビュー待ち",
        plan: [line("Node 22 でテストを通す", { status: "済んだ" }), finish("PR をマージする")],
        facts: [fact("gh-pr-node22", "github", "PR", "API サーバーを Node 22 に上げる")],
      }),
    },
    "ドキュメントサイトは別のビルドで、API サーバーの PR をマージしても直らずに残るから。",
  ),
  medium(
    7,
    "計画に足す",
    ["calendar", "予定", "説明欄", "事前準備"],
    ["各自の進捗欄"],
    {
      work: {
        title: "定例のアジェンダの進捗欄を埋める",
        detail: "12/4 の開発定例の招待の説明欄に「前日 18 時までに、アジェンダの各自の進捗欄を記入してください。当日はそれをもとに 1 人 3 分で話してもらいます」",
        due: onDay("12/3 18 時まで", "2026-12-03"),
      },
      task: task({
        id: "task-teireii-report",
        title: "12/4 の開発定例で検索改善の進捗を報告する",
        brief: "数字はダッシュボードから拾える。話す内容をまとめるだけ",
        due: onDay("12/4", "2026-12-04"),
        plan: [line("ダッシュボードから数字を拾う"), finish("定例で報告する", { due: onDay("12/4", "2026-12-04") })],
        facts: [fact("cal-teirei-1204", "calendar", "予定", "開発定例")],
      }),
    },
    "定例で報告するための事前の記入で、報告を終えれば一緒に要らなくなるから。",
  ),
  medium(
    8,
    "新しい Task の候補にする",
    ["calendar", "予定", "全員への知らせ", "研修"],
    ["情報セキュリティ e-learning"],
    {
      work: {
        title: "情報セキュリティ e-learning を受講する",
        detail: "全社会議の招待（参加者: 全社員）の説明欄の末尾に「※ 全社員、年内に情報セキュリティ e-learning の受講をお願いします（未受講者は 1 月にリマインドします）」",
        due: onDay("年内", "2026-12-31"),
      },
      task: task({
        id: "task-allhands-dept",
        title: "12/9 の全社会議で開発部の報告をする",
        brief: "スライドは 5 枚くらい。部長に一度見てもらう",
        plan: [line("スライドを作る", { effort: "normal" }), line("部長に確認してもらう"), finish("全社会議で発表する")],
        facts: [fact("cal-allhands", "calendar", "予定", "12 月全社会議")],
      }),
    },
    "研修の受講は全社会議で発表しても済まない別の義務だから。",
  ),
  medium(
    9,
    "計画に足す",
    ["gmail", "自動メール", "対応が要る通知", "証明書"],
    ["DNS TXT レコード", "検証が完了していません"],
    {
      work: {
        title: "証明書の検証用に DNS の TXT レコードを追加する",
        detail: "証明書の発行サービスからの自動メール「tools.example.dev の証明書の検証が完了していません。72 時間以内に指定の DNS TXT レコードを追加してください。期限を過ぎると申請は取り消されます」",
        due: onDay("72 時間以内", "2026-12-02"),
      },
      task: task({
        id: "task-tools-domain",
        title: "社内ツールを新しいドメインで公開する",
        brief: "アプリは新サーバーで動いている。https で開けるようにするのが残り",
        plan: [line("新サーバーにデプロイする", { status: "済んだ" }), line("証明書を発行する"), finish("https で開けることを確認する")],
        facts: [fact("gm-cert-validate", "gmail", "メール", "[要対応] 証明書の検証が完了していません")],
      }),
    },
    "証明書を発行するための手順で、https で開けることを確かめれば一緒に要らなくなるから。",
  ),
  medium(
    10,
    "新しい Task の候補にする",
    ["gmail", "自動メール", "期限切れ", "支払い"],
    ["カードの有効期限が切れています"],
    {
      work: {
        title: "ホスティングの支払いカードを更新する",
        detail: "ホスティング事業者からの自動メール「ご登録のカードの有効期限が切れています。12/10 までにお支払い方法を更新しないと、サービスが一時停止されます」",
        due: onDay("12/10", "2026-12-10"),
      },
      task: task({
        id: "task-log-retention",
        title: "本番のログ保存期間を 90 日に延ばす",
        brief: "料金の見積もりは出した。設定を変えて確認するだけ",
        plan: [line("保存期間を延ばしたときの料金を見積もる", { status: "済んだ" }), finish("保存期間を 90 日に変えて反映を確認する")],
        facts: [fact("gm-hosting-card", "gmail", "メール", "お支払い方法の更新のお願い")],
      }),
    },
    "支払いカードの更新はログの設定を変えても済まず、サービスを続ける限り別に要るから。",
  ),
  medium(
    11,
    "計画に足す",
    ["notion", "コメント", "英語と日本語の混在", "口語"],
    ["units が抜けてる"],
    {
      work: {
        title: "性能測定レポートの表に単位を書き足す",
        detail: "Notion のレポートの表に Alex さんがコメント「この表、units が抜けてる。ms か s か書いといて〜 otherwise looks good, thanks!」",
        due: null,
      },
      task: task({
        id: "task-perf-report",
        title: "画像変換の性能測定レポートをチームに共有する",
        brief: "測定は終わってページにまとめた。コメントを直したら共有する",
        plan: [line("測定してページにまとめる", { status: "済んだ" }), line("コメントを反映する"), finish("#dev にレポートを共有する")],
        facts: [fact("nt-perf-report", "notion", "ページ", "画像変換 性能測定 2026-11")],
      }),
    },
    "共有前のレポートの手直しで、共有すれば一緒に要らなくなるから。",
  ),
  medium(
    12,
    "新しい Task の候補にする",
    ["notion", "メンション", "別のページ", "口語"],
    ["エンジニア枠の要件"],
    {
      work: {
        title: "来期の採用計画にエンジニア枠の要件を書く",
        detail: "Q4 振り返りページのコメント欄で、マネージャーの吉川さん「@自分 ついでに、来期の採用計画ページのエンジニア枠の要件だけ書いておいてもらえる？年明けの会議で使う」",
        due: onDay("年明けの会議まで", "2027-01-08"),
      },
      task: task({
        id: "task-q4-retro",
        title: "チームの Q4 振り返りページをまとめる",
        brief: "各自の振り返りは集まった。まとめを書いて共有する",
        plan: [line("各自の振り返りを集める", { status: "済んだ" }), finish("まとめを書いてチームに共有する")],
        facts: [fact("nt-q4-retro", "notion", "ページ", "Q4 振り返り")],
      }),
    },
    "採用計画は別のページの別の用件で、振り返りを共有しても残るから。",
  ),
  medium(
    13,
    "計画に足す",
    ["gmail", "CC", "本文で名指し", "敬語"],
    ["技術窓口のご連絡先"],
    {
      work: {
        title: "取引先登録の申請書に技術窓口の連絡先を記入する",
        detail: "先方の経理から部長あて（自分は CC）のメールで「なお、CC の○○様には、申請書の『技術窓口のご連絡先』欄へのご記入をお願いできますでしょうか。こちらが揃い次第、登録を完了いたします」",
        due: null,
      },
      task: task({
        id: "task-vendor-registration",
        title: "架空物産の取引先登録を済ませる",
        brief: "申請書は部長が書いている。登録完了の連絡が来れば終わり",
        plan: [line("申請書を書いて送る"), finish("登録完了の連絡を受ける")],
        facts: [fact("gm-vendor-reg", "gmail", "メール", "お取引先登録申請書のご記入のお願い")],
      }),
    },
    "申請書を揃えるための記入で、登録が完了すれば一緒に要らなくなるから。",
  ),
  medium(
    14,
    "新しい Task の候補にする",
    ["gmail", "CC", "本文で名指し", "敬語", "日程調整"],
    ["年明けの定例会の日程"],
    {
      work: {
        title: "年明けの定例会の日程を調整する",
        detail: "先方の部長から PM あて（自分は CC）の納品のお礼メールの末尾に「なお、CC の○○様には、別途、年明けの定例会の日程調整をお願いできますと幸いです」",
        due: null,
      },
      task: task({
        id: "task-requirements-delivery",
        title: "第 3 フェーズの要件定義書を納品する",
        brief: "納品物は送った。先方の受領確認をもらえば完了",
        plan: [line("要件定義書を送る", { status: "済んだ" }), finish("先方の受領確認をもらう")],
        facts: [fact("gm-phase3-delivery", "gmail", "メール", "Re: 第 3 フェーズ 要件定義書のご送付")],
      }),
    },
    "定例会の日程調整は納品の受領確認をもらっても済まない、次の用件だから。",
  ),
  medium(
    15,
    "計画に足す",
    ["slack", "リマインダー", "ワークフロー", "承認"],
    ["申請 #2231"],
    {
      work: {
        title: "書籍購入補助の申請に上長の承認をもらう",
        detail: "Slackbot のリマインダー「Reminder: 申請 #2231（書籍購入補助）の上長承認がまだです。今月中に承認されないと翌月の精算に回ります」",
        due: onDay("今月中", "2026-11-30"),
      },
      task: task({
        id: "task-book-subsidy",
        title: "技術書の購入補助を申請する",
        brief: "申請フォームは出した。承認されれば経理に回る",
        plan: [line("申請フォームを出す", { status: "済んだ" }), finish("申請の承認を得る")],
        facts: [fact("sl-reminder-2231", "slack", "リマインダー", "申請 #2231 の承認")],
      }),
    },
    "上長の承認はこの申請を通すための手順そのもので、承認を得れば一緒に済むから。",
  ),
  medium(
    16,
    "新しい Task の候補にする",
    ["gmail", "リマインダー", "全員への知らせ", "健康診断"],
    ["未受診の方へ"],
    {
      work: {
        title: "健康診断を受ける",
        detail: "人事からの一斉メール「【リマインド】健康診断の未受診の方へ: 12/20 までに提携クリニックで受診してください。予約は各自でお願いします」",
        due: onDay("12/20", "2026-12-20"),
      },
      task: task({
        id: "task-pc-replace",
        title: "社用 PC を新しい機種に入れ替える",
        brief: "新しい PC は届いた。データを移して古い PC を返す",
        plan: [line("データを移す", { effort: "normal" }), finish("古い PC を情シスに返す")],
        facts: [fact("gm-pc-replace", "gmail", "メール", "PC 入れ替えのご案内"), fact("gm-health-remind", "gmail", "メール", "【リマインド】健康診断")],
      }),
    },
    "健康診断は PC の入れ替えとは関係のない別の用件で、PC を返しても残るから。",
  ),
  medium(
    17,
    "計画に足す",
    ["github", "issue", "英語", "回帰テスト"],
    ["regression test for the leap-year case"],
    {
      work: {
        title: "Add a regression test for the leap-year case",
        detail: "On the issue, Priya wrote: \"The fix looks right. Before we close this, could you add a regression test for the leap-year case? We've broken this twice already.\"",
        due: null,
      },
      task: task({
        id: "task-date-bug",
        title: "Fix the off-by-one in the billing date calculation",
        brief: "Root cause found in the month rollover. Fix is in review.",
        plan: [line("Find the root cause", { status: "済んだ" }), line("Open a PR with the fix", { status: "済んだ" }), finish("Get the fix merged and close the issue")],
        facts: [fact("gh-issue-877", "github", "issue", "Billing date is one day off at month end")],
      }),
    },
    "issue を閉じる前に求められたテストの追加で、修正をマージして issue を閉じれば一緒に要らなくなるから。",
  ),
  medium(
    18,
    "新しい Task の候補にする",
    ["gmail", "英語", "ベンダー", "別件が後半"],
    ["SSO signing certificate"],
    {
      work: {
        title: "Rotate the SSO signing certificate for the design tool",
        detail: "The vendor's renewal confirmation says: \"Your seats have been renewed. Separately, your SSO signing certificate expires on Feb 14 — please upload a new one before then to avoid login failures.\"",
        due: onDay("Feb 14", "2027-02-14"),
      },
      task: task({
        id: "task-design-seats",
        title: "Renew the team's design tool seats",
        brief: "Budget approved. Waiting for the vendor to confirm the renewal.",
        plan: [line("Get budget approval", { status: "済んだ" }), finish("Confirm the renewal with the vendor")],
        facts: [fact("gm-design-renewal", "gmail", "メール", "Your renewal is confirmed")],
      }),
    },
    "証明書の更新はライセンスの更新が終わっても別に要る作業だから。",
  ),
  medium(
    19,
    "計画に足す",
    ["slack", "長いスレッド", "結論が最後", "口語"],
    ["リリースノートは○○さん"],
    {
      work: {
        title: "v1.8 のリリースノートを書く",
        detail:
          "#release の 40 件ほどのスレッド。前半はストア申請の日程の議論で、最後に PM の小川さん「じゃあ 12/8 申請で。リリースノートは○○さん（自分）が書く感じで、申請に添えるので前日までにお願いします」",
        due: onDay("12/7", "2026-12-07"),
      },
      task: task({
        id: "task-release-1-8",
        title: "アプリの v1.8 をストアに出す",
        brief: "機能は揃った。QA が終わったら申請する",
        plan: [line("QA を終える"), line("ストアに申請する", { due: onDay("12/8", "2026-12-08") }), finish("審査を通して公開する")],
        facts: [fact("sl-release-18", "slack", "スレッド", "#release v1.8 のスケジュール")],
      }),
    },
    "申請に添えるリリースノートで、公開まで済めば一緒に要らなくなるから。",
  ),
  medium(
    20,
    "新しい Task の候補にする",
    ["slack", "長いスレッド", "結論が最後", "障害対応"],
    ["接続プールの見直し"],
    {
      work: {
        title: "DB の接続プールの設定を見直す",
        detail: "障害対応のスレッドの最後に、リーダーの中野さん「結論: 今回の対応はエラー率が戻ったら閉じる。根本対策の接続プールの見直しは別でやって、○○さん担当でお願い。来週中に案を」",
        due: onDay("来週中", "2026-12-11"),
      },
      task: task({
        id: "task-stop-502",
        title: "本番の 502 エラーを止める",
        brief: "Pod を増やして一時的に収まっている。様子見",
        blocksOthers: true,
        plan: [line("Pod を増やす", { status: "済んだ" }), finish("エラー率が平常に戻ったのを確認する")],
        facts: [fact("sl-incident-502", "slack", "スレッド", "#incident 本番で 502 多発")],
      }),
    },
    "結論で今回の対応とは別にやると決まった根本対策で、エラー率が戻っても残るから。",
  ),
  medium(
    21,
    "計画に足す",
    ["gmail", "遠回しな依頼", "敬語", "書類の不備"],
    ["ご署名欄の日付"],
    {
      work: {
        title: "雇用契約書の署名欄に日付を書き足して返送し直す",
        detail: "人事の佐々木さんから「ご返送ありがとうございました。恐れ入りますが、ご署名欄の日付のご記入が漏れておりましたので、ご確認いただけますと幸いです」",
        due: null,
      },
      task: task({
        id: "task-employment-contract",
        title: "雇用契約書に署名して人事に返す",
        brief: "署名して郵送した",
        plan: [line("署名する", { status: "済んだ" }), finish("人事に受理してもらう")],
        facts: [fact("gm-contract-hr", "gmail", "メール", "雇用契約書ご返送のお願い")],
      }),
    },
    "書類を受理してもらうための不備の直しで、受理されれば一緒に要らなくなるから。",
  ),
  medium(
    22,
    "新しい Task の候補にする",
    ["slack", "@channel", "全員への知らせ", "休暇"],
    ["休暇予定をカレンダー"],
    {
      work: {
        title: "年末年始の休暇予定をカレンダーに入れる",
        detail: "リリース判定のスレッドに、部長が「@channel 年末年始の休暇予定を 12/10 までにチームカレンダーに登録お願いします」と書き込んだ",
        due: onDay("12/10", "2026-12-10"),
      },
      task: task({
        id: "task-release-judge",
        title: "12/5 のリリース判定会の資料を作る",
        brief: "テスト結果の表はできた。残課題の一覧をまとめる",
        plan: [line("テスト結果をまとめる", { status: "済んだ" }), line("残課題の一覧を作る"), finish("判定会に資料を出す")],
        facts: [fact("sl-release-judge", "slack", "スレッド", "#release-judge 12/5 判定会")],
      }),
    },
    "休暇の登録は全員への別の知らせで、判定会の資料を出しても残るから。",
  ),
  medium(
    23,
    "計画に足す",
    ["calendar", "予定の変更", "持ち物", "顧客デモ"],
    ["HDMI 変換"],
    {
      work: {
        title: "デモ用に HDMI 変換アダプタを用意する",
        detail: "12/11 の顧客デモの予定が更新され、説明欄に「会場が先方 5F 大会議室に変わりました。プロジェクターは HDMI のみのため、HDMI 変換は各自ご持参ください」",
        due: onDay("12/11", "2026-12-11"),
      },
      task: task({
        id: "task-client-demo",
        title: "12/11 に架空ホールディングスで新機能のデモをする",
        brief: "デモの台本はできた。前日にリハーサルする",
        plan: [line("台本を作る", { status: "済んだ" }), line("リハーサルする"), finish("デモをする", { due: onDay("12/11", "2026-12-11") })],
        facts: [fact("cal-client-demo", "calendar", "予定", "新機能デモ @架空ホールディングス")],
      }),
    },
    "デモ当日に要る準備で、デモをすれば一緒に要らなくなるから。",
  ),
  medium(
    24,
    "新しい Task の候補にする",
    ["github", "bot", "英語", "期限切れが近い"],
    ["DEPLOY_TOKEN expires in 7 days"],
    {
      work: {
        title: "Rotate the DEPLOY_TOKEN secret before it expires",
        detail: "github-actions bot on the workflow run: \"Warning: repository secret DEPLOY_TOKEN expires in 7 days. Deployments will fail after expiry.\"",
        due: onDay("in 7 days", "2026-12-06"),
      },
      task: task({
        id: "task-release-workflow",
        title: "リリース用ワークフローのキャッシュ設定を直す PR をマージする",
        brief: "キャッシュが効かずビルドが遅い件。修正は出した",
        plan: [line("修正を出す", { status: "済んだ" }), finish("PR をマージする")],
        facts: [fact("gh-run-release", "github", "workflow run", "release #512")],
      }),
    },
    "トークンの更新はキャッシュ設定の PR をマージしても済まず、デプロイを続ける限り別に要るから。",
  ),
  medium(
    25,
    "計画に足す",
    ["notion", "英語", "承認の条件", "RFC"],
    ["rollout plan section"],
    {
      work: {
        title: "Add a rollout plan section to the rate limiting RFC",
        detail: "Morgan commented on the RFC page: \"I'm happy with the design. Could you add a rollout plan section before we sign off? Mainly how we roll back if partners get throttled.\"",
        due: null,
      },
      task: task({
        id: "task-rfc-rate-limit",
        title: "Get the rate limiting RFC approved",
        brief: "Design questions are settled. Waiting on final sign-off from two reviewers.",
        plan: [line("Write the RFC", { status: "済んだ" }), line("Address reviewer comments"), finish("Get sign-off from both reviewers")],
        facts: [fact("nt-rfc-rl", "notion", "ページ", "RFC: API rate limiting")],
      }),
    },
    "承認の前に求められた RFC の追記で、承認を得れば一緒に要らなくなるから。",
  ),
  medium(
    26,
    "新しい Task の候補にする",
    ["gmail", "管理会社", "別の予定", "敬語"],
    ["消防設備点検"],
    {
      work: {
        title: "12/15 の消防設備点検に在宅する",
        detail: "管理会社の担当・松田さんから「エアコン修理の日程、12/12 午前で手配いたしました。また、別件となりますが 12/15（火）に消防設備点検がございますので、ご在宅をお願いいたします」",
        due: onDay("12/15", "2026-12-15"),
      },
      task: task({
        id: "task-aircon",
        title: "エアコンの修理を管理会社に頼んで直してもらう",
        brief: "修理の日程が 12/12 に決まった",
        plan: [line("管理会社に連絡する", { status: "済んだ" }), finish("修理が済んだのを確認する", { due: onDay("12/12", "2026-12-12") })],
        facts: [fact("gm-aircon", "gmail", "メール", "Re: エアコン故障のご連絡")],
      }),
    },
    "消防設備点検はエアコンの修理が済んでも別にある予定だから。",
  ),
  medium(
    27,
    "計画に足す",
    ["slack", "絵文字だけの返事のあと", "口語", "寄稿"],
    ["写真のキャプション"],
    {
      work: {
        title: "寄稿原稿の写真にキャプションを付ける",
        detail: "原稿を共有したスレッドで、編集担当の野口さんが 👍 を付けたあとに「あ、写真のキャプションだけ足してもらえたら入稿 OK です 🙏」",
        due: null,
      },
      task: task({
        id: "task-guest-post",
        title: "パートナー企業のブログに寄稿する原稿を入稿する",
        brief: "原稿は書き終えて編集担当に見てもらっている",
        plan: [line("原稿を書く", { status: "済んだ" }), finish("原稿を入稿する")],
        facts: [fact("sl-guest-post", "slack", "スレッド", "#partner-blog 寄稿原稿")],
      }),
    },
    "入稿の条件として求められた手直しで、入稿すれば一緒に要らなくなるから。",
  ),
  medium(
    28,
    "新しい Task の候補にする",
    ["gmail", "自動メール", "失効の予告"],
    ["開発者登録が 30 日後に失効"],
    {
      work: {
        title: "アプリストアの開発者登録を更新する",
        detail: "アプリストアの運営からの自動メール「ご登録の開発者アカウントが 30 日後に失効します。失効すると公開中のアプリが検索に表示されなくなります」",
        due: onDay("30 日後", "2026-12-29"),
      },
      task: task({
        id: "task-ios-2-4",
        title: "iOS アプリの 2.4 の審査を通す",
        brief: "審査に出した。リジェクトされたら直して出し直す",
        plan: [line("審査に提出する", { status: "済んだ" }), finish("審査を通過する")],
        facts: [fact("gm-store-review", "gmail", "メール", "審査に提出されました")],
      }),
    },
    "開発者登録の更新は今回の審査が通っても、アプリを公開し続ける限り別に要るから。",
  ),
  medium(
    29,
    "計画に足す",
    ["slack", "英語と日本語の混在", "録画の共有"],
    ["冒頭の雑談部分"],
    {
      work: {
        title: "勉強会の録画の冒頭をカットする",
        detail: "#study-group で Ken さん「録画 share する前に、冒頭の雑談部分だけ cut してもらえる？ちょっと社外秘の話してたので」",
        due: null,
      },
      task: task({
        id: "task-study-recording",
        title: "社内勉強会の録画を共有する",
        brief: "録画ファイルはダウンロード済み",
        plan: [line("録画をダウンロードする", { status: "済んだ" }), finish("#study-group に録画のリンクを共有する")],
        facts: [fact("sl-study-rec", "slack", "スレッド", "#study-group 11/27 勉強会")],
      }),
    },
    "共有前に要る録画の編集で、共有すれば一緒に要らなくなるから。",
  ),
  medium(
    30,
    "新しい Task の候補にする",
    ["calendar", "英語", "定期の作業", "棚卸し"],
    ["quarterly access review"],
    {
      work: {
        title: "Complete the quarterly access review for my team",
        detail: "Calendar invite \"Q4 access review\" description: \"All team leads: please complete the quarterly access review for your team's cloud accounts by Dec 18.\"",
        due: onDay("Dec 18", "2026-12-18"),
      },
      task: task({
        id: "task-newhire-accounts",
        title: "12/1 入社のメンバーのアカウントを発行する",
        brief: "必要なアカウントの一覧はもらった",
        plan: [line("必要なアカウントを洗い出す", { status: "済んだ" }), finish("全アカウントを発行して本人に渡す")],
        facts: [fact("cal-access-review", "calendar", "予定", "Q4 access review"), fact("gm-newhire", "gmail", "メール", "新メンバー入社のご連絡")],
      }),
    },
    "四半期のアクセス棚卸しは新メンバーのアカウントを発行しても済まない別の作業だから。",
  ),
];
