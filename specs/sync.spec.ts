import { ensure } from "@yutaura/live-spec";

/**
 * Sync
 *
 * Source の取り込み 1 つ。アカウントごと・取り込む種類ごとに 1 つ）。決まった間隔でカーソルより後の変化を取り込み、Source Item に反映する（ADR-0003）。
 * 差分を返せる Source（Gmail の historyId など）はそれを使い、返せない Source は全件を取って、前回の fingerprint と比べて変化にする（SnapshotDiffer）。どちらも「カーソルより後の変化」にそろえる。
 * アカウントごとに別々に取り込む。あるアカウントの取り込みに時間がかかっても（Slack の初めの取り込みなど）、ほかのアカウントは自分の間隔で取り込み続ける。同じアカウントの取り込みは、前の回が終わるまで次を始めない。
 * 取り込みは読むだけなので、失敗しても次の回にやり直せばよい（二重に取り込んでも、同じ事実はアカウントと uri で 1 つにまとまる）。
 * アカウント×種類ごとに 1 つだけで、見分ける値（アカウント・種類）は作ったあと変わらない。
 * 初めの取り込み（つないだとき・カーソルを捨てたとき）は、開いているもの（未読・開いている PR・保存したもの）だけを取り、過去のものはまとめて取り込まない。Slack のメンション・DM・返信は、探す窓（直近 14 日）のうち直近 3 日に動いた会話だけを届け、それより前は見たことだけ覚える（ADR-0010）。
 * 取り込む間隔は Source（GitHub・Slack・Gmail など）ごとにユーザーが選べる（値は SyncInterval。既定はどれも 1 分）。失敗が続いたら倍ずつ延ばす（上限 30 分。判断表「次に取りに行くまで」）。間隔を変えたら、待っている取り込みの次に取りに行く時刻を「最後に取り込めた時刻＋新しい間隔」に置き直す（ただし今より前にはしない）。間隔は取り込みの段階を変えない。3 回続けて取り込めなかったら、ボードに印を出して知らせる（続いた回数は取り込みの記録に残し、ここでは持たない）。
 * 取り込みが始まらないまま、次に取りに行く時刻を 10 分過ぎたら、取り込みが止まっているかもしれないと知らせる（取り込みを回す仕組みそのものが止まった・取りに行ったまま返ってこない、は失敗として数えられないため。判断表「止まっていないか」）。過ぎた時間は、アプリが起きていた間だけを数える（スリープから戻った直後に知らせないため）。
 * レールで知らせる困りごとは 1 つだけで、強い順に選ぶ（判断表「レールで知らせる困りごと」）。一度に大量に消えてユーザー待ちになったものも知らせる（確かめるまでその取り込みは進まないため）。
 * 失敗していないときも、取り込みが進んでいることを見せる。どの画面でも左のレールに、つないでいるすべての取り込みが済んでいる時刻（いちばん古い「最後に取り込めた時刻」）と、取り込んで振り分けを待っている事実の数を出す（判断表「レールに出す取り込みの様子」）。いちばん新しい時刻にしないのは、1 つの種類だけ止まっていても新しい時刻が出て、進んでいるように見えるため。
 * レールの様子を押すと、取り込みの様子の画面に移る（設定の画面とは分ける。設定は直す操作の場所で、ここは進んでいるかを確かめる場所）。終わった取り込みと、種類ごとの次に取りに行く時刻を、1 本の時間の軸に並べる。
 * そのために、取り込みの回ごとの記録（SyncRun）を、取り込みとは別に手元に残す。変化がなかった回も残す（変化がなくても取りに行けていることを確かめたいため）。画面では変化がなかった回を薄い 1 行にまとめる。
 * 取り込みの様子の画面には、振り分け待ちの数の推移も線で出す（減っているか・増えているか・止まっているかを、数 1 つより早く読めるように）。窓は 6 時間・1 時間・15 分・5 分から選べ、初めは 1 時間。
 * 推移の記録は、アプリを開き直しても残す（手元に 6 時間分だけ）。推移は、振り分け待ちの数の記録（RoutingBacklogPoint）を窓の長さに合わせた区間に分け、区間ごとに 1 点にして並べる（判断表「推移の点の間隔」「推移の点の値」）。どの窓でも点が 60〜72 個になるようにし、長い窓でも線が細かくなりすぎないようにする。
 * 画面を開いているあいだは、振り分け待ちの数が変わるたびに線の右端を伸ばす（開き直さなくても今の様子が見えるように）。窓の左端より前の点は線から外す。
 */
export type Sync = {
  /** 取り込みの段階 */
  status: Status;
  /** どのアカウントか */
  /** @ref account */
  accountId: string;
  /** 何を取り込むか（Gmail の受信箱・GitHub の通知・Slack の保存したもの・Slack のメンション・DM・返信 など） */
  stream: string;
  /** どこまで取り込んだか（Source ごとの形。まだ一度も取り込んでいなければ null で、初めの取り込みをする） */
  cursor: unknown;
  /** 次に取りに行く時刻 */
  nextRunAt: string;
  /** 最後に取り込めた時刻（取り込めた・大量に消えたのを確かめて反映したときに進める。まだ一度も取り込めていなければ null） */
  lastSucceededAt: string | null;
  /** 最後に失敗した理由（うまくいったら消す） */
  lastError: SyncError | "トークンが通らない" | null;
  /** 最後に失敗したときに Source が言った理由のコード（Slack の missing_argument など）。理由が同じ「Source のエラー」でも直し方はコードで違うので、画面に出して原因を追えるようにする。トークンや本文を含まない短いコードだけを持ち、言わなければ null。うまくいったら消す */
  errorCode: string | null;
};

/** 取り込めなかった理由。想定外の応答（形に合わない・全件取得の途中でページが切れた）も、成功とは扱わない（fail closed） */
export type SyncError = "回数の上限" | "ネットワーク" | "Source のエラー" | "想定外の応答";

export const Status = {
  /** 次の回を待っている */
  waiting: "待っている",
  /** 取り込んでいる */
  running: "取り込んでいる",
  /** 一度に大量に消えたので、反映を止めてユーザーに確かめている（権限の範囲が変わって空の一覧が返った などで、まとめて消さないため） */
  confirming: "ユーザー待ち",
  /** アカウントのつなぎ直しが要るので止めている（つなぎ直したら再開する） */
  paused: "止めている",
  /** アカウントを外したので、取り込まない（カーソルは残し、戻してつないだら続きから取り込む） */
  removed: "外した",
} as const;
export type Status = (typeof Status)[keyof typeof Status];

type Actor = { kind: "app" } | { kind: "source" } | { kind: "user" };

/** アプリ: 時刻が来たら取りに行く・アカウントの変化を伝える。Source: 取りに行った結果（Source の応答を、アプリが記録する） */
export const actors: Record<string, Actor> = {
  アプリ: { kind: "app" },
  Source: { kind: "source" },
  ユーザー: { kind: "user" },
};

const NOW = "2026-11-28T00:00:00Z";

/** アカウントをつないだので、取り込みを始める（すぐ初めの取り込みをする） */
export function initial(actor: Actor): Sync {
  ensure(actor.kind === "app", "アプリだけ");
  return { status: "待っている", accountId: "gmail-private", stream: "受信箱", cursor: null, nextRunAt: NOW, lastSucceededAt: null, lastError: null, errorCode: null };
}

/** 次に取りに行く時刻が来たので、取り込む */
export function start(sync: Sync, actor: Actor, timing: "時刻を過ぎた" | "まだ"): Sync {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(sync.status === "待っている", "待っているときだけ");
  ensure(timing === "時刻を過ぎた", "次に取りに行く時刻を過ぎたときだけ");
  return { ...sync, status: "取り込んでいる" };
}

/**
 * 取り込めた（カーソルを進め、次の回は決まった間隔のあと）
 *
 * カーソルを進めるのは、変化を Source Item に反映するのと同じときだけ（反映だけが失敗して、カーソルだけ進むと取りこぼすため）。全件取得の Source は、全件が取れたときだけ取り込めたとする。
 * カーソルを捨てたあとの初めの取り込みでは、このアカウント×種類で「あり」の Source Item と突き合わせ、今回届かなかったものは消えた（範囲の外）にする（捨てている間に閉じた・消えたものを取りこぼさないため）。
 * 消えたことにするのは、同じアカウントのどの種類にも見えなくなった事実だけ（受信箱から外れてもラベルに残っていれば消さない。どの種類に見えているかは Source Item の側で持つ）。
 * 一度に大量に消えた（判断表「一度に大量に消えたか」）なら、反映もカーソルも止めて、ユーザーに確かめる。
 */
export function succeed(sync: Sync, actor: Actor, removal: "ふつう" | "一度に大量に消えた"): Sync {
  ensure(actor.kind === "source", "Source だけ");
  ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  if (removal === "一度に大量に消えた") return { ...sync, status: "ユーザー待ち" };
  return { ...sync, status: "待っている", cursor: { historyId: "12345" }, nextRunAt: "2026-11-28T00:01:00Z", lastSucceededAt: NOW, lastError: null, errorCode: null };
}

/**
 * 取り込めなかった（回数の上限・ネットワーク・Source のエラー・想定外の応答）
 *
 * カーソルは進めない。回数の上限なら、Source が言った時刻まで待つ。それ以外は、決まった間隔のあとにやり直す。
 * Source が理由のコードを言ったら、それも残す（言わなければ消す）。知らせるときは、待てば直りそうか（判断表「待てば直るか」）も添える。Source のエラーと想定外の応答は、同じ求め方を繰り返しても同じように断られやすいので、「しばらくすると取りに行く」とだけ言って待たせない。
 */
export function fail(sync: Sync, actor: Actor, error: SyncError): Sync {
  ensure(actor.kind === "source", "Source だけ");
  ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "待っている", nextRunAt: error === "回数の上限" ? "2026-11-28T00:15:00Z" : "2026-11-28T00:01:00Z", lastError: error, errorCode: error === "Source のエラー" ? "missing_argument" : null };
}

/**
 * カーソルが古すぎて使えない（Gmail の historyId が期限切れ など）・保存したカーソルが読めない
 *
 * カーソルを捨て、初めの取り込みからやり直す（取りこぼさないため）。
 */
export function resetCursor(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "source", "Source だけ");
  ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "待っている", cursor: null, nextRunAt: NOW };
}

/** ユーザーが、大量に消えたのを確かめて反映する（本当に消えた）。カーソルを進める */
export function confirmRemoval(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(sync.status === "ユーザー待ち", "ユーザー待ちのときだけ");
  return { ...sync, status: "待っている", cursor: { historyId: "12345" }, nextRunAt: "2026-11-28T00:01:00Z", lastSucceededAt: NOW, lastError: null, errorCode: null };
}

/**
 * ユーザーが、大量に消えたのは間違いだとする
 *
 * 反映せず、カーソルも進めず、取り込みを止める。範囲や権限を直してつなぎ直したら再開する。そのまま次の回にやり直すと、同じ消え方を確かめ続けるだけになるため
 */
export function rejectRemoval(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(sync.status === "ユーザー待ち", "ユーザー待ちのときだけ");
  return { ...sync, status: "止めている", lastError: "想定外の応答" };
}

/** トークンが通らなかった（アカウントを、つなぎ直しが要るにする） */
export function reject(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "source", "Source だけ");
  ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "止めている", lastError: "トークンが通らない" };
}

/** 取り込んでいる間にアプリが止まった（起動したときに、取り込んでいるのまま残っていた）。カーソルは進めずに、すぐやり直す */
export function interrupt(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(sync.status === "取り込んでいる", "取り込んでいるときだけ");
  return { ...sync, status: "待っている", nextRunAt: NOW };
}

/**
 * アカウントをつなぎ直したので、再開する
 *
 * すぐ取りに行く。Account の「つなぐ」からの反応
 */
export function resume(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(sync.status === "止めている", "止めているときだけ");
  return { ...sync, status: "待っている", nextRunAt: NOW };
}

/**
 * アカウントを外した・取り込む種類を範囲から外したので、取り込みを止める
 *
 * Account の「外す」「範囲を変える」からの反応。カーソルは残す
 */
export function end(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(sync.status !== "外した", "外していないときだけ");
  return { ...sync, status: "外した" };
}

/** 外したアカウントを戻してつないだので、続きから取り込む（Account の「つなぐ」からの反応）。範囲に戻した種類なら、続けて rescope でカーソルを捨て、初めの取り込みからやり直す（Account の「範囲を変える」からの反応） */
export function restart(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(sync.status === "外した", "外したときだけ");
  return { ...sync, status: "待っている", nextRunAt: NOW };
}

/**
 * 取り込む範囲が変わった
 *
 * 広げた）ので、カーソルを捨てて初めの取り込みからやり直す（新しい範囲の、前から開いているものを取り込むため。Account の「範囲を変える」からの反応
 */
export function rescope(sync: Sync, actor: Actor): Sync {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(sync.status === "待っている" || sync.status === "止めている", "待っている・止めているときだけ");
  return { ...sync, cursor: null, nextRunAt: NOW };
}

export const inputs = {
  start: { 時刻を過ぎた: ["時刻を過ぎた"], まだ: ["まだ"] },
  succeed: { ふつう: ["ふつう"], 大量に消えた: ["一度に大量に消えた"] },
  fail: { 回数の上限: ["回数の上限"], ネットワーク: ["ネットワーク"], "Source のエラー": ["Source のエラー"], 想定外の応答: ["想定外の応答"] },
};

export const invariants = {
  "見分ける値（アカウント・種類）は、作ったあと変わらない": (before: Sync, after: Sync) => before.accountId === after.accountId && before.stream === after.stream,
};

export const links = [
  { from: succeed, to: "source-item", label: "カーソルより後の変化を、Source Item に反映する（取り込む・変わる・消える・また現れる）。一度に大量に消えたなら、確かめるまで反映しない" },
  { from: confirmRemoval, to: "source-item", label: "確かめた変化を、Source Item に反映する" },
  { from: reject, to: "account", action: "reject", label: "アカウントを、つなぎ直しが要るにする（理由: トークンが通らない）" },
];

/** 次に取りに行くまで（Source ごとの決まった間隔を、失敗が続いたら倍ずつ延ばす。上限 30 分） */
function nextInterval(input: { 決まった間隔: number; 続けて失敗した回数: number }): number {
  return Math.min(input.決まった間隔 * 2 ** input.続けて失敗した回数, 30);
}

/** 一度に大量に消えたか（10 件以上で、あった件数の 5 割以上が一度に消えた） */
function massRemoval(input: { あった件数: number; 消えた件数: number }): "ふつう" | "一度に大量に消えた" {
  return input.消えた件数 >= 10 && input.消えた件数 * 2 >= input.あった件数 ? "一度に大量に消えた" : "ふつう";
}

/** 取り込めないことを知らせるか */
function notifyFailure(input: { 続けて失敗した回数: number; 理由: SyncError | "トークンが通らない" }): "知らせる" | "知らせない" {
  if (input.理由 === "トークンが通らない") return "知らせる";
  return input.続けて失敗した回数 >= 3 ? "知らせる" : "知らせない";
}

/** 止まっていないか（止めている・ユーザー待ち・外したものは、ほかの知らせで分かるので数えない） */
function stalled(input: { 段階: Status; 次に取りに行く時刻を過ぎてから: number }): "知らせる" | "知らせない" {
  if (input.段階 === "止めている" || input.段階 === "ユーザー待ち" || input.段階 === "外した") return "知らせない";
  return input.次に取りに行く時刻を過ぎてから >= 10 ? "知らせる" : "知らせない";
}

type Trouble = "AI を設定するまで止めている" | "つなぎ直しが要る" | "一度に大量に消えた" | "取り込めない" | "止まっているかもしれない" | "なし";

/** レールで知らせる困りごと（当てはまるもののうち、いちばん強いもの。なしなら判断表「レールに出す取り込みの様子」を出す） */
function railTrouble(input: { AIが使えない: boolean; つなぎ直しが要る: boolean; 大量に消えた: boolean; 取り込めない: boolean; 止まっている: boolean }): Trouble {
  if (input.AIが使えない) return "AI を設定するまで止めている";
  if (input.つなぎ直しが要る) return "つなぎ直しが要る";
  if (input.大量に消えた) return "一度に大量に消えた";
  if (input.取り込めない) return "取り込めない";
  if (input.止まっている) return "止まっているかもしれない";
  return "なし";
}

type RailInput = {
  /** つないでいるアカウントの、取り込みの数 */
  取り込みの数: number;
  /** まだ一度も取り込めていない取り込みがあるか */
  初めの取り込みを待つもの: "あり" | "なし";
  /** つないでいるすべての取り込みのうち、いちばん古い「最後に取り込めた時刻」（画面では時刻だけ、今日でなければ日付も付ける） */
  いちばん古い最後に取り込めた時刻: string;
  /** 取り込んで、振り分けを待っている事実の数 */
  振り分け待ち: number;
};

/**
 * レールに出す取り込みの様子（知らせる失敗・つなぎ直しが要る・AI を設定するまで止めている、のどれもないとき）
 *
 * 振り分けは AI に届かないあいだ進まないので、待っている数も一緒に出す（取り込めているのに Task が増えないわけが分かるように）
 */
function railStatus(input: RailInput): string {
  if (input.取り込みの数 === 0) return "アカウントをつなぐと取り込みを始めます";
  const synced = input.初めの取り込みを待つもの === "あり" ? "初めの取り込みをしています" : `${input.いちばん古い最後に取り込めた時刻} に取り込みました`;
  return input.振り分け待ち > 0 ? `${synced}・振り分け待ち ${input.振り分け待ち} 件` : synced;
}

const noTrouble = { AIが使えない: false, つなぎ直しが要る: false, 大量に消えた: false, 取り込めない: false, 止まっている: false };

/** 待てば直るか（知らせるときに、しばらくすると取りに行くと言ってよいか） */
function recoversByWaiting(input: { 理由: SyncError }): "待てば直る" | "直らないかもしれない" {
  return input.理由 === "回数の上限" || input.理由 === "ネットワーク" ? "待てば直る" : "直らないかもしれない";
}

type TrendWindow = "6 時間" | "1 時間" | "15 分" | "5 分";

/** 推移の点の間隔（秒）。窓の長さによらず点を 60〜72 個にする */
function trendStep(input: { 窓: TrendWindow }): number {
  return { "6 時間": 300, "1 時間": 60, "15 分": 15, "5 分": 5 }[input.窓];
}

/**
 * 推移の点の値（区間ごとに 1 点）
 *
 * 区間の中で数えていれば、区間の最後に数えた数にする（区間の終わりの様子に合わせる）。数えていない区間は、前の点と同じにする（数は変わったときに数えるので、数えていないあいだは変わっていない）。
 * 窓の中で一度も数える前の区間（アプリを起動した直後など）は点を出さない（0 件と取り違えないため）。
 * 前の点があるとは、直前まで数え続けていた（2 分以内に数えた）こと。アプリを閉じていたあいだは、閉じる前の数を引き延ばさずに点を出さない。
 */
function trendPoint(input: { 区間の中で数えた: "あり" | "なし"; 前の点: "あり" | "なし" }): "区間の最後に数えた数" | "前の点と同じ" | "出さない" {
  if (input.区間の中で数えた === "あり") return "区間の最後に数えた数";
  return input.前の点 === "あり" ? "前の点と同じ" : "出さない";
}

export const decisions = {
  推移の点の間隔: {
    decide: trendStep,
    cases: [
      { input: { 窓: "6 時間" }, expect: 300 },
      { input: { 窓: "1 時間" }, expect: 60 },
      { input: { 窓: "15 分" }, expect: 15 },
      { input: { 窓: "5 分" }, expect: 5 },
    ],
  },
  推移の点の値: {
    decide: trendPoint,
    cases: [
      { input: { 区間の中で数えた: "あり", 前の点: "あり" }, expect: "区間の最後に数えた数" },
      { input: { 区間の中で数えた: "あり", 前の点: "なし" }, expect: "区間の最後に数えた数" },
      { input: { 区間の中で数えた: "なし", 前の点: "あり" }, expect: "前の点と同じ" },
      { input: { 区間の中で数えた: "なし", 前の点: "なし" }, expect: "出さない" },
    ],
  },
  止まっていないか: {
    decide: stalled,
    cases: [
      { input: { 段階: "待っている", 次に取りに行く時刻を過ぎてから: 1 }, expect: "知らせない" },
      { input: { 段階: "待っている", 次に取りに行く時刻を過ぎてから: 10 }, expect: "知らせる" },
      { input: { 段階: "取り込んでいる", 次に取りに行く時刻を過ぎてから: 9 }, expect: "知らせない" },
      { input: { 段階: "取り込んでいる", 次に取りに行く時刻を過ぎてから: 25 }, expect: "知らせる" },
      { input: { 段階: "ユーザー待ち", 次に取りに行く時刻を過ぎてから: 60 }, expect: "知らせない" },
      { input: { 段階: "止めている", 次に取りに行く時刻を過ぎてから: 60 }, expect: "知らせない" },
    ],
  },
  レールで知らせる困りごと: {
    decide: railTrouble,
    cases: [
      { input: noTrouble, expect: "なし" },
      { input: { ...noTrouble, AIが使えない: true, つなぎ直しが要る: true }, expect: "AI を設定するまで止めている" },
      { input: { ...noTrouble, つなぎ直しが要る: true, 大量に消えた: true }, expect: "つなぎ直しが要る" },
      { input: { ...noTrouble, 大量に消えた: true, 取り込めない: true }, expect: "一度に大量に消えた" },
      { input: { ...noTrouble, 取り込めない: true, 止まっている: true }, expect: "取り込めない" },
      { input: { ...noTrouble, 止まっている: true }, expect: "止まっているかもしれない" },
    ],
  },
  レールに出す取り込みの様子: {
    decide: railStatus,
    cases: [
      { input: { 取り込みの数: 0, 初めの取り込みを待つもの: "なし", いちばん古い最後に取り込めた時刻: "", 振り分け待ち: 0 }, expect: "アカウントをつなぐと取り込みを始めます" },
      { input: { 取り込みの数: 3, 初めの取り込みを待つもの: "あり", いちばん古い最後に取り込めた時刻: "", 振り分け待ち: 0 }, expect: "初めの取り込みをしています" },
      { input: { 取り込みの数: 3, 初めの取り込みを待つもの: "なし", いちばん古い最後に取り込めた時刻: "9:02", 振り分け待ち: 0 }, expect: "9:02 に取り込みました" },
      { input: { 取り込みの数: 3, 初めの取り込みを待つもの: "なし", いちばん古い最後に取り込めた時刻: "11/30 18:40", 振り分け待ち: 0 }, expect: "11/30 18:40 に取り込みました" },
      { input: { 取り込みの数: 3, 初めの取り込みを待つもの: "なし", いちばん古い最後に取り込めた時刻: "9:02", 振り分け待ち: 12 }, expect: "9:02 に取り込みました・振り分け待ち 12 件" },
    ],
  },
  次に取りに行くまで: {
    decide: nextInterval,
    cases: [
      { input: { 決まった間隔: 1, 続けて失敗した回数: 0 }, expect: 1 },
      { input: { 決まった間隔: 1, 続けて失敗した回数: 3 }, expect: 8 },
      { input: { 決まった間隔: 5, 続けて失敗した回数: 4 }, expect: 30 },
    ],
  },
  一度に大量に消えたか: {
    decide: massRemoval,
    cases: [
      { input: { あった件数: 100, 消えた件数: 3 }, expect: "ふつう" },
      { input: { あった件数: 12, 消えた件数: 9 }, expect: "ふつう" },
      { input: { あった件数: 100, 消えた件数: 60 }, expect: "一度に大量に消えた" },
      { input: { あった件数: 20, 消えた件数: 20 }, expect: "一度に大量に消えた" },
      { input: { あった件数: 100, 消えた件数: 30 }, expect: "ふつう" },
    ],
  },
  取り込めないことを知らせるか: {
    decide: notifyFailure,
    cases: [
      { input: { 続けて失敗した回数: 1, 理由: "ネットワーク" }, expect: "知らせない" },
      { input: { 続けて失敗した回数: 3, 理由: "ネットワーク" }, expect: "知らせる" },
      { input: { 続けて失敗した回数: 1, 理由: "トークンが通らない" }, expect: "知らせる" },
    ],
  },
  待てば直るか: {
    decide: recoversByWaiting,
    cases: [
      { input: { 理由: "回数の上限" }, expect: "待てば直る" },
      { input: { 理由: "ネットワーク" }, expect: "待てば直る" },
      { input: { 理由: "Source のエラー" }, expect: "直らないかもしれない" },
      { input: { 理由: "想定外の応答" }, expect: "直らないかもしれない" },
    ],
  },
};

export const questions = [
  { ask: "止まっているかもしれないとき、アプリの中から取り込みの仕組みを起こし直す操作（「今すぐ取り込む」とは別）が要るか？ 今は、動き出さなければアプリを開き直すよう案内するだけ", about: start },
  { ask: "推移から、減る速さと「このままだとあと何時間で終わるか」の見込みも出すか？ 今は線と今の数だけ" },
];

export const scenarios = {
  "一度に大量に消えたら、反映を止めてユーザーに確かめる": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "Source", input: "大量に消えた", expect: { status: "ユーザー待ち", cursor: null } },
    { do: start, by: "アプリ", input: "時刻を過ぎた", denied: "待っているときだけ" },
    { do: confirmRemoval, by: "Source", denied: "ユーザーだけ" },
    { do: rejectRemoval, by: "アプリ", denied: "ユーザーだけ" },
    { do: rejectRemoval, by: "ユーザー", expect: { status: "止めている", lastError: "想定外の応答" } },
    { do: resume, by: "アプリ" },
    { do: rejectRemoval, by: "ユーザー", denied: "ユーザー待ちのときだけ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "Source", input: "大量に消えた" },
    { do: confirmRemoval, by: "ユーザー", expect: { status: "待っている", lastError: null } },
    { do: confirmRemoval, by: "ユーザー", denied: "ユーザー待ちのときだけ" },
  ],
  "時刻が来たら取り込み、カーソルを進める": [
    { do: initial, by: "アプリ", expect: { status: "待っている", cursor: null } },
    { do: start, by: "アプリ", input: "まだ", denied: "次に取りに行く時刻を過ぎたときだけ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた", expect: { status: "取り込んでいる" } },
    { do: start, by: "アプリ", input: "時刻を過ぎた", denied: "待っているときだけ" },
    { do: succeed, by: "Source", input: "ふつう", expect: { status: "待っている", lastError: null, lastSucceededAt: "2026-11-28T00:00:00Z" } },
  ],
  "回数の上限なら、Source が言った時刻まで待つ": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: fail, by: "Source", input: "回数の上限", expect: { status: "待っている", lastError: "回数の上限" } },
  ],
  "ネットワークが切れていたら、次の回にやり直す": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: fail, by: "Source", input: "ネットワーク", expect: { status: "待っている", lastError: "ネットワーク", lastSucceededAt: null } },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "Source", input: "ふつう", expect: { lastError: null } },
  ],
  "カーソルが古すぎたら、初めの取り込みからやり直す": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "Source", input: "ふつう" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: resetCursor, by: "Source", expect: { cursor: null } },
  ],
  "トークンが切れたら止め、つなぎ直したら再開する": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: reject, by: "Source", expect: { status: "止めている", lastError: "トークンが通らない" } },
    { do: start, by: "アプリ", input: "時刻を過ぎた", denied: "待っているときだけ" },
    { do: resume, by: "Source", denied: "アプリだけ" },
    { do: resume, by: "アプリ", expect: { status: "待っている" } },
    { do: resume, by: "アプリ", denied: "止めているときだけ" },
  ],
  "形に合わない応答・途中で切れた全件取得は、取り込めたとは扱わない": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: fail, by: "Source", input: "想定外の応答", expect: { status: "待っている", lastError: "想定外の応答", errorCode: null } },
  ],
  "Source のエラーなら、Source が言った理由のコードを残し、取り込めたら消す": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: fail, by: "Source", input: "Source のエラー", expect: { status: "待っている", lastError: "Source のエラー", errorCode: "missing_argument" } },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "Source", input: "ふつう", expect: { lastError: null, errorCode: null } },
  ],
  "取り込んでいる間にアプリが止まったら、起動したときにやり直す": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: interrupt, by: "Source", denied: "アプリだけ" },
    { do: interrupt, by: "アプリ", expect: { status: "待っている" } },
    { do: interrupt, by: "アプリ", denied: "取り込んでいるときだけ" },
  ],
  "外したアカウントを戻したら、続きから取り込む": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "Source", input: "ふつう" },
    { do: restart, by: "アプリ", denied: "外したときだけ" },
    { do: end, by: "アプリ", expect: { status: "外した", cursor: { historyId: "12345" } } },
    { do: rescope, by: "アプリ", denied: "待っている・止めているときだけ" },
    { do: restart, by: "Source", denied: "アプリだけ" },
    { do: restart, by: "アプリ", expect: { status: "待っている", cursor: { historyId: "12345" } } },
  ],
  "取り込む範囲を広げたら、初めの取り込みからやり直す": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: rescope, by: "アプリ", denied: "待っている・止めているときだけ" },
    { do: succeed, by: "Source", input: "ふつう" },
    { do: rescope, by: "Source", denied: "アプリだけ" },
    { do: rescope, by: "アプリ", expect: { cursor: null } },
  ],
  "範囲から外した種類は止め、戻したら初めの取り込みからやり直す": [
    { do: initial, by: "アプリ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "Source", input: "ふつう" },
    { do: end, by: "アプリ", expect: { status: "外した" } },
    { do: start, by: "アプリ", input: "時刻を過ぎた", denied: "待っているときだけ" },
    { do: restart, by: "アプリ", expect: { status: "待っている" } },
    { do: rescope, by: "アプリ", expect: { cursor: null } },
  ],
  "アカウントを外したら、取り込みを止める": [
    { do: initial, by: "アプリ" },
    { do: end, by: "Source", denied: "アプリだけ" },
    { do: end, by: "アプリ", expect: { status: "外した" } },
    { do: end, by: "アプリ", denied: "外していないときだけ" },
    { do: resume, by: "アプリ", denied: "止めているときだけ" },
  ],
  "取り込みを始めるのはアプリだけ": [{ do: initial, by: "Source", denied: "アプリだけ" }],
  "取り込みの結果を返すのは Source だけ": [
    { do: initial, by: "アプリ" },
    { do: start, by: "Source", input: "時刻を過ぎた", denied: "アプリだけ" },
    { do: start, by: "アプリ", input: "時刻を過ぎた" },
    { do: succeed, by: "アプリ", input: "ふつう", denied: "Source だけ" },
    { do: fail, by: "アプリ", input: "ネットワーク", denied: "Source だけ" },
    { do: resetCursor, by: "アプリ", denied: "Source だけ" },
    { do: reject, by: "アプリ", denied: "Source だけ" },
    { do: succeed, by: "Source", input: "ふつう" },
    { do: succeed, by: "Source", input: "ふつう", denied: "取り込んでいるときだけ" },
    { do: fail, by: "Source", input: "ネットワーク", denied: "取り込んでいるときだけ" },
    { do: resetCursor, by: "Source", denied: "取り込んでいるときだけ" },
    { do: reject, by: "Source", denied: "取り込んでいるときだけ" },
  ],
};

export const reviewed = {
  "ignores-input:fail": "どの理由でも、カーソルを進めずに次の回にやり直す。理由は記録と知らせ（判断表「取り込めないことを知らせるか」）に使い、待つ時間は判断表「次に取りに行くまで」と、回数の上限なら Source が言った時刻で決まる",
  "unused-field:stream": "見分けるための値で、操作の可否は変えない。作ったあと変わらないことを、不変条件で確かめるために読んでいる",
};

