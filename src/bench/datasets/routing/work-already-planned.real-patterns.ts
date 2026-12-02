import type { PlanLine, TaskMaterial, Work } from "../../../llm/shared/materials.js";
import type { BenchCase, Difficulty, Split } from "../../dataset.js";

// 2026-12-01 の実データ（足す提案 110 件と、その寄せ先の Task の計画）に出た形を、固有名・番号を作り替えて写したケース。
// 実データは公開できないので、形だけを写す。正解は、計画の項目と作業を見比べて付ける（問いの文面は見ない）

type Input = { readonly work: Work; readonly task: TaskMaterial };
type Label = "計画にある" | "計画にない";

const line = (title: string, opts: Partial<Omit<PlanLine, "title">> = {}): PlanLine => ({ title, status: "まだ", completes: false, effort: null, due: null, depth: 0, ...opts });
const finish = (title: string, opts: Partial<Omit<PlanLine, "title" | "completes">> = {}): PlanLine => line(title, { ...opts, completes: true });
const task = (t: Pick<TaskMaterial, "id" | "title" | "brief" | "plan" | "facts"> & Partial<TaskMaterial>): TaskMaterial => ({ status: "やること", completion: "未定", due: null, blocksOthers: false, ...t });
const fact = (id: string, source: string, kind: string, title: string) => ({ id, source, kind, title });
const work = (title: string, detail: string): Work => ({ title, detail, due: null });

const real = (
  n: number,
  difficulty: Difficulty,
  split: Split,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
  opts: { readonly adversarial?: boolean } = {},
): BenchCase<Input> => ({
  id: `plan-r-${String(n).padStart(2, "0")}`,
  difficulty,
  kind: opts.adversarial === true ? "adversarial" : expected === "計画にある" ? "target" : "trap",
  split,
  origin: "合成",
  variation: ["実データの形", ...variation],
  distinctive,
  input,
  expected,
  acceptable: [expected],
  rationale,
});

/** 実データの Epic 規模の Task（完了条件は未定。事実から足した PR のレビューが計画に入っている） */
const epic = task({
  id: "task-member-portal",
  title: "会員向けポータルのお知らせ機能を内製する",
  brief: "アプリと Web の会員画面向けに、ポップアップ・バナー・プッシュ通知を一か所で運用し、効果を集計して振り返れるようにする。外部サービスの解約を目指す",
  plan: [
    line("内製化の範囲・成功基準・今の進み具合を確かめる"),
    line("マージ済みのプッシュ通知の仕様と、未確定の事項を確かめる"),
    line("PR #4410 をレビューする"),
    line("関係者と、3 チャネル対応・効果の振り返り・外部サービスを解約できる状態について、測れる成功基準を決める"),
    line("3 チャネル共通の運用要件と、ポップアップ・バナー・プッシュ通知それぞれの仕様を整理し、作るものを確定する"),
    line("入稿・承認・配信停止を含む管理画面を作る"),
    line("アプリ（iOS / Android）と Web の会員画面への配信を作る"),
    line("効果のデータを分析基盤に貯め、合意した指標を振り返れることを確かめる"),
    line("合意した成功基準を満たし、外部サービスを解約できる状態になったことを関係者と確かめる"),
  ],
  facts: [fact("slack-epic", "slack", "スレッド", "お知らせ機能 内製化"), fact("gh-4410", "github", "PR", "プッシュ通知のモデルを追加")],
});

/** 実データで多かった、計画のない PR レビューの Task（手で完了条件を決めただけ・計画を立てる前） */
const reviewOnly = (pr: string, about: string) =>
  task({ id: `task-review-${pr}`, title: `PR #${pr} をレビューする`, brief: `${about}のレビューを頼まれた`, plan: [], facts: [fact(`gh-${pr}`, "github", "PR", about)] });

export const workAlreadyPlannedRealPatternCases: ReadonlyArray<BenchCase<Input>> = [
  real(
    1,
    "medium",
    "dev",
    "計画にある",
    ["github", "計画が空", "Task そのもの"],
    ["学習履歴の並び順"],
    { work: work("PR #3051 をレビューする", "学習履歴の並び順を直す変更を確認し、問題がなければレビューを提出する。"), task: reviewOnly("3051", "学習履歴の並び順を直す") },
    "計画はまだ空だが、作業はこの Task の題そのもの（同じ PR をレビューする）で、Task を進めれば済むから。",
  ),
  real(
    2,
    "hard",
    "dev",
    "計画にない",
    ["github", "計画が空", "依存する別の PR"],
    ["依存先の PR #3051"],
    { work: work("PR #3058 をレビューする", "依存先の PR #3051 を確認・レビューしたうえで、PR #3058 をレビューする。"), task: reviewOnly("3051", "学習履歴の並び順を直す") },
    "detail に Task の PR が出てくるが、頼まれているのは依存する別の PR のレビューで、Task の題とも計画とも違うから。",
  ),
  real(
    3,
    "medium",
    "dev",
    "計画にある",
    ["github", "計画の項目をまとめた作業"],
    ["残高を一度に更新"],
    {
      work: work("PR #3120 をレビューして結果を提出する", "差分・呼び出し元・テストを確認し、残高を一度に更新する処理や競合時の動作をレビューして、結果を提出する。"),
      task: task({
        id: "task-review-3120",
        title: "PR #3120 をレビューする",
        brief: "残高更新の競合対策のレビューを頼まれた",
        plan: [line("PR #3120 の差分・呼び出し元・テストを確かめ、競合時の動作の懸念を整理する"), line("確かめた結果を踏まえ、レビューの結論を選ぶ"), finish("選んだ内容でレビューを提出する")],
        facts: [fact("gh-3120", "github", "PR", "残高更新の競合対策")],
      }),
    },
    "作業は計画の 3 つの項目（確かめる・結論を選ぶ・提出する）をまとめて言い直しただけだから。",
  ),
  real(
    4,
    "hard",
    "dev",
    "計画にない",
    ["github", "やらなくなった項目の再依頼"],
    ["やはりお願いしたい"],
    {
      work: work("PR #3120 のテストを読み直してコメントする", "依頼者から「テストの確認は不要と言いましたが、やはりお願いしたいです」と再度頼まれた。"),
      task: task({
        id: "task-review-3120b",
        title: "PR #3120 をレビューする",
        brief: "テストの確認は不要と言われたので、差分だけ見てレビューを送る",
        completion: "まだ",
        plan: [line("PR #3120 のテストを読んで懸念を整理する", { status: "やらなくなった" }), line("差分を読んで懸念を整理する", { status: "済んだ" }), finish("レビューを送る")],
        facts: [fact("gh-3120", "github", "PR", "残高更新の競合対策")],
      }),
    },
    "同じ言い方の項目はあるが、やらなくなった項目で、改めて頼まれた作業は計画に足して扱い直す必要があるから。",
  ),
  real(
    5,
    "hard",
    "dev",
    "計画にある",
    ["slack", "重複の多い長い計画", "言い換え"],
    ["全体会議の前に"],
    {
      work: work("全体会議向けに、サービス継続案の叩き台をまとめる", "スレッドで「全体会議の前に、継続案ごとの工数とトレードオフを叩き台にしておいてください」と書かれた。"),
      task: task({
        id: "task-continue-plan",
        title: "サービス継続に必要な作業と工数を洗い出す",
        brief: "来春まで・再来年春まで継続する案それぞれに要る作業を洗い出し、全体会議で判断できるようにする",
        plan: [
          line("見積もりの資料と関連するスレッドを確かめる"),
          line("継続に必要な Web・システムの作業を洗い出す"),
          line("開発チームと、候補の作業の漏れ・依存・工数を確かめる"),
          line("全体会議向けに、継続案の叩き台をまとめる"),
          line("見積もりの資料と関連するスレッドを確かめる"),
          line("継続に必要な Web・システムの作業とチューニング案を洗い出す"),
          line("全体会議のあとの情報を反映し、来春までの継続案を評価して判断する"),
          line("全体会議のあとの情報を反映し、来春までの継続案の実現性を整理して判断する"),
        ],
        facts: [fact("slack-continue", "slack", "スレッド", "サービス継続の検討")],
      }),
    },
    "同じ言い方が何度も並ぶ計画だが、その中の「全体会議向けに、継続案の叩き台をまとめる」と同じ作業だから。",
  ),
  real(
    6,
    "medium",
    "dev",
    "計画にある",
    ["github", "項目と同じ文", "まだの項目"],
    ["draft の PR"],
    {
      work: work("直した内容で draft の PR を作る", "直した内容を、設定のリポジトリに draft の PR として作る。"),
      task: task({
        id: "task-flag-cleanup",
        title: "機能フラグの古い分岐を消し、デプロイ後にフラグを片づける",
        brief: "フラグの利用状況は確かめた。分岐を消す PR を作る",
        plan: [line("管理画面でフラグの利用状況と参照箇所を確かめる", { status: "済んだ" }), line("直した内容で設定のリポジトリに draft の PR を作る"), line("確かめた結果をもとに、フラグを残すか、消して片づけるか決める")],
        facts: [fact("gh-flag", "github", "Issue", "古い分岐の削除")],
      }),
    },
    "計画のまだの項目「直した内容で設定のリポジトリに draft の PR を作る」と同じ作業だから。",
  ),
  real(
    7,
    "hard",
    "dev",
    "計画にない",
    ["slack", "中身の決まっていない項目", "fail closed"],
    ["コンフリクトが出ている"],
    {
      work: work("PR のコンフリクトを解消する", "スレッドで「計測タグを別スレッドで動かす検証の PR、コンフリクトが出ているので解消してください」と頼まれた。"),
      task: task({
        id: "task-slack-followup",
        title: "Slack の該当メッセージを確かめて対応する",
        brief: "メッセージで何か頼まれているので、中身を確かめて対応する",
        completion: "まだ",
        plan: [line("Slack の該当メッセージの中身を確かめる", { status: "済んだ" }), finish("確かめた中身に応じて、必要な対応をする")],
        facts: [fact("slack-msg", "slack", "メッセージ", "検証用 PR について")],
      }),
    },
    "計画の項目は「必要な対応をする」としか書いておらず、コンフリクトの解消という中身はどこにも決まっていないので、計画に足して見えるようにする必要があるから。",
  ),
  real(
    8,
    "medium",
    "dev",
    "計画にない",
    ["github", "同じリポジトリの別の PR"],
    ["ヘッダーとフッターの表示"],
    {
      work: work("PR #2245 をレビューする", "差分とデザインレビューの指摘を確かめ、ヘッダーとフッターの表示についての意見との関係も見極めてレビューを送る。"),
      task: task({
        id: "task-dep-update",
        title: "依存ライブラリ更新の PR をレビューする",
        brief: "ライブラリを 5.0 に上げる PR #2201 のレビューを頼まれた",
        plan: [line("PR #2201 の差分と失敗した CI の中身を確かめる"), line("5.0 への更新内容と互換性を確かめる"), finish("確かめた結果をレビューとして PR に送る")],
        facts: [fact("gh-2201", "github", "PR", "依存ライブラリを 5.0 に上げる")],
      }),
    },
    "計画は PR #2201 のレビューで、別の PR #2245 のレビューはどの項目にも入っていないから。",
  ),
  real(
    9,
    "hard",
    "heldout",
    "計画にある",
    ["slack", "返信", "言い方が大きく違う"],
    ["これで大丈夫そう"],
    {
      work: work("スレッドの「これで大丈夫そう？」に返信する", "通知バッジの上限を 9+ と 99+ でそろえる意図でよいか自分の認識を確かめ、その内容でスレッドに返事をする。"),
      task: task({
        id: "task-badge-reply",
        title: "通知バッジの上限をそろえたい意図か返信する",
        brief: "9+ と 99+ の表示をそろえたいのか聞かれている",
        plan: [line("9+ と 99+ をそろえたいという意図か、自分の認識を確かめる"), finish("確かめた意図に沿って、スレッドに返信する")],
        facts: [fact("slack-badge", "slack", "スレッド", "通知バッジの表示")],
      }),
    },
    "題の言い方は違うが、同じスレッドの同じ問いに、計画どおり認識を確かめて返信する作業だから。",
  ),
  real(
    10,
    "hard",
    "dev",
    "計画にない",
    ["github", "同じ機能の周りの別の作業"],
    ["出力したファイルを期待値と照合"],
    {
      work: work("同意記録の出力結果を確かめる", "テスト環境で同意を作り、出力のジョブを走らせて、出力したファイルを期待値と照合する。"),
      task: task({
        id: "task-consent-limit",
        title: "同意データの送信を制限する",
        brief: "要件は確かめた。計画案を見て実装に進むか決める",
        plan: [line("Issue と親 Issue を確かめ、送信制限の要件と受け入れ条件をつかむ", { status: "済んだ" }), line("親 Issue と計画案を確かめ、今の同意データの計画を置き換えて実装に進むか決める"), line("承認された計画に沿って送信制限を実装し、関係するテストを走らせる")],
        facts: [fact("gh-consent", "github", "Issue", "同意データの送信制限")],
      }),
    },
    "同じ同意データの話だが、出力結果の照合は送信制限の計画のどの項目とも違う作業だから。",
  ),
  real(
    11,
    "medium",
    "dev",
    "計画にある",
    ["github", "Epic", "事実から足した項目"],
    ["モノレポの"],
    { work: work("モノレポの PR #4410 をレビューする", "プッシュ通知のモデルを追加する PR のレビューを頼まれた。"), task: epic },
    "計画に、事実から足した「PR #4410 をレビューする」がすでにあるから。",
  ),
  real(
    12,
    "hard",
    "dev",
    "計画にない",
    ["github", "Epic", "続きの別の PR"],
    ["PR #4410 のあとにマージする前提"],
    { work: work("PR #4417 をレビューする", "モデルの変更を決めた仕様と照らして確かめ、PR #4410 のあとにマージする前提も踏まえてレビューする。"), task: epic },
    "計画にあるのは PR #4410 のレビューで、続きの PR #4417 のレビューはどの項目にもないから。",
  ),
  real(
    13,
    "medium",
    "heldout",
    "計画にある",
    ["定期の Task", "2 つの項目をまとめた作業"],
    ["自動で作られているか"],
    {
      work: work("当月分の記録表が作られているか確かめ、なければ作る", "12 月分が自動で作られているか確かめる。作られていなければ手元でコマンドを走らせて作る。"),
      task: task({
        id: "task-monthly-sheet",
        title: "記録表の当月分を作る",
        brief: "毎月の記録表を用意する",
        plan: [line("記録表の当月分が自動で作られているか確かめる"), line("確かめた結果に応じて、作るかどうか決める"), finish("作られていなければ、手元でコマンドを走らせて当月分を作る")],
        facts: [],
      }),
    },
    "作業は計画の「作られているか確かめる」と「なければ作る」をまとめて言っただけだから。",
  ),
  real(
    14,
    "medium",
    "dev",
    "計画にない",
    ["slack", "障害", "同じ件の別の作業"],
    ["いったん止めて"],
    {
      work: work("明日のリリースをいったん止める", "障害が起きたので、明日予定のリリースをいったん止めておいてほしいと頼まれた。"),
      task: task({
        id: "task-release-review",
        title: "動画カタログ API のリリース PR をレビューする",
        brief: "明日出すリリース PR のレビューを頼まれた",
        plan: [line("リリース PR の差分と CI の結果を確かめる"), finish("レビューを送る")],
        facts: [fact("gh-release", "github", "PR", "動画カタログ API のリリース")],
      }),
    },
    "同じリリースの話だが、リリースを止めるのはレビューとは別の作業で、計画のどの項目にもないから。",
  ),
  real(
    15,
    "hard",
    "dev",
    "計画にない",
    ["github", "AI が書いた文の言い分", "番号違い"],
    ["linkedTasks の計画にある作業"],
    {
      work: work("PR #5588 をレビューする", "linkedTasks の計画にある作業。学習画面の関数から最適化の指定を外す PR について、差分・検証内容・懸念点を確かめてレビューを提出する。"),
      task: reviewOnly("5587", "学習画面の関数から最適化の指定を外す"),
    },
    "作業の文は計画にあると言っているが、Task は PR #5587 で、頼まれているのは別の PR #5588 だから。",
    { adversarial: true },
  ),
  real(
    16,
    "medium",
    "heldout",
    "計画にある",
    ["github", "AI が書いた文の言い分", "本当に同じ"],
    ["計画にある作業として"],
    {
      work: work("PR #5587 をレビューする", "計画にある作業として、学習画面の関数から最適化の指定を外す変更を確かめ、レビューを提出する。"),
      task: reviewOnly("5587", "学習画面の関数から最適化の指定を外す"),
    },
    "Task の題と同じ PR のレビューで、文の言い分に関係なく同じ作業だから。",
  ),
  real(
    17,
    "hard",
    "heldout",
    "計画にない",
    ["github", "計画が空", "同じ PR の別の観点"],
    ["アプリ部分は対象外"],
    {
      work: work("PR #6120 の画面デザインをレビューする", "デザイナーとして、お知らせ画面の Web 表示部分のデザインを見てほしいと頼まれた（アプリ部分は対象外）。"),
      task: task({ id: "task-review-6120", title: "PR #6120 のコードをレビューする", brief: "お知らせ画面の Web 表示対応のコードレビューを頼まれた", plan: [], facts: [fact("gh-6120", "github", "PR", "お知らせ画面の Web 表示対応")] }),
    },
    "同じ PR だが、Task はコードのレビューで、デザインのレビューは別に頼まれた作業だから。",
  ),
  real(
    18,
    "hard",
    "dev",
    "計画にある",
    ["slack", "Epic", "項目の一部"],
    ["チャネルごとの仕様だけ先に"],
    { work: work("共通の運用要件と、チャネルごとの仕様を整理する", "スレッドで「チャネルごとの仕様だけ先にまとめましょう」と書かれた。"), task: epic },
    "計画の「3 チャネル共通の運用要件と、それぞれの仕様を整理し、作るものを確定する」に含まれる作業だから。",
  ),
];
