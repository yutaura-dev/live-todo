import type { BenchCase } from "../../dataset.js";
import type { FactMaterial, PlanLine, TaskMaterial } from "../../../llm/shared/materials.js";
import type { Input } from "./detach-needs-replan.js";

type Label = "計画を見直す" | "計画はそのまま";

const step = (title: string, o: Partial<PlanLine> = {}): PlanLine => ({ title, status: "まだ", completes: false, effort: null, due: null, depth: 0, ...o });
const done = (title: string, o: Partial<PlanLine> = {}): PlanLine => step(title, { status: "済んだ", ...o });
const goal = (title: string, o: Partial<PlanLine> = {}): PlanLine => step(title, { completes: true, ...o });
const sub = (line: PlanLine): PlanLine => ({ ...line, depth: line.depth + 1 });

const ref = (id: string, source: string, kind: string, title: string) => ({ id, source, kind, title });

const task = (o: {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly plan: ReadonlyArray<PlanLine>;
  readonly facts?: ReadonlyArray<ReturnType<typeof ref>>;
  readonly status?: TaskMaterial["status"];
}): TaskMaterial => ({
  id: o.id,
  title: o.title,
  brief: o.brief,
  status: o.status ?? "やること",
  completion: "まだ",
  due: null,
  blocksOthers: false,
  plan: o.plan,
  facts: o.facts ?? [],
});

const fact = (
  id: string,
  source: string,
  kind: string,
  title: string,
  appLines: ReadonlyArray<string>,
  external: ReadonlyArray<readonly [author: string, text: string]>,
  url: string | null = null,
): FactMaterial => ({ id, source, kind, title, appLines, external: external.map(([author, text]) => ({ author, at: null, text })), url });

const make = (
  id: string,
  expected: Label,
  variation: ReadonlyArray<string>,
  distinctive: ReadonlyArray<string>,
  input: Input,
  rationale: string,
): BenchCase<Input> => ({
  id,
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

const R: Label = "計画を見直す";
const K: Label = "計画はそのまま";

export const detachNeedsReplanHeldoutExtraCases: ReadonlyArray<BenchCase<Input>> = [
  make(
    "det-hy-01",
    R,
    ["Gmail", "私用", "同じ相手から事実が 3 件あり、手順は外した 1 件の問いに答えている"],
    ["代車"],
    {
      task: task({
        id: "t-hy01",
        title: "車検を受ける",
        brief: "ディーラーから案内と見積もりが届いた。代車が要ると返事をしてから 12/14 に入庫する",
        plan: [done("見積もりの内訳を確認する"), step("ディーラーに代車が要ると返事する"), step("12/14 に車を持ち込む"), goal("車検を通して車を受け取る")],
        facts: [
          ref("f-hy01a", "gmail", "メール", "車検のご案内（12 月満了）"),
          ref("f-hy01b", "gmail", "メール", "車検費用のお見積もり"),
        ],
      }),
      detached: fact(
        "f-hy01",
        "gmail",
        "メール",
        "入庫日のご確認",
        ["自分: 宛先", "送信元: 担当営業"],
        [["service@minato-motors.example.com", "12/14（土）10 時のご入庫で承りました。お預かり中の代車はご入用でしょうか。ご希望の場合は前日までにご返信ください。"]],
      ),
    },
    "「代車が要ると返事する」は外したメールの問いへの返信で、同じディーラーの残った 2 件は代車を聞いていないので、計画を見直す必要がある。",
  ),
  make(
    "det-hy-02",
    K,
    ["Slack", "手順の相手が外した事実の送り主と同じ人だが、用件は残った事実のもの"],
    ["忘年会の幹事"],
    {
      task: task({
        id: "t-hy02",
        title: "決済画面のエラー文言を直す",
        brief: "文言案は書いた。デザイナーの水野さんに確認してもらってから PR を出す",
        plan: [done("エラー文言の案を書く"), step("水野さんに文言案を見てもらう"), step("PR を出す"), goal("本番に反映する")],
        facts: [ref("f-hy02a", "github", "Issue", "決済失敗時のエラー文言がわかりにくい")],
      }),
      detached: fact(
        "f-hy02",
        "slack",
        "DM",
        "水野さんとの DM",
        ["自分: DM を受け取った"],
        [["mizuno.design", "今年の忘年会の幹事、一緒にやってもらえませんか？お店の候補だけ先に相談したいです"]],
      ),
    },
    "計画の「水野さんに見てもらう」は残った Issue の文言確認の話で、外した DM の忘年会の相談はどの手順の前提にもなっていない。",
  ),
  make(
    "det-hy-03",
    R,
    ["Slack", "依頼の作業は済んだが、依頼してきた人への報告の手順がまだ残っている"],
    ["領収書 PDF の金額"],
    {
      task: task({
        id: "t-hy03",
        title: "領収書 PDF の金額が税抜きになるバグを直す",
        brief: "修正はマージした。CS の小池さんに直ったと伝え、Issue を閉じる",
        plan: [done("原因を調べる"), done("修正の PR をマージする"), step("#cs のスレッドで小池さんに直ったと伝える"), goal("Issue を閉じる")],
        facts: [ref("f-hy03a", "github", "Issue", "領収書 PDF の金額が税抜きで出る")],
      }),
      detached: fact(
        "f-hy03",
        "slack",
        "スレッド",
        "#cs 領収書 PDF の金額について問い合わせ",
        ["チャンネル: #cs", "自分: メンションされた"],
        [["koike.cs", "お客様から、ダウンロードした領収書 PDF の金額が税抜きになっていると問い合わせがありました。直ったら教えてください"]],
      ),
    },
    "直す作業は残った Issue から来ていて済んでいるが、まだの手順「#cs のスレッドで小池さんに伝える」は外したスレッドへの返信なので、計画を見直す必要がある。",
  ),
  make(
    "det-hy-04",
    K,
    ["GitHub", "英語", "外した事実に「ついでに」の提案があるが、計画には入っていない"],
    ["Windows support"],
    {
      task: task({
        id: "t-hy04",
        title: "Fix the macOS build of my CLI tool",
        brief: "The build fails on Apple Silicon because of a linker flag. Fix the flag, then cut a patch release.",
        plan: [done("Reproduce the linker error on Apple Silicon"), step("Remove the x86-only linker flag"), step("Run the release workflow"), goal("Publish v1.4.1")],
        facts: [ref("f-hy04a", "github", "Issue", "Build fails on Apple Silicon: unknown linker flag")],
      }),
      detached: fact(
        "f-hy04",
        "github",
        "Issue",
        "Feature request: Windows support",
        ["状態: open", "自分: リポジトリの owner"],
        [["contrib-ravi", "Love the tool! If you ever get time, would you consider Windows support? No rush at all, just an idea."]],
        "https://github.example.com/me/tidy-cli/issues/57",
      ),
    },
    "None of the steps (linker flag fix, release) come from the Windows request, which never made it into the plan.",
  ),
  make(
    "det-hy-05",
    R,
    ["Gmail", "英日混在", "英語で書いた手順が、日本語の事実の依頼を言い換えている", "残った事実も同じ話題だが共有だけ"],
    ["signed NDA"],
    {
      task: task({
        id: "t-hy05",
        title: "Kick off the joint PoC with the partner",
        brief: "Partner wants to start in January. Legal needs the signed NDA back before we share specs.",
        plan: [step("Get the signed NDA back to legal"), step("Share the API spec with the partner"), goal("Hold the PoC kickoff meeting")],
        facts: [ref("f-hy05a", "notion", "ページ", "NDA テンプレート（2026 年版）")],
      }),
      detached: fact(
        "f-hy05",
        "gmail",
        "メール",
        "秘密保持契約書のご返送のお願い",
        ["自分: 宛先", "送信元: 社内（法務）"],
        [["legal@acme.example.com", "先方署名済みの秘密保持契約書に、こちらの押印欄の記入をお願いします。記入後、法務まで PDF でご返送ください。"]],
      ),
    },
    "1 行目の「signed NDA を法務に返す」は外したメールが求めた返送そのもので、残った Notion のテンプレートはそれを求めていないので、計画を見直す必要がある。",
  ),
  make(
    "det-hy-06",
    K,
    ["Slack", "自分が投げた質問のスレッドを外した", "答えは別の事実（DM）で届き、手順はそちらに沿っている"],
    ["証明書の更新手順"],
    {
      task: task({
        id: "t-hy06",
        title: "社内 Wiki の TLS 証明書を更新する",
        brief: "田辺さんから DM で更新手順をもらった。その手順どおりに更新して期限を確かめる",
        plan: [step("DM でもらった手順で証明書を更新する"), step("新しい証明書の期限を確かめる"), goal("Wiki に HTTPS でつながることを確かめる")],
        facts: [
          ref("f-hy06a", "slack", "DM", "田辺さんとの DM（証明書の更新手順）"),
          ref("f-hy06b", "github", "Issue", "Wiki の証明書が 12/10 に切れる"),
        ],
      }),
      detached: fact(
        "f-hy06",
        "slack",
        "スレッド",
        "#infra Wiki の証明書の更新手順を知っている人いますか",
        ["チャンネル: #infra", "自分: 投稿者", "返信: 0 件"],
        [],
      ),
    },
    "外したのは自分が出した返事のない質問で、手順は DM でもらった更新手順と Issue の期限から来ており、質問のスレッドに返す手順もない。",
  ),
  make(
    "det-hy-07",
    R,
    ["Gmail", "分かれ道の枝が、外した事実の中身（金額）で選ばれている"],
    ["部長決裁"],
    {
      task: task({
        id: "t-hy07",
        title: "検証用の GPU サーバーを買う",
        brief: "見積額が 62 万円で 50 万円を超えたので、部長決裁を取ってから発注する",
        plan: [
          done("見積もりの金額を確かめる"),
          step("金額で決裁の経路を決める"),
          sub(step("50 万円を超えるので部長決裁を取る")),
          step("購買に発注を頼む"),
          goal("サーバーを受け取ってセットアップする"),
        ],
        facts: [ref("f-hy07a", "notion", "ページ", "購買ルール（決裁の金額基準）")],
      }),
      detached: fact(
        "f-hy07",
        "gmail",
        "メール",
        "GPU サーバー構成のお見積もり",
        ["自分: 宛先", "添付: 見積書.pdf"],
        [["sales@north-systems.example.com", "ご依頼の構成でお見積もりをお送りします。合計 620,000 円（税別）です。"]],
      ),
    },
    "「50 万円を超えるので部長決裁を取る」の枝は外した見積もりの 62 万円から選ばれていて、残った購買ルールだけでは金額が決まらないので、計画を見直す必要がある。",
  ),
  make(
    "det-hy-08",
    K,
    ["Slack", "英語", "自分が「見ておく」と書いた発言を外した", "作業は CI の失敗から来ている"],
    ["flaky checkout test"],
    {
      task: task({
        id: "t-hy08",
        title: "Fix the flaky checkout test on main",
        brief: "The checkout e2e test fails about 1 in 5 runs on main. Likely a race with the payment mock.",
        plan: [step("Find what makes the checkout test race"), step("Wait for the payment mock to be ready before clicking"), goal("Get 20 green runs in a row on main")],
        facts: [ref("f-hy08a", "github", "CI", "main: e2e/checkout failed (intermittent)")],
      }),
      detached: fact(
        "f-hy08",
        "slack",
        "メッセージ",
        "#dev-web I'll take a look at the flaky checkout test",
        ["チャンネル: #dev-web", "自分: 投稿者"],
        [],
      ),
    },
    "The detached item is just my own note in Slack; every step comes from the CI failure that is still attached, and nothing replies to that message.",
  ),
  make(
    "det-hy-09",
    R,
    ["Gmail", "私用に見えたが仕事の事実だったので、別の Task に移した", "日付が重なっていて見た目は同じ旅"],
    ["12/26 東京→新大阪"],
    {
      task: task({
        id: "t-hy09",
        title: "年末の帰省の準備をする",
        brief: "12/26 に大阪の実家へ帰る。新幹線は取ってあるので、座席を窓側に変えて、手土産を買う",
        plan: [step("12/26 の新幹線の座席を窓側に変える"), step("手土産を買う"), goal("実家に着く")],
        facts: [ref("f-hy09a", "gmail", "メール", "母: 年末いつ帰ってくる？")],
      }),
      detached: fact(
        "f-hy09",
        "gmail",
        "メール",
        "【予約完了】12/26 東京→新大阪",
        ["自分: 宛先", "送信元: 会社の出張手配窓口", "移した先の Task: 大阪拠点への出張の手配"],
        [["travel-desk@acme.example.com", "出張申請 #8812 の新幹線を手配しました。12/26 8:30 東京発 → 11:00 新大阪着、通路側です。"]],
      ),
    },
    "「12/26 の新幹線の座席を変える」は外した予約を前提にしているが、その予約は出張のものだったので、帰省の計画は見直す必要がある。",
  ),
  make(
    "det-hy-10",
    K,
    ["GitHub", "番号が同じで別のリポジトリの Issue を外した"],
    ["push 通知の二重送信"],
    {
      task: task({
        id: "t-hy10",
        title: "Web の通知設定が保存されないのを直す",
        brief: "acme/web の #42。設定画面で保存しても再読み込みで戻る。API のレスポンスを確かめる",
        plan: [step("#42 の再現手順で戻るのを確かめる"), step("保存 API のレスポンスを確かめる"), goal("#42 を閉じる")],
        facts: [ref("f-hy10a", "github", "Issue", "acme/web#42 通知設定が保存されない")],
      }),
      detached: fact(
        "f-hy10",
        "github",
        "Issue",
        "acme/mobile#42 push 通知の二重送信",
        ["状態: open", "リポジトリ: acme/mobile", "自分: watch している"],
        [["qa-hoshino", "Android で同じ push 通知が 2 回届きます"]],
        "https://github.example.com/acme/mobile/issues/42",
      ),
    },
    "計画の #42 は残った acme/web の Issue のことで、外した acme/mobile の #42（push 通知）はどの手順の前提にもなっていない。",
  ),
];
