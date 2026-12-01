import { ensure } from "@yutaura/live-spec";

/**
 * 自動でやってよい範囲
 *
 * Autonomy Policy。PC に 1 つ）。AI が、ユーザーに頼まれず・承認されずに、どこまで自動でやってよいかをユーザーが決める（ADR-0023）。
 * 操作を 4 つの段に分ける。provider が、自分の操作がどの段かを決め、段の違う書き込みは別の操作に分ける（draft の PR を作る github.pull_request.draft と、ready にする github.pull_request.ready など）。
 * 1. 調べる: 書き込みを伴わない調査（コードを読む・CI のログを見る・メールを検索する）
 * 2. ローカルの書き込み: worktree 内のファイル変更（パッケージのインストールを含む。ADR-0012 の sandbox が、書ける場所を worktree とパッケージのキャッシュに閉じ込める）
 * 3. 外への書き込み（下書き）: 外に書き込むが下書きにとどまるもの（draft の PR を作る・Gmail の下書きを作る）
 * 4. 外への書き込み（本番）: 外に本当に書き込むもの（issue にコメントする・PR を ready にする・メールを送る）
 * Agent の作業は 1 回の中で多くの操作をするので、1 つの操作として段を決める。どの作業にも同じ道具を渡し、作業場所のファイルを書き換えられるので、操作 agent.fix（Claude Code に依頼する）は「ローカルの書き込み」（ADR-0027）。外への書き込みは Agent にはできず、Write の操作として別に決める。
 * ユーザーは操作ごとに上限を決める（issue へのコメントは本番まで、PR は下書きまで など）。決めていない操作は、ローカルの書き込みまでを自動でやる（外への書き込みは、その操作の上限を決めたときだけ自動にする。新しく足された操作が、知らないうちに外に書き込まないように）。
 * 書き込む先がアカウントに属する操作（GitHub の merge・push など）は、アカウント×操作ごとに上限を持つ（会社の GitHub は merge まで自動、私用の GitHub は承認を待つ など）。アカウントに属さない操作（Claude Code の作業 agent.fix）は、今までどおり操作ごとに持つ（アカウントを持たない）。
 * 範囲の画面に並ぶのは、つないでいる（つなぎ直しが要るを含む）アカウントそれぞれの、その Source が持つ操作と、アカウントに属さない操作。アカウントを足すと並び、外すと消える。どの操作を持つかは Source の種類ごとに決める（今は GitHub だけが書き込みを持つ。書き込みを持たない Source のアカウントは、並ぶ操作がないと分かるように見せる）。
 * アカウントを外したら、そのアカウントの上限は捨てる。外したアカウントを足し直したら（前の ID に戻っても）、決めていない（ローカルの書き込みまで）から始まる（外したあとに、知らないうちに自動の書き込みが戻らないように）。
 * アカウントを持たない上限は、アカウントに属さない操作にだけ当てる。アカウントごとに持つ前に操作ごとに保存した、アカウントへの書き込みの操作の上限は、どのアカウントにも当てない（fail closed。決め直すまで自動ではしない）。保存してある範囲に読めない行があれば、黙って捨てずに壊れているとする。
 * 自動で書き込む先は、その Task が追っている事実そのもの（PR #42 へのコメント・そのスレッドへの返信の下書き など）に限る。「事実そのもの」とは、書き込む対象の URI が、その Task に紐づく Source Item（事実）のどれかの URI と一致することで、書き込みを頼んだ時点で確かめる。作る操作（issue #12 を直す draft の PR を作る など）は、作る元の事実への書き込みとして扱う。ただし、作る場所が元の事実と同じ場所（同じリポジトリ・同じスレッド）のときだけで、違う場所に作るならほかの対象として扱う。作ったものはその Task の事実に加え、そのあとの書き込みも、その操作の上限で決まる（作ったものから作っても、同じ場所の外には広がらない）。同じアカウントでも、ほかの対象（別のリポジトリの issue など）への書き込みは、範囲に入っていてもユーザーが承認する（読んだ内容に仕込まれた指示で、データを書き出さないように）。
 * 範囲に入るものは、計画の Action Item の番が来たら自動で始め、外への書き込みも確かめずに書き込む。ユーザーが範囲を決めたことを、その範囲の書き込みの承認とみなす。範囲に入らないものは、今までどおりユーザーが頼む・承認する。
 * アカウントごとに持つ前に操作ごとに保存した、アカウントへの書き込みの操作の上限は、どのアカウントにも当てず、範囲の画面にも出さない（その設定は、配り始めた版からしかなく、当てないので害がない。決め直すまで自動ではしない）。
 * 範囲を狭めたら、もう始めた作業・書き込み（Agent Run がやっている以降・Write が書き込み中以降）はそのまま続け、まだ始めていないもの（待ち行列の Agent Run）は狭めたあとの範囲で決め直し、入らなければ取り消す。
 */
export type AutonomyPolicy = {
  /** アカウント×操作ごとの上限（provider が決めた操作の名前と、上限）。account はアカウントの ID で、アカウントに属さない操作は null */
  limits: { account: string | null; operation: string; limit: Level }[];
};

export const Level = {
  /** 書き込みを伴わない調査 */
  read: "調べる",
  /** worktree 内のファイル変更 */
  local: "ローカルの書き込み",
  /** 外への書き込み（下書きまで） */
  draft: "外への書き込み（下書き）",
  /** 外への書き込み（本番） */
  live: "外への書き込み（本番）",
} as const;
export type Level = (typeof Level)[keyof typeof Level];

const ORDER: Level[] = ["調べる", "ローカルの書き込み", "外への書き込み（下書き）", "外への書き込み（本番）"];
/** 操作ごとの上限を決めていない操作の上限 */
const UNSET_LIMIT: Level = "ローカルの書き込み";

type Actor = { kind: "user" } | { kind: "app" };

export const actors: Record<string, Actor> = {
  ユーザー: { kind: "user" },
  アプリ: { kind: "app" },
};

/**
 * 初めの範囲
 *
 * どの操作の上限も決めていない。ローカルの書き込みまでを自動でやる
 */
export function initial(actor: Actor): AutonomyPolicy {
  ensure(actor.kind === "app", "アプリだけ");
  return { limits: [] };
}

/** 範囲の画面で上限を決める操作の例（会社・私用の GitHub の merge と、アカウントに属さない Claude Code への依頼） */
type Which = "会社の GitHub の merge" | "私用の GitHub の merge" | "Claude Code に依頼する";
const KEYS: Record<Which, { account: string | null; operation: string; limit: Level }> = {
  "会社の GitHub の merge": { account: "github-work", operation: "github.merge", limit: "外への書き込み（本番）" },
  "私用の GitHub の merge": { account: "github-private", operation: "github.merge", limit: "外への書き込み（本番）" },
  "Claude Code に依頼する": { account: null, operation: "agent.fix", limit: "ローカルの書き込み" },
};
const sameKey = (a: { account: string | null; operation: string }, b: { account: string | null; operation: string }) => a.account === b.account && a.operation === b.operation;

/**
 * 操作ごとの上限を決める
 *
 * 会社の GitHub の merge は本番まで、など。同じアカウント×操作の上限は置き換える
 * 狭めたら、アプリが自動で頼んで待ち行列にある Agent Run を、狭めたあとの範囲で決め直す。ユーザーが頼んだ作業（質問・ボタン）は範囲で決めたものではないので、取り消さない
 */
export function setOperationLimit(
  policy: AutonomyPolicy,
  actor: Actor,
  which: Which,
  account: "つないでいる" | "つなぎ直しが要る" | "つないでいない" | "外した" | "アカウントに属さない操作",
  operation: "その Source が持つ操作" | "その Source が持たない操作",
): AutonomyPolicy {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(account !== "つないでいない" && account !== "外した", "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ");
  ensure(operation === "その Source が持つ操作", "そのアカウントの Source が持つ操作だけ");
  const key = KEYS[which];
  return { ...policy, limits: [...policy.limits.filter((entry) => !sameKey(entry, key)), key] };
}

/** 操作ごとの上限を外す（決めていない操作の扱いに戻す） */
export function clearOperationLimit(policy: AutonomyPolicy, actor: Actor, which: Which): AutonomyPolicy {
  ensure(actor.kind === "user", "ユーザーだけ");
  const key = KEYS[which];
  return { ...policy, limits: policy.limits.filter((entry) => !sameKey(entry, key)) };
}

/** アカウントを外したので、そのアカウントの上限をすべて捨てる（足し直しても、決めていないから始まる） */
export function forgetAccount(policy: AutonomyPolicy, actor: Actor, account: "会社の GitHub" | "私用の GitHub"): AutonomyPolicy {
  ensure(actor.kind === "app", "アプリだけ（アカウントを外したとき）");
  const id = account === "会社の GitHub" ? "github-work" : "github-private";
  return { ...policy, limits: policy.limits.filter((entry) => entry.account !== id) };
}

/** 自動でやってよいか（Action Item を自動で始めるか・外への書き込みを確かめずに書き込むかを、これで決める） */
function allowed(input: {
  "操作の段（Agent の作業なら、渡す道具で決まる段）": Level;
  /** 書き込む先の URI から、それを持つアカウント（origin が一致する、つないでいるアカウント）を特定できたか */
  書き込む先のアカウント: "特定できた" | "特定できない" | "アカウントに属さない操作";
  /** 特定できたアカウントの、その操作の上限（アカウントに属さない操作なら、その操作の上限） */
  その操作の上限: Level | "決めていない";
  書き込む先: "外に書き込まない" | "その Task の事実そのもの" | "ほかの対象（同じアカウントでも）" | "元の事実と違う場所に作る";
}): "自動でやる" | "ユーザーが頼む・承認する" {
  const level = input["操作の段（Agent の作業なら、渡す道具で決まる段）"];
  const limit = input.その操作の上限 === "決めていない" || input.書き込む先のアカウント === "特定できない" ? UNSET_LIMIT : input.その操作の上限;
  if (ORDER.indexOf(level) > ORDER.indexOf(limit)) return "ユーザーが頼む・承認する";
  if (input.書き込む先 === "ほかの対象（同じアカウントでも）" || input.書き込む先 === "元の事実と違う場所に作る") return "ユーザーが頼む・承認する";
  return "自動でやる";
}

const L = "操作の段（Agent の作業なら、渡す道具で決まる段）" as const;

export const decisions = {
  自動でやってよいか: {
    decide: allowed,
    cases: [
      { input: { [L]: "調べる", 書き込む先のアカウント: "アカウントに属さない操作", その操作の上限: "決めていない", 書き込む先: "外に書き込まない" }, expect: "自動でやる" },
      { input: { [L]: "ローカルの書き込み", 書き込む先のアカウント: "アカウントに属さない操作", その操作の上限: "決めていない", 書き込む先: "外に書き込まない" }, expect: "自動でやる" },
      { input: { [L]: "外への書き込み（下書き）", 書き込む先のアカウント: "特定できた", その操作の上限: "決めていない", 書き込む先: "その Task の事実そのもの" }, expect: "ユーザーが頼む・承認する" },
      { input: { [L]: "外への書き込み（下書き）", 書き込む先のアカウント: "特定できた", その操作の上限: "外への書き込み（下書き）", 書き込む先: "その Task の事実そのもの" }, expect: "自動でやる" },
      { input: { [L]: "外への書き込み（本番）", 書き込む先のアカウント: "特定できた", その操作の上限: "外への書き込み（下書き）", 書き込む先: "その Task の事実そのもの" }, expect: "ユーザーが頼む・承認する" },
      { input: { [L]: "外への書き込み（本番）", 書き込む先のアカウント: "特定できた", その操作の上限: "外への書き込み（本番）", 書き込む先: "その Task の事実そのもの" }, expect: "自動でやる" },
      { input: { [L]: "外への書き込み（本番）", 書き込む先のアカウント: "特定できた", その操作の上限: "外への書き込み（本番）", 書き込む先: "ほかの対象（同じアカウントでも）" }, expect: "ユーザーが頼む・承認する" },
      { input: { [L]: "外への書き込み（本番）", 書き込む先のアカウント: "特定できた", その操作の上限: "外への書き込み（本番）", 書き込む先: "元の事実と違う場所に作る" }, expect: "ユーザーが頼む・承認する" },
      { input: { [L]: "ローカルの書き込み", 書き込む先のアカウント: "アカウントに属さない操作", その操作の上限: "調べる", 書き込む先: "外に書き込まない" }, expect: "ユーザーが頼む・承認する" },
      { input: { [L]: "外への書き込み（本番）", 書き込む先のアカウント: "特定できない", その操作の上限: "外への書き込み（本番）", 書き込む先: "その Task の事実そのもの" }, expect: "ユーザーが頼む・承認する" },
      { input: { [L]: "外への書き込み（本番）", 書き込む先のアカウント: "特定できない", その操作の上限: "決めていない", 書き込む先: "その Task の事実そのもの" }, expect: "ユーザーが頼む・承認する" },
    ],
  },
};

export const invariants = {
  "同じアカウント×操作の上限は、1 つだけ": (policy: AutonomyPolicy) => new Set(policy.limits.map((limit) => JSON.stringify([limit.account, limit.operation]))).size === policy.limits.length,
};

export const reviewed = {
  "equivalent-states:limits=[]/limits=[{ account: github-work, operation: github.merge }]/limits=[{ account: github-private, operation: github.merge }]/limits=[{ account: なし, operation: agent.fix }]/limits=[{ account: github-work, operation: github.merge }, { account: github-private, operation: github.merge }]/limits=[{ account: github-work, operation: github.merge }, { account: なし, operation: agent.fix }]/limits=[{ account: github-private, operation: github.merge }, { account: github-work, operation: github.merge }]/limits=[{ account: github-private, operation: github.merge }, { account: なし, operation: agent.fix }]/limits=[{ account: なし, operation: agent.fix }, { account: github-work, operation: github.merge }]/limits=[{ account: なし, operation: agent.fix }, { account: github-private, operation: github.merge }]/limits=[{ account: github-work, operation: github.merge }, { account: github-private, operation: github.merge }, { account: なし, operation: agent.fix }]/limits=[{ account: github-work, operation: github.merge }, { account: なし, operation: agent.fix }, { account: github-private, operation: github.merge }]/limits=[{ account: github-private, operation: github.merge }, { account: github-work, operation: github.merge }, { account: なし, operation: agent.fix }]/limits=[{ account: github-private, operation: github.merge }, { account: なし, operation: agent.fix }, { account: github-work, operation: github.merge }]/limits=[{ account: なし, operation: agent.fix }, { account: github-work, operation: github.merge }, { account: github-private, operation: github.merge }]/limits=[{ account: なし, operation: agent.fix }, { account: github-private, operation: github.merge }, { account: github-work, operation: github.merge }]":
    "上限を持つアカウント×操作が違っても、設定の操作（決め直す・外したアカウントの上限を捨てる）は同じ。違いは、判断表「自動でやってよいか」の答えに出る",
  "indistinguishable-example:setOperationLimit:会社の_GitHub_の_merge,つなぎ直しが要る会社の_GitHub_の_merge": "つなぎ直しが要るアカウントも、つないでいるのと同じく上限を決められる（範囲の画面に並ぶので）ことを示す例",
  "anytime:setOperationLimit": "範囲はユーザーがいつでも決め直せる設定で、段階（ライフサイクル）を持たない",
  "anytime:clearOperationLimit": "範囲はユーザーがいつでも決め直せる設定で、段階（ライフサイクル）を持たない",
  "unused-field:limits": "アカウント×操作ごとの上限は、判断表「自動でやってよいか」で使う設定で、設定の操作の可否は変えない（同じアカウント×操作の上限が 1 つだけなことは、不変条件で確かめる）",
  "anytime:forgetAccount": "範囲は段階（ライフサイクル）を持たず、アカウントを外したらいつでもそのアカウントの上限を捨てる",
};

export const questions = [];

export const inputs = {
  setOperationLimit: {
    会社の_GitHub_の_merge: ["会社の GitHub の merge", "つないでいる", "その Source が持つ操作"],
    私用の_GitHub_の_merge: ["私用の GitHub の merge", "つないでいる", "その Source が持つ操作"],
    つなぎ直しが要る会社の_GitHub_の_merge: ["会社の GitHub の merge", "つなぎ直しが要る", "その Source が持つ操作"],
    外した会社の_GitHub_の_merge: ["会社の GitHub の merge", "外した", "その Source が持つ操作"],
    つないでいない会社の_GitHub_の_merge: ["会社の GitHub の merge", "つないでいない", "その Source が持つ操作"],
    Source_が持たない操作: ["会社の GitHub の merge", "つないでいる", "その Source が持たない操作"],
    Claude_Code_に依頼する: ["Claude Code に依頼する", "アカウントに属さない操作", "その Source が持つ操作"],
  },
  clearOperationLimit: { 会社の_GitHub_の_merge: ["会社の GitHub の merge"], Claude_Code_に依頼する: ["Claude Code に依頼する"] },
  forgetAccount: { 会社の_GitHub: ["会社の GitHub"], 私用の_GitHub: ["私用の GitHub"] },
};

export const links = [];

export const scenarios = {
  "初めは、どの操作の上限も決めていない（ローカルの書き込みまでを自動でやる）": [{ do: initial, by: "アプリ", expect: { limits: [] } }],
  "会社の GitHub だけ merge を自動にし、私用の GitHub は承認を待つ": [
    { do: initial, by: "アプリ" },
    { do: setOperationLimit, by: "ユーザー", input: "会社の_GitHub_の_merge", expect: { limits: [{ account: "github-work", operation: "github.merge", limit: "外への書き込み（本番）" }] } },
    { do: setOperationLimit, by: "ユーザー", input: "Claude_Code_に依頼する", expect: { limits: [{ account: "github-work", operation: "github.merge", limit: "外への書き込み（本番）" }, { account: null, operation: "agent.fix", limit: "ローカルの書き込み" }] } },
    { do: clearOperationLimit, by: "ユーザー", input: "会社の_GitHub_の_merge", expect: { limits: [{ account: null, operation: "agent.fix", limit: "ローカルの書き込み" }] } },
  ],
  "アカウントを外したら、そのアカウントの上限を捨てる（ほかのアカウント・アカウントに属さない操作の上限は残す）": [
    { do: initial, by: "アプリ" },
    { do: setOperationLimit, by: "ユーザー", input: "会社の_GitHub_の_merge" },
    { do: setOperationLimit, by: "ユーザー", input: "私用の_GitHub_の_merge" },
    { do: setOperationLimit, by: "ユーザー", input: "Claude_Code_に依頼する" },
    { do: forgetAccount, by: "アプリ", input: "会社の_GitHub", expect: { limits: [{ account: "github-private", operation: "github.merge", limit: "外への書き込み（本番）" }, { account: null, operation: "agent.fix", limit: "ローカルの書き込み" }] } },
    { do: forgetAccount, by: "ユーザー", input: "私用の_GitHub", denied: "アプリだけ（アカウントを外したとき）" },
  ],
  "上限を決められるのは、つないでいるアカウントの、その Source が持つ操作だけ": [
    { do: initial, by: "アプリ" },
    { do: setOperationLimit, by: "ユーザー", input: "外した会社の_GitHub_の_merge", denied: "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ" },
    { do: setOperationLimit, by: "ユーザー", input: "つないでいない会社の_GitHub_の_merge", denied: "アカウントへの書き込みの上限は、そのアカウントをつないでいる（つなぎ直しが要るを含む）ときだけ" },
    { do: setOperationLimit, by: "ユーザー", input: "Source_が持たない操作", denied: "そのアカウントの Source が持つ操作だけ" },
    { do: setOperationLimit, by: "ユーザー", input: "つなぎ直しが要る会社の_GitHub_の_merge", expect: { limits: [{ account: "github-work", operation: "github.merge", limit: "外への書き込み（本番）" }] } },
  ],
  "範囲を決めるのはユーザーだけ": [
    { do: initial, by: "アプリ" },
    { do: setOperationLimit, by: "アプリ", input: "会社の_GitHub_の_merge", denied: "ユーザーだけ" },
    { do: clearOperationLimit, by: "アプリ", input: "会社の_GitHub_の_merge", denied: "ユーザーだけ" },
  ],
  "初めの範囲はアプリが用意する": [{ do: initial, by: "ユーザー", denied: "アプリだけ" }],
};
