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

const heldout = (
  n: number,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
): BenchCase<Input> => ({
  id: `out-hy-${String(n).padStart(2, "0")}`,
  difficulty: "hard",
  kind: "regression",
  split: "heldout",
  origin: "合成",
  variation,
  distinctive,
  input,
  expected,
  acceptable: [expected],
  rationale,
});

export const workOutlivesTaskHardHeldoutExtraCases: ReadonlyArray<BenchCase<{ readonly work: Work; readonly task: TaskMaterial }>> = [
  heldout(
    1,
    "計画に足す",
    ["github", "計画の深い枝の手順", "PR レビュー"],
    ["return_url", "3DS のリダイレクト"],
    {
      work: {
        title: "v5 の 3DS リダイレクトに return_url を渡す",
        detail:
          "決済 SDK 更新の PR へのレビューコメント「v5 から 3DS のリダイレクトで return_url が必須になってます。いまの実装だと staging の 3DS テストカードで 400 が返るはずなので、checkout の呼び出しに足してください」",
        due: null,
      },
      task: task({
        id: "task-payment-sdk-v5",
        title: "決済 SDK を v5 に上げる",
        brief: "PR はレビュー中。staging で通しで確認してから本番を切り替える",
        plan: [
          line("v5 に上げる PR を出す", { status: "済んだ" }),
          finish("本番の決済を v5 に切り替える", { effort: "normal" }),
          line("staging で決済を通しで確認する", { depth: 1 }),
          line("Webhook の署名検証を新方式に直す", { depth: 2, status: "済んだ" }),
          line("3DS ありのテストカードで決済する", { depth: 2 }),
        ],
        facts: [fact("gh-pr-1412", "github", "PR", "chore: upgrade payment SDK to v5")],
      }),
    },
    "v5 で必須になった引数を足さないと v5 への切り替え自体が通らないので、本番を v5 に切り替えた時点で一緒に済んでいる Task の中の一手順。",
  ),
  heldout(
    2,
    "新しい Task の候補にする",
    ["gmail", "完了条件がすでに済んだ行を含む", "私用", "敬語"],
    ["修繕積立金の執行状況", "前年度理事"],
    {
      work: {
        title: "来年 3 月の総会で前年度理事として修繕積立金の執行状況を報告する",
        detail:
          "管理会社からのメール「引き継ぎのご対応ありがとうございました。なお、来年 3 月の通常総会では、前年度理事として修繕積立金の執行状況をご報告いただく慣例となっております。お手数ですが、当日 5 分ほどお時間を頂戴できますと幸いです」",
        due: { text: "来年 3 月の通常総会", earliest: "2027-03-01T00:00:00+09:00", latest: "2027-03-31T23:59:59+09:00", precision: "月" },
      },
      task: task({
        id: "task-hoa-handover",
        title: "管理組合の理事を次の人に引き継ぐ",
        brief: "引き継ぎ資料は渡した。あとは通帳と届出印を返すだけ",
        plan: [
          finish("引き継ぎ資料を次期理事に渡す", { status: "済んだ" }),
          finish("組合の通帳と届出印を管理会社に返す", { effort: "easy" }),
        ],
        facts: [fact("gm-hoa-1102", "gmail", "メール", "【○○マンション管理組合】理事交代のお手続きについて")],
      }),
    },
    "引き継ぎは通帳と印鑑を返せば終わるが、総会での報告は来年 3 月に別にやる必要が残る。",
  ),
  heldout(
    3,
    "計画に足す",
    ["slack", "期日が Task の期日より後", "登壇", "外部コミュニティ"],
    ["アーカイブページ", "登壇後 1 週間"],
    {
      work: {
        title: "スライドの PDF を運営に提出する",
        detail:
          "勉強会コミュニティの Slack で運営の人から「登壇ありがとうございます！ スライドは登壇後 1 週間以内に PDF で #speakers に上げてもらえると、アーカイブページに載せます〜（12/17 まで）」",
        due: onDay("12/17 まで", "2026-12-17"),
      },
      task: task({
        id: "task-meetup-talk-dec",
        title: "12 月のフロントエンド勉強会で話す",
        brief: "スライドは 8 割。10 日に話して、終わったら資料を共有する",
        due: onDay("12/10", "2026-12-10"),
        plan: [
          line("スライドを仕上げる", { effort: "hard" }),
          finish("12/10 に登壇する", { due: onDay("12/10", "2026-12-10") }),
          finish("スライドを運営と参加者に共有する"),
        ],
        facts: [fact("sl-fe-meetup-speakers", "slack", "スレッド", "#speakers 12 月の登壇者向け連絡")],
      }),
    },
    "期日は登壇日より後だが、運営への PDF 提出は「スライドを運営と参加者に共有する」という完了条件そのものなので、満たせば要らなくなる。",
  ),
  heldout(
    4,
    "新しい Task の候補にする",
    ["github", "Task の題と完了条件がずれている", "ついでの依頼"],
    ["Node 18 の matrix", "EOL"],
    {
      work: {
        title: "CI の matrix から Node 18 を外す",
        detail:
          "テスト並列化の PR のコメント「これ自体は LGTM。別件だけど Node 18 はもう EOL なので matrix から外したいです。外せばジョブ数も減るし。誰かやってくれると助かる」",
        due: null,
      },
      task: task({
        id: "task-ci-speedup",
        title: "CI を速くする",
        brief: "テストのシャード分割の PR を出した。マージすれば今回はおしまい",
        plan: [
          line("遅いジョブを洗い出す", { status: "済んだ" }),
          finish("テストを 4 シャードに分ける PR をマージする"),
        ],
        facts: [fact("gh-pr-873", "github", "PR", "ci: split test job into 4 shards")],
      }),
    },
    "題は「CI を速くする」だが完了条件はシャード分割の PR のマージだけで、マージしても Node 18 を外す作業は残る別の用件。",
  ),
  heldout(
    5,
    "計画に足す",
    ["notion", "複数の人が関わる手順", "承認フロー"],
    ["研修費の見積もり欄", "部長に回せません"],
    {
      work: {
        title: "OJT 計画の研修費の欄に見積もり額を入れる",
        detail:
          "OJT 計画ページへの人事のコメント「承認申請の前に、外部研修費の見積もり欄を埋めてください。空欄のままだと部長に回せません。概算で大丈夫です」",
        due: null,
      },
      task: task({
        id: "task-ojt-plan-approval",
        title: "新人の OJT 計画を承認してもらう",
        brief: "計画案はできた。リーダー → 人事 → 部長の順に回す",
        plan: [
          line("OJT 計画案を作る", { status: "済んだ" }),
          line("チームリーダーに見てもらう", { status: "済んだ" }),
          line("人事に確認してもらう"),
          finish("部長の承認をもらう"),
        ],
        facts: [fact("nt-ojt-plan-2027", "notion", "ページ", "2027 年度 新人 OJT 計画")],
      }),
    },
    "見積もりを埋めないと部長の承認に進めない、承認をもらうまでの途中の手順で、承認が下りれば一緒に要らなくなる。",
  ),
  heldout(
    6,
    "新しい Task の候補にする",
    ["gmail", "私用と仕事の境目", "期限つきの本人手続き", "敬語"],
    ["前職の企業型 DC", "資産の移換"],
    {
      work: {
        title: "前職の企業型 DC の資産を移換する",
        detail:
          "運営管理機関からのメール「このたびはご加入ありがとうございます。なお、前職の企業型 DC で積み立てた資産の移換は、加入者ご本人さまからのお手続きが必要です。資格喪失から 6 か月を過ぎますと自動的に現金化されますのでご注意ください」",
        due: null,
      },
      task: task({
        id: "task-dc-enroll",
        title: "会社の確定拠出年金に加入する",
        brief: "入社手続きの一部。申込書を人事に出せば終わり",
        plan: [
          line("掛金の額と運用商品を決める", { status: "済んだ" }),
          finish("加入申込書を人事に出す", { effort: "easy" }),
        ],
        facts: [fact("gm-dc-welcome", "gmail", "メール", "確定拠出年金 ご加入手続きのご案内")],
      }),
    },
    "今の会社への加入は申込書を出せば終わるが、前職の資産の移換は本人が別にやる手続きとして残る。",
  ),
  heldout(
    7,
    "計画に足す",
    ["slack", "私用と仕事の境目", "済んだ行の差し戻し"],
    ["家族の宿泊分", "個人負担"],
    {
      work: {
        title: "ホテル代から家族の宿泊分を分けて精算を出し直す",
        detail:
          "経理から DM「大阪出張の精算、ホテルの領収書が 2 名 2 泊になってます。ご家族の宿泊分は個人負担なので、1 名分に按分して申請し直してもらえますか？ 差し戻しておきますね」",
        due: null,
      },
      task: task({
        id: "task-osaka-trip-expense",
        title: "大阪出張の経費を精算する",
        brief: "申請は出した。承認待ち。領収書の原本はまだ送っていない",
        plan: [
          line("精算を申請する", { status: "済んだ" }),
          finish("精算を承認してもらう"),
          finish("領収書の原本を経理に送る"),
        ],
        facts: [fact("sl-dm-keiri-osaka", "slack", "DM", "経理との DM")],
      }),
    },
    "出し直しは差し戻された精算を承認してもらうための手順で、承認が下りれば一緒に要らなくなる。",
  ),
  heldout(
    8,
    "新しい Task の候補にする",
    ["calendar", "複数の人が関わる手順", "提出後の別の場"],
    ["各部から 10 分ずつ説明", "来期予算レビュー"],
    {
      work: {
        title: "来期予算レビューで自部門の予算案を説明する",
        detail:
          "予定「来期予算レビュー（財務・各部長）」1/13 14:00–16:00 の説明欄「提出いただいた予算案について、各部から 10 分ずつ説明をお願いします。質疑あり」",
        due: onDay("1/13", "2027-01-13"),
      },
      task: task({
        id: "task-budget-fy27",
        title: "来期の部門予算案をまとめる",
        brief: "各チームの数字は集まった。12/20 までに財務へ出す",
        due: onDay("12/20", "2026-12-20"),
        plan: [
          line("各チームから見込みを集める", { status: "済んだ" }),
          line("人件費の見込みを人事とすり合わせる"),
          finish("予算案を財務に提出する", { due: onDay("12/20", "2026-12-20") }),
        ],
        facts: [fact("cal-budget-review-0113", "calendar", "予定", "来期予算レビュー（財務・各部長）")],
      }),
    },
    "完了条件は予算案の提出で、提出しても 1 月のレビューで説明する作業は別に残る。",
  ),
  heldout(
    9,
    "計画に足す",
    ["gmail", "英語", "完了条件が複数あり一部だけに関わる", "契約"],
    ["initial each page", "countersign"],
    {
      work: {
        title: "NDA の PDF の各ページにイニシャルを入れて返す",
        detail:
          "Email from the counterparty's legal team: \"Thanks for sending the signed NDA. Before we can countersign, could you also initial each page of the PDF? Our policy requires page initials on all agreements. Apologies for the extra step.\"",
        due: null,
      },
      task: task({
        id: "task-acme-nda",
        title: "Acme 社と NDA を結ぶ",
        brief: "こちらの署名版は送った。先方の署名待ち。結んだら台帳に載せる",
        plan: [
          line("法務に文面を確認してもらう", { status: "済んだ" }),
          finish("NDA に双方が署名する"),
          finish("締結版を契約管理台帳に登録する", { effort: "easy" }),
        ],
        facts: [fact("gm-acme-nda", "gmail", "メール", "Re: Mutual NDA - signature")],
      }),
    },
    "イニシャルは先方が署名するための条件で、完了条件のうち「双方が署名する」の中の手順なので、署名がそろえば要らなくなる。",
  ),
  heldout(
    10,
    "新しい Task の候補にする",
    ["github", "英語", "計画の深い枝", "同じ場所にいる別の不具合"],
    ["thumbnail worker", "filling /tmp"],
    {
      work: {
        title: "サムネイル生成が一時ファイルを消さない不具合を直す",
        detail:
          "Comment on the storage migration issue: \"While you're in there — the thumbnail worker never cleans up its temp files, it's been filling /tmp on the worker hosts for months. Not related to the storage move really, it writes there no matter where the originals live. Could you take a look?\"",
        due: null,
      },
      task: task({
        id: "task-image-storage-migration",
        title: "画像の保存先をオブジェクトストレージに移す",
        brief: "新しい保存先への書き込みは staging で動いた。既存画像を移してから本番を切り替える",
        plan: [
          finish("本番のアップロード先を新しいストレージに切り替える"),
          line("既存の画像を新しいストレージにコピーする", { depth: 1, effort: "tedious" }),
          line("コピーした画像のチェックサムを照合する", { depth: 2 }),
          finish("旧ディスクの画像を削除する"),
        ],
        facts: [fact("gh-issue-2290", "github", "Issue", "Move image storage to object storage")],
      }),
    },
    "一時ファイルは保存先に関係なくワーカーに溜まるので、保存先を切り替えて旧ディスクを消しても直す作業は残る。",
  ),
];
