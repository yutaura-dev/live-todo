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

const hardExtra = (
  n: number,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
): BenchCase<Input> => ({
  id: `out-hx-${String(n).padStart(2, "0")}`,
  difficulty: "hard",
  kind: "regression",
  split: "dev",
  origin: "合成",
  variation,
  distinctive,
  input,
  expected,
  acceptable: [expected],
  rationale,
});

export const workOutlivesTaskHardExtraCases: ReadonlyArray<BenchCase<{ readonly work: Work; readonly task: TaskMaterial }>> = [
  hardExtra(
    1,
    "計画に足す",
    ["notion", "完了条件が複数あり一部だけに関わる", "法務コメント"],
    ["No.1 表記の根拠資料"],
    {
      work: {
        title: "LP の No.1 表記の根拠資料を法務に出す",
        detail: "LP 改修ページのコメントで法務の宮下さん「ファーストビューの『満足度 No.1』、景表法の関係で根拠が要ります。No.1 表記の根拠資料（調査会社のレポート）を添付してもらえますか。なければ表記を外す方向で」",
        due: null,
      },
      task: task({
        id: "task-lp-renewal-copy",
        title: "料金ページの LP 改修を公開する",
        brief: "文言はほぼ固まった。法務チェックが通れば公開できる",
        plan: [
          finish("LP の文言を確定する", { status: "済んだ" }),
          finish("法務チェックを通す"),
          finish("本番に公開する"),
        ],
        facts: [fact("nt-lp-renewal", "notion", "ページ", "料金ページ LP 改修")],
      }),
    },
    "法務チェックを通すことが完了条件の 1 つで、根拠資料の提出はそれを通すための手順だから。資料を出すか表記を外せば完了条件と一緒に要らなくなる。",
  ),
  hardExtra(
    2,
    "新しい Task の候補にする",
    ["gmail", "完了条件がすでに済んでいる", "私用と仕事の境目", "敬語"],
    ["要精密検査"],
    {
      work: {
        title: "健診で要精密検査になった項目の再検査を受ける",
        detail: "健診センターからの結果通知メール「先日の定期健康診断の結果、心電図が『要精密検査』となりました。お手数ですが 3 か月以内に医療機関で精密検査をお受けいただき、結果を産業医面談時にご持参ください」",
        due: onDay("3 か月以内", "2027-02-28"),
      },
      task: task({
        id: "task-annual-checkup",
        title: "会社の定期健康診断を受ける",
        brief: "11/20 に受診済み。結果待ち",
        completion: "満たした",
        plan: [line("健診の予約を取る", { status: "済んだ" }), finish("健康診断を受診する", { status: "済んだ" })],
        facts: [fact("gm-checkup-result", "gmail", "メール", "【健康診断】結果のお知らせ")],
      }),
    },
    "完了条件の受診はもう済んでいて、精密検査はそれとは別に受ける必要が残るから。",
  ),
  hardExtra(
    3,
    "計画に足す",
    ["slack", "計画の深い枝（depth 2）", "移行作業", "口語"],
    ["営業テンプレの添付"],
    {
      work: {
        title: "営業部のテンプレートページの添付ファイルを新 Wiki に移す",
        detail: "#wiki-migration で田村さん「営業テンプレの添付が新しい方に来てないっぽいです〜。見積テンプレの xlsx とか。移しといてもらえると助かります🙏」",
        due: null,
      },
      task: task({
        id: "task-wiki-migration",
        title: "社内 Wiki を新ツールへ移す",
        brief: "開発部と人事部は移行済み。営業部のページを移している途中",
        due: onDay("12/18", "2026-12-18"),
        plan: [
          line("部署ごとにページを移す"),
          line("開発部", { status: "済んだ", depth: 1 }),
          line("人事部", { status: "済んだ", depth: 1 }),
          line("営業部", { depth: 1 }),
          line("本文を移す", { status: "済んだ", depth: 2 }),
          line("添付ファイルを移す", { depth: 2 }),
          finish("全ページを移し終えて旧 Wiki を読み取り専用にする"),
        ],
        facts: [fact("sl-wiki-migration", "slack", "スレッド", "#wiki-migration 進捗")],
      }),
    },
    "完了条件は全ページを移し終えることで、営業部の添付ファイルを移すのは計画の枝にすでにある手順そのものだから。",
  ),
  hardExtra(
    4,
    "新しい Task の候補にする",
    ["slack", "期日が完了条件より後", "同人誌", "私用"],
    ["ブースの売り子"],
    {
      work: {
        title: "1/17 の頒布イベントでブースの売り子をする",
        detail: "DM で共著の森さん「入稿おつかれ〜！ってまだかw それで当日なんだけど、1/17 のブースの売り子、午前だけでも入れる？設営 9 時からです」",
        due: onDay("1/17", "2027-01-17"),
      },
      task: task({
        id: "task-doujin-submit",
        title: "技術同人誌の原稿を入稿する",
        brief: "自分の担当章は 8 割。12/10 の印刷所の締切に間に合わせる",
        due: onDay("12/10", "2026-12-10"),
        plan: [
          line("担当章を書き上げる", { effort: "hard" }),
          line("森さんと相互レビューする"),
          finish("印刷所に入稿データを出す", { due: onDay("12/10", "2026-12-10") }),
        ],
        facts: [fact("sl-doujin-dm", "slack", "DM", "森さんとの DM")],
      }),
    },
    "完了条件は 12/10 の入稿までで、1/17 の当日の売り子は入稿を終えたあとも別にやる必要が残るから。",
  ),
  hardExtra(
    5,
    "計画に足す",
    ["gmail", "英語", "作業の期日が Task の期日より後", "セキュリティ審査"],
    ["data retention follow-ups"],
    {
      work: {
        title: "Answer the security team's data retention follow-up questions",
        detail: "From the vendor's security reviewer: \"Thanks for the questionnaire. Before we can sign off, we have a few data retention follow-ups (log TTL, backup deletion, sub-processors). Could you send answers by Dec 18? Our sign-off depends on them.\"",
        due: onDay("Dec 18", "2026-12-18"),
      },
      task: task({
        id: "task-vendor-security-review",
        title: "Get the analytics vendor through security review",
        brief: "Questionnaire submitted. Waiting on their security team.",
        due: onDay("Dec 12", "2026-12-12"),
        plan: [line("Fill in the security questionnaire", { status: "済んだ" }), finish("Get written sign-off from the security team")],
        facts: [fact("gm-sec-review", "gmail", "メール", "Re: Security questionnaire - acme analytics")],
      }),
    },
    "サインオフが完了条件で、追加の質問への回答はそのサインオフの前提だから。期日が Task の期日より後でも、サインオフを得れば一緒に要らなくなる。",
  ),
  hardExtra(
    6,
    "計画に足す",
    ["gmail", "Task の題が狭く完了条件が広い", "経費精算", "敬語"],
    ["交通費の区間が未入力"],
    {
      work: {
        title: "経費精算の交通費の区間を入力して再申請する",
        detail: "経理部からのメール「11 月分の経費精算につきまして、11/14 の交通費の区間が未入力のため差し戻しております。区間をご入力のうえ、再申請をお願いいたします。締めは 12/5 です」",
        due: onDay("12/5", "2026-12-05"),
      },
      task: task({
        id: "task-nov-expenses",
        title: "11 月の経費のレシートを集める",
        brief: "レシートは集めて申請も出した。承認されれば終わり",
        plan: [
          line("レシートを集めて撮影する", { status: "済んだ" }),
          line("経費システムで申請する", { status: "済んだ" }),
          finish("11 月分の経費精算が承認される"),
        ],
        facts: [fact("gm-expense-return", "gmail", "メール", "【差し戻し】11 月分経費精算")],
      }),
    },
    "題はレシート集めだが完了条件は承認されることで、差し戻しへの再申請は承認されるための手順だから。",
  ),
  hardExtra(
    7,
    "新しい Task の候補にする",
    ["slack", "複数の人が関わる手順", "障害対応", "長いスレッド"],
    ["アラート閾値の見直し"],
    {
      work: {
        title: "決済 API のアラート閾値を見直す",
        detail: "#inc-1123 のスレッドで中島さん「報告書は今週中に先方へ送ろう。で、再発防止のほう。監視項目の追加は佐伯さん、リトライ設定は自分がやる。アラート閾値の見直しはお願いしていい？来月の定例までで大丈夫」",
        due: onDay("来月の定例", "2027-01-08"),
      },
      task: task({
        id: "task-incident-report",
        title: "11/23 の決済障害の報告書を顧客に出す",
        brief: "時系列と原因はまとまった。中島さんのレビュー待ち",
        due: onDay("今週中", "2026-12-04"),
        plan: [
          line("時系列と原因をまとめる", { status: "済んだ" }),
          line("中島さんにレビューしてもらう"),
          finish("報告書を顧客に送る"),
        ],
        facts: [fact("sl-inc-1123", "slack", "スレッド", "#inc-1123 決済 API 障害")],
      }),
    },
    "完了条件は報告書を送ることで、再発防止の閾値見直しは報告書を送ったあとも別にやる必要が残るから。",
  ),
  hardExtra(
    8,
    "計画に足す",
    ["gmail", "私用と仕事の境目", "完了条件が複数", "住所変更"],
    ["住民票の写し"],
    {
      work: {
        title: "住所変更の申請に住民票の写しを添付する",
        detail: "総務部からのメール「住所変更の申請を受け付けました。通勤手当の経路変更の確認のため、新住所の住民票の写し（発行から 3 か月以内）を人事システムに添付してください。添付が確認でき次第承認します」",
        due: null,
      },
      task: task({
        id: "task-address-change-hr",
        title: "引っ越しの住所変更を会社に届ける",
        brief: "人事システムで申請は出した。通勤経路も新しい駅で入れた",
        plan: [
          finish("人事システムで住所変更を申請して承認される"),
          finish("通勤手当の経路を新しい経路に更新する", { status: "済んだ" }),
        ],
        facts: [fact("gm-address-change", "gmail", "メール", "住所変更申請の受付について")],
      }),
    },
    "住民票を取るのは私用の手続きだが、住所変更の申請が承認されるという完了条件のための添付だから、承認されれば一緒に要らなくなる。",
  ),
  hardExtra(
    9,
    "新しい Task の候補にする",
    ["calendar", "英語", "予定の説明欄", "完了条件のあとの別の用件"],
    ["renewal pricing proposal"],
    {
      work: {
        title: "Send the renewal pricing proposal to acme",
        detail: "In the QBR invite description, Priya wrote: \"Agenda: Q4 results, roadmap preview. Separately, after the QBR we'll need your renewal pricing proposal by the end of January so procurement can start their review.\"",
        due: onDay("end of January", "2027-01-29"),
      },
      task: task({
        id: "task-acme-qbr",
        title: "Prepare for the acme QBR",
        brief: "Deck is half done. Need Q4 numbers from finance.",
        due: onDay("Dec 9", "2026-12-09"),
        plan: [
          line("Get Q4 numbers from finance"),
          line("Finish the QBR deck"),
          finish("Present the deck at the QBR on Dec 9", { due: onDay("Dec 9", "2026-12-09") }),
        ],
        facts: [fact("cal-acme-qbr", "calendar", "予定", "acme QBR")],
      }),
    },
    "完了条件は QBR で発表するところまでで、更新価格の提案は QBR を終えたあとに別に出す必要が残るから。",
  ),
  hardExtra(
    10,
    "新しい Task の候補にする",
    ["gmail", "完了条件の一部が済んでいる", "保険", "任意の検討", "敬語"],
    ["地震保険の付帯"],
    {
      work: {
        title: "火災保険に地震保険を付けるか検討して返事する",
        detail: "保険代理店からのメール「火災保険のご更新手続き、ありがとうございました。口座振替依頼書のご返送をお待ちしております。また、現在の契約には地震保険の付帯がございません。ご希望であれば別途お見積りいたしますので、ご検討のうえご連絡ください」",
        due: null,
      },
      task: task({
        id: "task-fire-insurance-renewal",
        title: "家の火災保険を更新する",
        brief: "更新の手続きはした。口座振替の依頼書を返送すれば終わり",
        due: onDay("12/15", "2026-12-15"),
        plan: [finish("更新手続きをする", { status: "済んだ" }), finish("口座振替依頼書を返送する")],
        facts: [fact("gm-fire-insurance", "gmail", "メール", "火災保険ご更新手続き完了のお知らせ")],
      }),
    },
    "完了条件は更新手続きと依頼書の返送で、地震保険を付けるかの検討はそれらを済ませても別に残る用件だから。",
  ),
];
