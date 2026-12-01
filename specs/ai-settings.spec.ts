import { ensure } from "@yutaura/live-spec";

/**
 * AI Settings
 *
 * アプリが使う AI の設定。PC に 1 つ）。使い道ごとに 3 つを、独立して選ぶ（Decisions は OpenAI、Generation は Gemini、Agent は Claude Code、など）。
 * 3 つの違いは役割で、確かさの段ではない（Decisions で分からないことが、Generation に聞けば分かるわけではない）。どれを使うかは、Task が届いたものを受け取るところなど、使う側の判断表で決める（ADR-0022）。
 * - Decisions: 分類・確率付きの判定（安い）
 * - Generation: 文章を伴う Structured Output（Task の説明・計画を作る。Agent の成果物も入力にする）
 * - Agent: 複雑な作業・調査（Claude Code・Codex・agy・OpenCode・pi code など）。計画の中の Action Item から頼まれたときだけ動き、Task は直接変えない
 * 3 つとも設定して確かめるまで、アプリは使えない。どれかの認証が通らなくなったら、直すまでアプリ全体を使えない（同期・判定・AI の作業を止める）。
 * 会社の PC には、会社が許可したものだけを設定する（charter の前提と制約）。
 * 使い道ごとに、プラットフォーム → モデル → 認証情報 の順に選ぶ（選べるプラットフォームと、要る認証情報は判断表のとおり）。
 * - プラットフォーム: どこにつなぐか（OpenAI・Anthropic・Azure OpenAI・Microsoft-Decision・Claude Code）
 * - モデル: プラットフォームごとの候補から選ぶか、候補にない名前を入れる（Azure ではデプロイメント名を入れる）。Agent は選ばない
 * - 認証情報: つなぎ先ごとに 1 つ預かる（OpenAI・Anthropic は API キー、Azure はエンドポイントと API キー）。Decisions と Generation で同じつなぎ先を選んだら、入れるのは 1 回。Azure OpenAI と Microsoft-Decision は、同じ Azure の認証情報を使う
 * API キーは設定画面で受け取り、safeStorage（macOS のキーチェーン）で暗号化してアプリのデータに預かる。renderer には返さない（預かっているかだけを見せる）。キーチェーンが使えなければ預からない（平文では保存しない）。
 * Azure のエンドポイントは秘匿情報ではないので、画面に見せる。API キーを送る先なので、Azure のホスト（*.openai.azure.com・*.cognitiveservices.azure.com・*.services.ai.azure.com）だけを受け付ける。
 * 開発のときは、環境変数（LIVE_TODO_SECRET_<名前>）があればそちらを、預かったキーより先に使う。
 * Decisions の閾値は固定で、判定ごとに決める（architecture.md）。設定には持たない。
 */
export type AiSettings = {
  /** アプリを使えるか */
  status: Status;
  /** 使い道ごとに、どれを使うか（まだ設定していなければ null） */
  uses: { decisions: Choice | null; generation: Choice | null; agent: Choice | null };
  /** 認証が通らないとき、どの使い道で・なぜか */
  problem: { use: "Decisions" | "Generation" | "Agent"; reason: "API キーが切れた" | "権限がない" } | null;
  /**
   * あなたについて（ユーザーが書いた、自分の役割・担当・所属など）。AI に渡す材料の、アプリが書く行として添える（routing.spec）。
   * 事実の中の誰が自分か、自分が担当かどうかを読み違えないようにするため。空なら渡さない
   */
  profile: string;
};

/** どれを使うか（プラットフォームとモデル。Agent はモデルを選ばないので null） */
export type Choice = { platform: string; model: string | null };

export const Status = {
  /** 3 つのどれかが、まだ設定されていない。アプリは使えない（設定の画面だけ出す） */
  setup: "初期設定中",
  /** 3 つとも設定して確かめた */
  ready: "使える",
  /** どれかの認証が通らない。直すまで、アプリ全体を使えない（設定の画面だけ出す） */
  suspended: "使えない",
} as const;
export type Status = (typeof Status)[keyof typeof Status];

type Actor = { kind: "user" } | { kind: "app" };

/** アプリ: AI を呼んで、認証が通らないことに気づく */
export const actors: Record<string, Actor> = {
  ユーザー: { kind: "user" },
  アプリ: { kind: "app" },
};

/** アプリを初めて起動した（まだ何も設定していない） */
export function initial(actor: Actor): AiSettings {
  ensure(actor.kind === "app", "アプリだけ");
  return { status: "初期設定中", uses: { decisions: null, generation: null, agent: null }, problem: null, profile: "" };
}

/**
 * あなたについてを書く・書き直す（空にすれば渡さない）
 *
 * AI に毎回渡すので、長すぎるもの（500 字を超える）は受け付けない。使える・使えないにかかわらず書ける
 */
export function describeYourself(settings: AiSettings, actor: Actor, text: "500 字以内" | "500 字を超える"): AiSettings {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(text === "500 字以内", "500 字以内のときだけ（AI に毎回渡すので）");
  return { ...settings, profile: "サポート Web チームのエンジニア。GM ではない" };
}

/**
 * 使い道を 1 つ設定する・選び直す・直す（どれを使うかを選び、認証を確かめて通ったときだけ）
 *
 * プラットフォームとモデルを選び、認証情報を入れて確かめる。3 つとも設定して確かめたら、アプリを使えるようにする。認証が通らなかった使い道を直したときも、使えるようにする。
 * 認証情報の要るプラットフォームは、そのつなぎ先の認証情報を預かっているか、いま入れたときだけ確かめる。いま入れた認証情報は、確かめて通ったときだけ預かる（通らなければ預からず、前のまま）。
 * Azure のエンドポイントが Azure のホストでなければ、外に問い合わせずに断る（API キーをほかのホストに送らない）。
 * 認証情報を差し替えたら、同じ認証情報を使うほかの使い道も新しい認証情報でつなぎ直す。
 * 使えないあいだに、認証が通らなかったのとは別の使い道だけを設定し直しても、使えないのまま（通らない使い道が残っているので）。
 */
export function configure(
  settings: AiSettings,
  actor: Actor,
  use: "decisions" | "generation" | "agent",
  model: "選んだ・入れた" | "要らない" | "ない",
  credential: "預かっている" | "いま入れた" | "要らない" | "ない" | "Azure 以外のエンドポイント" | "預けられない",
  check: "通った" | "通らない",
): AiSettings {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(model !== "ない", "モデルを選んだか入れたときだけ（モデルを選ばない Agent は除く）");
  ensure(credential !== "ない", "認証情報を預かっているか、いま入れたときだけ（認証情報の要らない AI は除く）");
  ensure(credential !== "Azure 以外のエンドポイント", "エンドポイントが Azure のホストのときだけ（API キーを送る先なので、ほかのホストには送らない）");
  ensure(credential !== "預けられない", "いま入れたキーを預けられるときだけ（キーチェーンが使えなければ、平文で保存せず使わない）");
  ensure(check === "通った", "認証を確かめて通ったときだけ");
  const uses = { ...settings.uses, [use]: CHOICES[use] };
  const complete = uses.decisions !== null && uses.generation !== null && uses.agent !== null;
  if (!complete) return { ...settings, uses };
  if (settings.status === "使えない" && settings.problem !== null && USE_KEY[settings.problem.use] !== use) return { ...settings, uses };
  return { ...settings, status: "使える", uses, problem: null };
}

const USE_KEY = { Decisions: "decisions", Generation: "generation", Agent: "agent" } as const;

const CHOICES: Record<"decisions" | "generation" | "agent", Choice> = {
  decisions: { platform: "azure-openai", model: "gpt-6-luna" },
  generation: { platform: "anthropic", model: "claude-sonnet-5-5" },
  agent: { platform: "claude-code", model: null },
};

/**
 * 認証が通らなかった（呼んだら断られた）。直すまで、アプリ全体を使えない
 *
 * 起動したときに保存した選択につなげない（預かったキーがない・読めない）のも同じに扱う。理由は「API キーが切れた」にする（つなぐときは確かめないので、権限がないかは分からない）
 */
export function reject(settings: AiSettings, actor: Actor): AiSettings {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(settings.status === "使える", "使えるときだけ");
  return { ...settings, status: "使えない", problem: { use: "Decisions", reason: "API キーが切れた" } };
}

export const inputs = {
  describeYourself: { 書く: ["500 字以内"], 長すぎる: ["500 字を超える"] },
  configure: {
    Decisions: ["decisions", "選んだ・入れた", "いま入れた", "通った"],
    Generation: ["generation", "選んだ・入れた", "預かっている", "通った"],
    Agent: ["agent", "要らない", "要らない", "通った"],
    通らない: ["decisions", "選んだ・入れた", "いま入れた", "通らない"],
    モデルがない: ["generation", "ない", "預かっている", "通った"],
    認証情報がない: ["generation", "選んだ・入れた", "ない", "通った"],
    Azure以外のエンドポイント: ["decisions", "選んだ・入れた", "Azure 以外のエンドポイント", "通った"],
    預けられない: ["decisions", "選んだ・入れた", "預けられない", "通った"],
  },
};

export const invariants = {
  "使えるようになったら、初期設定中には戻らない": (before: AiSettings, after: AiSettings) => before.status === "初期設定中" || after.status !== "初期設定中",
  "使えるのは、3 つとも設定してあるときだけ": (settings: AiSettings) => settings.status === "初期設定中" || (settings.uses.decisions !== null && settings.uses.generation !== null && settings.uses.agent !== null),
  "使えないときだけ、どの使い道でなぜかがある": (settings: AiSettings) => (settings.status === "使えない") === (settings.problem !== null),
};

export const reviewed = {
  "equivalent-states:初期設定中 · { agent: {…}, decisions: なし, generation: {…} } · problem=なし/使えない · { agent: {…}, decisions: {…}, generation: {…} } · { use: Decisions }": "どちらも Decisions を設定する（直す）まで使えない、という同じ振る舞いになる。画面では初めての設定と、通らなくなったキーの直しとで案内を分けるので、状態は分けて持つ",
  "unused-field:uses": "どれを使うかは呼び出し先を決めるもので、操作の可否は変えない。3 つとも設定してあるときだけ使えることを、不変条件で確かめるために読んでいる",
  "anytime:configure": "どれを使うかは、いつでも選び直せる（初期設定中・使える・使えない のどれでも）。使えないときに直すのも、これで行う",
  "unused-field:problem": "どの使い道で・なぜ通らないかは、ユーザーに見せるもので、可否は変えない。使えないときだけあることを、不変条件で確かめるために読んでいる",
  "anytime:describeYourself": "あなたについては、いつでも書き直せる（初期設定中・使える・使えない のどれでも）",
};

export const questions = [];

type Platform = "OpenAI" | "Anthropic" | "Azure OpenAI" | "Microsoft-Decision" | "Claude Code";

/** 使い道ごとに選べるプラットフォーム（つなぐ実装があるものだけ。Gemini・Bedrock は Effect 4 で呼ぶ口ができたら足す） */
const platformsFor = (input: { 使い道: "Decisions" | "Generation" | "Agent" }): string =>
  ({ Decisions: "OpenAI・Azure OpenAI・Microsoft-Decision", Generation: "Anthropic・OpenAI・Azure OpenAI", Agent: "Claude Code" })[input.使い道];

/** プラットフォームを選んだら、何を入れるか（認証情報はつなぎ先ごとに 1 つで、同じつなぎ先のプラットフォームどうしで使い回す） */
const whatToEnter = (input: { プラットフォーム: Platform }): string =>
  ({
    OpenAI: "モデル（候補か名前）・OpenAI の API キー",
    Anthropic: "モデル（候補か名前）・Anthropic の API キー",
    "Azure OpenAI": "デプロイメント名・Azure のエンドポイントと API キー",
    "Microsoft-Decision": "デプロイメント名・Azure のエンドポイントと API キー（Azure OpenAI と同じもの）",
    "Claude Code": "なし（claude コマンドにログインしてあること）",
  })[input.プラットフォーム];


/**
 * AI にかかった費用（設定の画面の「AI の費用」。Decisions と Generation の分だけで、Agent は数えない。数え方は ai-usage.value）の、1 行の見せ方。単価はアプリが持つ単価表（provider の公開の料金表を人が見て入れたもの）から、使い道とモデルの名前で引く。
 * プラットフォームは見ない（Azure OpenAI は OpenAI と同じ単価と見なし、デプロイメント名をモデルの名前として引く）。単価表にない名前（独自に付けたデプロイメント名など）は「単価が分からない」にする（推測の単価で数えない。0 円にもしない: かからなかったように見えるため）。
 * キャッシュへの書き込みは、30 分（5 分）・12 時間（1 時間）の高い方の単価で数える（provider がどちらに書いたかを返さないので、少なく見積もらない側に倒す）。
 */
const howToShowCost = (input: { 単価: "単価表にある" | "単価表にない"; トークン数: "全部数えた" | "数えられない回がある" }): string => {
  if (input.単価 === "単価表にない") return "トークン数だけを出し、金額は「単価が分からない」と出す（合計にも入れず、入れていないことを添える）";
  if (input.トークン数 === "数えられない回がある") return "数えた回の金額を出し、数えられなかった回数を添える";
  return "金額を出す";
};

/** 期間の合計の出し方 */
const howToTotal = (input: { 内訳: "どれも単価が分かる" | "単価が分からない行がある" }): string =>
  input.内訳 === "どれも単価が分かる" ? "合計の金額を出す" : "単価が分かる行だけの合計を出し、「単価が分からないものを除く」と添える";

export const decisions = {
  "1 行の費用をどう見せるか": {
    decide: howToShowCost,
    cases: [
      { input: { 単価: "単価表にある", トークン数: "全部数えた" }, expect: "金額を出す" },
      { input: { 単価: "単価表にある", トークン数: "数えられない回がある" }, expect: "数えた回の金額を出し、数えられなかった回数を添える" },
      { input: { 単価: "単価表にない", トークン数: "全部数えた" }, expect: "トークン数だけを出し、金額は「単価が分からない」と出す（合計にも入れず、入れていないことを添える）" },
      { input: { 単価: "単価表にない", トークン数: "数えられない回がある" }, expect: "トークン数だけを出し、金額は「単価が分からない」と出す（合計にも入れず、入れていないことを添える）" },
    ],
  },
  "期間の合計の出し方": {
    decide: howToTotal,
    cases: [
      { input: { 内訳: "どれも単価が分かる" }, expect: "合計の金額を出す" },
      { input: { 内訳: "単価が分からない行がある" }, expect: "単価が分かる行だけの合計を出し、「単価が分からないものを除く」と添える" },
    ],
  },
  選べるプラットフォーム: {
    decide: platformsFor,
    cases: [
      { input: { 使い道: "Decisions" }, expect: "OpenAI・Azure OpenAI・Microsoft-Decision" },
      { input: { 使い道: "Generation" }, expect: "Anthropic・OpenAI・Azure OpenAI" },
      { input: { 使い道: "Agent" }, expect: "Claude Code" },
    ],
  },
  "プラットフォームを選んだら、何を入れるか": {
    decide: whatToEnter,
    cases: [
      { input: { プラットフォーム: "OpenAI" }, expect: "モデル（候補か名前）・OpenAI の API キー" },
      { input: { プラットフォーム: "Anthropic" }, expect: "モデル（候補か名前）・Anthropic の API キー" },
      { input: { プラットフォーム: "Azure OpenAI" }, expect: "デプロイメント名・Azure のエンドポイントと API キー" },
      { input: { プラットフォーム: "Microsoft-Decision" }, expect: "デプロイメント名・Azure のエンドポイントと API キー（Azure OpenAI と同じもの）" },
      { input: { プラットフォーム: "Claude Code" }, expect: "なし（claude コマンドにログインしてあること）" },
    ],
  },
};

export const scenarios = {
  "あなたについては、ユーザーが 500 字以内で書く": [
    { do: initial, by: "アプリ" },
    { do: describeYourself, by: "アプリ", input: "書く", denied: "ユーザーだけ" },
    { do: describeYourself, by: "ユーザー", input: "長すぎる", denied: "500 字以内のときだけ（AI に毎回渡すので）" },
    { do: describeYourself, by: "ユーザー", input: "書く", expect: { profile: "サポート Web チームのエンジニア。GM ではない" } },
  ],
  "3 つとも設定したら、アプリを使えるようになる": [
    { do: initial, by: "アプリ", expect: { status: "初期設定中" } },
    { do: configure, by: "ユーザー", input: "通らない", denied: "認証を確かめて通ったときだけ" },
    { do: configure, by: "ユーザー", input: "モデルがない", denied: "モデルを選んだか入れたときだけ（モデルを選ばない Agent は除く）" },
    { do: configure, by: "ユーザー", input: "認証情報がない", denied: "認証情報を預かっているか、いま入れたときだけ（認証情報の要らない AI は除く）" },
    { do: configure, by: "ユーザー", input: "Azure以外のエンドポイント", denied: "エンドポイントが Azure のホストのときだけ（API キーを送る先なので、ほかのホストには送らない）" },
    { do: configure, by: "ユーザー", input: "預けられない", denied: "いま入れたキーを預けられるときだけ（キーチェーンが使えなければ、平文で保存せず使わない）" },
    { do: configure, by: "アプリ", input: "Decisions", denied: "ユーザーだけ" },
    { do: configure, by: "ユーザー", input: "Decisions", expect: { status: "初期設定中" } },
    { do: reject, by: "アプリ", denied: "使えるときだけ" },
    { do: configure, by: "ユーザー", input: "Generation", expect: { status: "初期設定中" } },
    { do: configure, by: "ユーザー", input: "Agent", expect: { status: "使える" } },
  ],
  "どれかの認証が通らなくなったら、直すまでアプリ全体を使えない": [
    { do: initial, by: "アプリ" },
    { do: configure, by: "ユーザー", input: "Decisions" },
    { do: configure, by: "ユーザー", input: "Generation" },
    { do: configure, by: "ユーザー", input: "Agent" },
    { do: reject, by: "ユーザー", denied: "アプリだけ" },
    { do: reject, by: "アプリ", expect: { status: "使えない", problem: { use: "Decisions" } } },
    { do: reject, by: "アプリ", denied: "使えるときだけ" },
    { do: configure, by: "ユーザー", input: "Generation", expect: { status: "使えない", problem: { use: "Decisions" } } },
    { do: configure, by: "ユーザー", input: "Decisions", expect: { status: "使える", problem: null } },
  ],
  "設定を始めるのはアプリだけ": [{ do: initial, by: "ユーザー", denied: "アプリだけ" }],
};
