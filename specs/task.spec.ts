import { ensure } from "@yutaura/live-spec";
import type { ActionItem } from "./action-item.spec.ts";
import type { CompletionEffect } from "./completion-effect.spec.ts";
import type { TaskActivity } from "./task-activity.value.ts";
import type { ActionDefinition, Arrangement } from "./action-definition.value.ts";
import type { DueDate } from "./due-date.value.ts";
import type { Schedule } from "./recurring-task.spec.ts";

/**
 * Task（自分がやること）。カンバンのどの列に出るかを status で持つ。
 * Task は、自分がやると決まったものだけ（確信が高く自動で作った・提案を受け入れた・手で足した・定期の Task から作った・切り出した）。迷ったものは Task にせず、提案（task-proposal）にする（ADR-0025）。
 * 届いた事実が求める作業は、新しい Task を作るより、既存の Task の計画に足す方に倒す（Task の数を必要以上に増やさない）。間違えたら、切り出す・まとめるで直す。
 * 次にやることの計画（plan）と、その中の Action Item は、Task の中にある。Action Item 1 つの進み方は action-item に書く。
 * Task は Source Item の状態を写さない。Source Item に起きたこと（PR が merge された・元の項目がなくなった など）は、
 * 「やり終えた」「やらないことにした」という Task の言葉に置き換えてから、Task を終える。
 * 画面の操作は、AI（Decisions・Generation）の答えを待たずに返す。操作そのもの（選んだ・受け入れた・外した など）を先に保存し、AI に頼む処理（計画を立てる・立て直す、選んでから考える選択肢の先を書く、事実が外れたあとの見直し、定期の Task の下書き、優先度の判定）は後から行う。
 * 後から行っている間は、ボードと Task の画面でその Task を「処理中」と見せ（保存しない。アプリを閉じれば処理も止まるので、起動したときに残っていてはいけない）、終わったら画面に知らせる。
 * 後から行う処理が書けなかった・AI に届かなかったときは、黙って何もしないことはせず、Task の今の状況に「できなかった。もう一度頼む」と書く（noteAiFailed。更新マークが付く。fail closed）。
 */
export type Task = {
  /** 列。ユーザーの判断と、Task の言葉に置き換えた出来事でだけ変わる。AI の作業では変わらない */
  status: Status;
  /** どう終わったか。終わったときだけ持つ */
  closure: Closure | null;
  /** 完了待ちに入ったときの理由（完了待ちのときだけ。すべて書き込めたら、この理由のまま終える） */
  pendingReason: CompleteReason | null;
  /** 完了条件。計画の中の、完了条件の印が付いた Action Item から決まる */
  completion: Completion;
  /** Task を見分ける ID */
  id: string;
  /**
   * 画面で Task を指す番号（#12 のように見せる。ボードのカードと Task の画面の見出しに出す）。
   * 作った順に 1 から振り、あとから変えない。ほかの Task と重ならない（作るときに、それまでの最大に 1 を足す）。
   * ID とは別に持つ理由: ID は重ならないことだけを決めた長い文字列で、人が口にしたり覚えたりできないため
   */
  number: number;
  /** 何をするか（Source の言葉ではなく、自分にとっての意味で） */
  title: string;
  /** 今の状況と次の一手 */
  brief: string | null;
  /** 次にやることの計画 */
  plan: Plan | null;
  /** 期日（ない・分からなければ null）。事実から Generation が読み取り、ユーザーが直すこともできる。優先度の材料になる */
  due: DueDate | null;
  /** 自分の返事が他の人を止めているか（PR のレビュー・返信するだけのもの・自分がブロッカーになっているもの）。事実から Decisions が判定する。優先度の材料になる。Decisions が迷った・断ったときは、後回しにしないよう止めているとみなす */
  blocksOthers: boolean;
  /** この Task についての事実（Source Item）。事実とのつながりの持ち主は Task（振り分けが決めて、Task に持たせる）。1 つの事実を、いくつの Task が持ってもよい。事実が変わっても Task は直接は動かず、変化を受け取って Task の言葉に置き換える */
  sourceItemIds: string[];
  /** 定期の Task から作ったなら、どの決まりのどの回か（回は予定日 "YYYY-MM-DD"。作っていなければ null）。同じ決まりの同じ回は、Task が 1 つまで */
  /** @ref recurring-task */
  recurrence: { recurringTaskId: string; occurrence: string } | null;
  /** AI が「定期の Task にしませんか」と置いた下書き（なければ null）。決まりを作るのは、ユーザーが承認してから。承認の画面では、ひな形の Action Item（自動でやるものも）まで見せる */
  recurringDraft: { title: string; rule: Schedule; template: ActionDefinition[] } | null;
  /** Task に起きた出来事（起きた順、足すだけ）。Task の項目を変える操作のたびに、出来事を 1 つ足す。ユーザーに見せる記録で、ほかの集約はこれを読んで反応しない（反応は links で書く） */
  history: TaskActivity[];
  /** ユーザーが最後に Task を見た時刻（まだ一度も見ていなければ null で、新着の印を出す）。更新マーク・新着・最近片付いたものは、保存せず、履歴とこの時刻から導いて見せる（判断表「更新マークと新着」）。見ても、最後に変えた日時は変えない */
  lastSeenAt: string | null;
  /** 作った日時・最後に変えた日時 */
  createdAt: string;
  updatedAt: string;
};

/**
 * 計画（Action Item の並び）。並べ方で、いつ Action Item に番が来るかが決まる。
 * 分かれ道で選んで差し込んだ先は「枝」として持ち、選び直したら、前の枝は取りやめた枝として残す（済んだことは消さない）。
 */
export type Plan = {
  /** 並べ方 */
  type: Arrangement;
  /** 並べる Action Item・入れ子の並び・分かれ道で差し込んだ枝・完了したときにすること */
  items: Array<ActionItem | Plan | Branch | CompletionEffect>;
};

/** 分かれ道で選んで差し込んだ枝 */
export type Branch = {
  type: "branch";
  /** どの分かれ道の Action Item で選んだか */
  decisionId: string;
  /** 選んだ選択肢の名前 */
  option: string;
  /** 進めているか、選び直して取りやめたか */
  state: "進めている" | "取りやめた";
  /** 差し込んだ並び（選んでから考える選択肢なら、AI が考えるまで空） */
  plan: Plan | null;
};

export const Status = {
  /** やること */
  todo: "やること",
  /** 完了待ち。やり終えたが、完了したときにすることがある。チェックリスト（初めは ☑、個別に外せる）を確かめて完了のボタンを押し、すべて書き込めたら終わる。書き込めなかったものは、ここに残ってやり直せる */
  awaiting: "完了待ち",
  /** 終わった。どう終わったかは closure に持つ */
  closed: "終わった",
} as const;
export type Status = (typeof Status)[keyof typeof Status];

export const Completion = {
  /** 完了条件がまだ決まっていない（計画を立てる前・選んでから考える選択肢の先がまだ・まだ選んでいない分かれ道に、先が決まっていない選択肢がある） */
  undetermined: "未定",
  /** 完了条件が決まっていて、まだ満たしていない */
  pending: "まだ",
  /** 完了条件をすべて満たした（選んだ分かれ道は選んだ枝の、まだ選んでいない分かれ道はすべての枝の完了条件を満たした） */
  satisfied: "満たした",
} as const;
export type Completion = (typeof Completion)[keyof typeof Completion];

/** どう終わったか */
export type Closure =
  /** やり終えた。完了の列に出る */
  | { outcome: "done"; reason: CompleteReason }
  /** やらないことにした。ボードには出ない */
  | { outcome: "dismissed"; reason: DismissReason }
  /** 別の Task にまとめた（事実と、まだの Action Item は、まとめ先に移した）。作業はまとめ先で続くので、完了の列には出さない（やらないことにした Task と同じく、ボードに出ない）。まとめ先の Task の履歴に残し、そこから開ける */
  | { outcome: "merged"; into: string };

export const CompleteReason = {
  /** 自分で完了にした */
  byUser: "自分で完了にした",
  /** 完了条件をすべて満たした */
  criteriaMet: "完了条件を満たした",
} as const;
export type CompleteReason = (typeof CompleteReason)[keyof typeof CompleteReason];

export const DismissReason = {
  /** 自分で片付けた（削除も含む） */
  byUser: "自分で片付けた",
  /** 絞り込みの外になった */
  filteredOut: "絞り込みの外になった",
  /** 事実の変化から、もう要らなくなったと判定した（PR が merge されずに閉じた・元の項目がなくなった など） */
  noLongerNeeded: "もう要らなくなった",
} as const;
export type DismissReason = (typeof DismissReason)[keyof typeof DismissReason];

type Actor = { kind: "user" } | { kind: "sync" } | { kind: "agent" } | { kind: "app" };
const isOpen = (task: Task) => task.status === "やること";


const BY: Record<Actor["kind"], TaskActivity["by"]> = { user: "ユーザー", agent: "AI", sync: "同期", app: "アプリ" };

/** 出来事を 1 つ足す（Task の項目を変える操作は、どれもこれを通す） */
function noted(task: Task, actor: Actor, kind: TaskActivity["kind"], changes: TaskActivity["changes"], cause: string | null = null): Task {
  return { ...task, history: [...task.history, { kind, by: BY[actor.kind], occurredAt: "2026-11-28T00:00:00Z", changes, cause }] };
}

/** Task のでき方 */
type Origin = "事実から自動で作った" | "提案を受け入れた" | "手で足した" | "定期の Task から作った" | "切り出した";

const CREATED_BY: Record<Origin, Actor["kind"]> = {
  事実から自動で作った: "agent",
  提案を受け入れた: "user",
  手で足した: "user",
  "定期の Task から作った": "app",
  切り出した: "user",
};

/**
 * Task を作る
 *
 * 確信が高い事実からは AI が、提案を受け入れた・手で足した・切り出したときはユーザーが、定期の Task の回はアプリが作る。どれも、できた時点でやること（やると決まったものだけを Task にするので、仕分ける段階を持たない）。
 */
export function initial(actor: Actor, origin: Origin): Task {
  ensure(actor.kind === CREATED_BY[origin], "事実から自動で作るのは AI、提案を受け入れる・手で足す・切り出すのはユーザー、定期の Task の回はアプリだけ");
  return { ...created, history: [{ kind: "できた", by: BY[actor.kind], occurredAt: "2026-11-28T00:00:00Z", changes: [], cause: origin }] };
}

const created: Task = {
  status: "やること",
  closure: null,
  pendingReason: null,
  completion: "未定",
  id: "t1",
  number: 1,
  title: "依存更新の PR を確かめて merge する",
  brief: null,
  plan: null,
  due: null,
  blocksOthers: false,
  sourceItemIds: [],
  recurrence: null,
  recurringDraft: null,
  history: [{ kind: "できた", by: "同期", occurredAt: "2026-11-28T00:00:00Z", changes: [], cause: null }],
  lastSeenAt: null,
  createdAt: "2026-11-28T00:00:00Z",
  updatedAt: "2026-11-28T00:00:00Z",
};

export const links = [
  { from: satisfyCompletion, to: "task", action: "complete", label: "完了条件を満たして終える（事実から計画に足した項目にまだのものが残っていれば、自動では閉じない）" },
  { from: satisfyCompletion, to: "task-proposal", label: "完了条件を満たしても、事実から計画に足した項目にまだのものが残っていれば、自動では閉じずに切り出しを提案する" },
  { from: splitOut, to: "task", label: "切り出した項目と、その項目のもとの事実で、新しい Task を作る" },
  { from: mergeInto, to: "task", action: "receive", label: "まとめ先の Task が、事実と、まだの Action Item を受け取って計画を直し、「〇〇をまとめた」を履歴に残す（そこから、まとめた Task を開ける）" },
  { from: mergeInto, to: "prioritization", action: "stop", label: "まとめた Task は、優先度を判定しない" },
  { from: reopen, to: "task", action: "revisePlan", label: "やり直したら、Generation が計画を立て直す（完了条件が決まるまで未定）" },
  { from: approveRecurring, to: "recurring-task", label: "下書きから、定期の Task の決まりを作る（見送ったら作らない）" },
  { from: initial, to: "prioritization", label: "Task ができたら、優先度を決め始める" },
  { from: complete, to: "prioritization", action: "stop", label: "終わった・完了待ちの Task は、優先度を判定しない" },
  { from: dismiss, to: "prioritization", action: "stop", label: "やらないことにした Task は、優先度を判定しない" },
  { from: receive, to: "prioritization", action: "basisChanged", label: "期日・事実が変わったら、優先度を決め直す" },
  { from: receive, to: "task", action: "dismiss", label: "届いた事実で、やることがなくなったと Decisions がはっきり答えたら、AI が「もう要らなくなった」として終える（完了レーンに移る）" },
  { from: revisePlan, to: "prioritization", action: "basisChanged", label: "計画（Action Item の期日・手間）が変わったら、優先度を決め直す" },
  { from: noteProgress, to: "prioritization", action: "basisChanged", label: "Action Item が済んで残りの手間が変わったら、優先度を決め直す" },
  { from: setDue, to: "prioritization", action: "basisChanged", label: "期日を直したら、優先度を決め直す" },
  { from: attachFact, to: "prioritization", action: "basisChanged", label: "事実が増えたら、優先度を決め直す" },
  { from: detachFact, to: "prioritization", action: "basisChanged", label: "事実が外れたら、優先度を決め直す" },
  { from: reopen, to: "prioritization", action: "resume", label: "やり直した Task は、優先度を判定し直す（ユーザーが決めたものは、そのまま）" },
  { from: complete, to: "agent-thread", label: "この Task の終わっていない作業（Agent Run）を、アプリがやめる（理由はやらなくなった。待ち行列なら取り消す）。自動で終えたとき（完了条件を満たした）も同じで、途中までの報告を残す。追う項目が片付いて判断中の作業も、Task を終えるほうを先にする（ADR-0016 の判断より優先）" },
  { from: finishCompletion, to: "agent-thread", label: "この Task の終わっていない作業（Agent Run）を、アプリがやめる（理由はやらなくなった。待ち行列なら取り消す）" },
  { from: dismiss, to: "action-item", action: "skip", label: "まだの Action Item をすべてやらなくする（その作業は、Action Item の側からやめる）" },
  { from: dismiss, to: "agent-thread", label: "Action Item から始めたのではない作業（質問に答える など）が終わっていなければ、アプリがやめる（理由はやらなくなった）。同期・AI がやらないことにしたときも同じで、途中までの報告を残す" },
  { from: confirmCompletion, to: "completion-effect", action: "fire", label: "☑ が付いている完了したときにすることの書き込みを頼む" },
  { from: dismiss, to: "completion-effect", action: "withdraw", label: "やらないことにしたら、まだ頼んでいない完了したときにすることを取りやめる" },
  { from: dismiss, to: "task-proposal", action: "withdraw", label: "やらないことにしたら、この Task を寄せ先にした提案（提案中・見送った）を取り下げる。受け入れても足す先がないので、提案の一覧に残さない" },
  { from: complete, to: "task-proposal", action: "withdraw", label: "やり終えたら、この Task を寄せ先にした提案を取り下げる（完了待ちを経て終わったときも同じ）" },
  { from: mergeInto, to: "task-proposal", action: "withdraw", label: "別の Task にまとめたら、この Task を寄せ先にした提案を取り下げる（まとめ先に移さない。要る作業なら、事実が変わったときにまとめ先へまた提案する）" },
  { from: detachFact, to: "completion-effect", action: "withdraw", label: "外した事実に書き込む完了したときにすることは、Decisions を通さずに取りやめる（完了待ちでは計画を直せないので、先に外す）" },
  { from: detachFact, to: "task", action: "receive", label: "事実が外れた、として届く（Decisions で計画を見直す必要があるかを判定し、要るなら Generation が計画を直す）" },
];

export const actors: Record<string, Actor> = {
  アプリ: { kind: "app" },
  ユーザー: { kind: "user" },
  同期: { kind: "sync" },
  AI: { kind: "agent" },
};

/**
 * やり終えた
 *
 * 自分で完了にする（いつでもできる）か、完了条件をすべて満たした。
 * 完了条件で自動で終えるのは、事実から計画に足した項目がすべて済んだときだけ。まだのものが残っていれば閉じずに、切り出しを提案する（足した項目が黙って消えないように）。
 * AI が作業中でも終えられる。画面では「作業を止めますか」と確かめ、終えたらアプリが作業をやめる（理由はやらなくなった）。
 * 終えた Task のまだの Action Item は、やったことの記録として変えずに残す。その承認待ちの書き込みは取りやめ、承認させない（外へ書き込まない）。
 */
export function complete(
  task: Task,
  actor: Actor,
  reason: CompleteReason,
  effects: "完了したときにすることがない" | "完了したときにすることがある",
  added: "足した項目はすべて済んだ" | "足した項目にまだのものがある",
): Task {
  ensure(reason !== "自分で完了にした" || actor.kind === "user", "自分で完了にするのはユーザーだけ");
  ensure(isOpen(task), "やること のときだけ");
  ensure(reason !== "完了条件を満たした" || task.completion === "満たした", "完了条件で終えるのは、完了条件をすべて満たしたときだけ");
  ensure(reason !== "完了条件を満たした" || added === "足した項目はすべて済んだ", "完了条件で自動で終えるのは、事実から計画に足した項目がすべて済んだときだけ（残っていれば、切り出しを提案する）");
  if (effects === "完了したときにすることがある") return noted({ ...task, status: "完了待ち", pendingReason: reason }, actor, "変わった", [{ field: "列", before: task.status, after: "完了待ち", target: null }]);
  return noted({ ...task, status: "終わった", closure: { outcome: "done", reason } }, actor, "変わった", [
    { field: "列", before: task.status, after: "終わった", target: null },
    { field: "どう終わったか", before: null, after: reason, target: null },
  ]);
}

/**
 * AI が「定期の Task にしませんか」と下書きを置く
 *
 * Generation が書き、決まった形で返らなければ置かない。決まりを作るのは、ユーザーが承認してから。
 * 下書きを置くのは、ユーザーが Task の画面で頼んだときだけ。AI が頼まれずに自分から置くことはしない（自分から置くと、毎回の Task の画面に下書きが出て邪魔になるため）
 * 頼んだ操作は、下書きができるのを待たずに返す。書けなかったら置かずに、今の状況にそう書く（noteAiFailed）
 */
export function proposeRecurring(task: Task, actor: Actor): Task {
  ensure(actor.kind === "agent", "AI だけ");
  return { ...task, recurringDraft: { title: "請求書を送る", rule: { type: "毎月", day: 1 }, template: [{ title: "請求書を作って送る", effort: "normal", due: null, completes: true, how: { type: "human", place: null } }] } };
}

/** ユーザーが下書きを承認する（定期の Task の決まりを作り、下書きを消す） */
export function approveRecurring(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(task.recurringDraft !== null, "下書きがあるときだけ");
  return { ...task, recurringDraft: null };
}

/** ユーザーが下書きを見送る（決まりは作らず、下書きを消す） */
export function dismissRecurring(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(task.recurringDraft !== null, "下書きがあるときだけ");
  return { ...task, recurringDraft: null };
}

/**
 * 期日を直す
 *
 * ユーザーが。事実から読み取った期日が違っていたとき
 */
export function setDue(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(isOpen(task), "やること のときだけ");
  return noted({ ...task, due: { text: "12 月 15 日まで", earliest: "2026-12-15T00:00", latest: "2026-12-15T23:59", precision: "日" } }, actor, "変わった", [{ field: "期日", before: null, after: "12 月 15 日まで", target: null }]);
}

/**
 * 優先度の段階が変わった
 *
 * Priority から届く。だれが決めたかと一緒に出来事に残す。ユーザーが決めたなら既読
 */
export function notePriority(task: Task, actor: Actor): Task {
  ensure(isOpen(task), "やること のときだけ（終わった Task の優先度は判定しない）");
  return noted(task, actor, "変わった", [{ field: "優先度", before: "10 日以内", after: "今日中", target: null }]);
}

/** 計画の中の Action Item・完了したときにすることが進んだ（済んだ・やらない・やり直す・書き込んだ など）。だれが進めたかと一緒に出来事に残す */
export function noteProgress(task: Task, actor: Actor, field: "Action Item の進み" | "完了したときにすること"): Task {
  return noted(task, actor, "変わった", [{ field, before: null, after: null, target: "a2" }]);
}

/**
 * Task を見る（開く）
 *
 * 最後に見た時刻を、開いた時刻に進める。新着の印と、それまでの更新マークが消える。開いている間に入った出来事は見たことにせず、次に開くまで更新マークが残る。最後に変えた日時は変えない（Task の中身は変わらないので）。
 */
export function view(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  return { ...task, lastSeenAt: "2026-11-28T00:00:00Z" };
}

/**
 * 完了待ちのチェックリストを確かめて、完了のボタンを押す
 *
 * ☑ が付いている完了したときにすることの書き込みを頼む（ボタンを押したことが承認）。すべて書き込めた（または外した）ら終わる。
 */
export function confirmCompletion(task: Task, actor: Actor, list: "見せたとおり" | "変わった"): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(task.status === "完了待ち", "完了待ちのときだけ");
  ensure(list === "見せたとおり", "見せたチェックリストが今も同じときだけ（見せたあとに足された・取りやめたものがあれば、見せ直す）");
  return { ...task };
}

/** 完了したときにすることが、すべて書き込めた・外されたので、終わる（完了待ちに入ったときの理由のまま終える） */
export function finishCompletion(task: Task, actor: Actor, effects: "すべて済んだ" | "まだ・書き込めなかったものがある"): Task {
  ensure(actor.kind === "app", "アプリだけ");
  ensure(task.status === "完了待ち", "完了待ちのときだけ");
  ensure(effects === "すべて済んだ", "完了したときにすることが、すべて書き込めた・外されたときだけ");
  const reason = task.pendingReason ?? "自分で完了にした";
  return noted({ ...task, status: "終わった", pendingReason: null, closure: { outcome: "done", reason } }, actor, "変わった", [
    { field: "列", before: "完了待ち", after: "終わった", target: null },
    { field: "どう終わったか", before: null, after: reason, target: null },
  ]);
}

/**
 * やらないことにする
 *
 * 完了待ちからもできる。まだ頼んでいない・書き込めなかった完了したときにすることは取りやめる
 *
 * AI が作業中でもできる。ユーザーが押すときは画面で「作業を止めますか」と確かめ、終えたらアプリが作業をやめる（理由はやらなくなった）。
 */
export function dismiss(task: Task, actor: Actor, reason: DismissReason, inFlight: "頼んだものはない" | "頼んだものがある"): Task {
  ensure(reason === "自分で片付けた" ? actor.kind === "user" : reason === "絞り込みの外になった" ? actor.kind === "sync" : actor.kind === "agent", "自分で片付けるのはユーザー、絞り込みの外は同期、もう要らないと判定するのは AI だけ");
  ensure(isOpen(task) || task.status === "完了待ち", "やること・完了待ちのときだけ");
  ensure(inFlight === "頼んだものはない", "書き込みを頼んで結果を待っている完了したときにすることがないときだけ（宙に浮かないように）");
  return noted({ ...task, status: "終わった", pendingReason: null, closure: { outcome: "dismissed", reason } }, actor, "変わった", [
    { field: "列", before: task.status, after: "終わった", target: null },
    { field: "どう終わったか", before: null, after: reason, target: null },
  ]);
}

/**
 * やり直す
 *
 * 終わった・完了待ちの Task を、やることに戻す。完了条件は未定に戻し、Generation が計画を立て直す（前の計画の Action Item は済んだ・やらなくなったのまま残るので、そのままでは二度と自動で終わらないため）。ユーザーはいつでも戻せる。AI は、事実の変化から「やり終えたが、まだ終わっていなかった」（PR がまた開いた など）と判定したときだけ戻す。自分で片付けた Task は、AI では戻らない。
 */
export function reopen(task: Task, actor: Actor, inFlight: "頼んだものはない" | "頼んだものがある"): Task {
  ensure(actor.kind === "user" || actor.kind === "agent", "ユーザーか AI だけ");
  ensure(task.status === "終わった" || task.status === "完了待ち", "終わった・完了待ちのときだけ");
  ensure(inFlight === "頼んだものはない", "書き込みを頼んで結果を待っている完了したときにすることがないときだけ（宙に浮かないように）");
  ensure(actor.kind !== "agent" || !(task.closure?.outcome === "dismissed" && task.closure.reason === "自分で片付けた"), "自分で片付けた Task は、AI では戻らない");
  return noted({ ...task, status: "やること", closure: null, pendingReason: null, completion: "未定" }, actor, "変わった", [
    { field: "列", before: task.status, after: "やること", target: null },
  ]);
}

/**
 * AI の作業が始まった・終わった・やめたことを、出来事に残す（Agent Run の段階を受けて、アプリが残す）
 *
 * 作業中かは Task に持たず、Agent Run から導く。ここでは出来事だけを足す（ユーザーが待っているのに、知らないうちに作業が終わっていることがないように）。
 */
export function noteWork(task: Task, actor: Actor, what: "始まった" | "終わった" | "やめた"): Task {
  ensure(actor.kind === "app", "アプリだけ（Agent Run の段階を受ける）");
  ensure(what !== "始まった" || isOpen(task), "作業が始まるのは、やること のときだけ");
  return noted(task, actor, "変わった", [{ field: "AI の作業", before: null, after: what, target: null }], "agent-run:ar1");
}

/**
 * 計画を立て直す（Generation が、Task の dossier と届いたものから計画を書く）
 *
 * 計画を立てるのは Generation で、Agent ではない（Generation は Structured Output なので、材料と問いの立て方を直しやすく、答えの形もそろえやすい）。Generation の呼び出しは AI の作業にしない（作業中は Agent が動いている間だけ）。
 * 調べないと決められないときは、計画に「Claude Code で調べる」の Action Item を足す。自動でやるかボタンで頼むかは、ほかの Action Item と同じく、計画の中で決める。Agent に頼むのは、この Action Item からだけ。
 * Slack の To-do・Saved の事実を持つ Task では、その To-do を付けたメッセージの時刻の前後 1 時間に届いた・変わったほかの事実も、参考として渡す（routing.spec と同じ。参考の事実は Task に紐づけない）。
 * ユーザーの操作（計画を立て直す・やり直す・提案を受け入れて Task にする）から立てるときも、画面は計画ができるのを待たない。考えている間は Task を「処理中（計画）」と見せる。書けなかった・AI に届かなかったら、前の計画のまま置き、今の状況にそう書く（noteAiFailed）。
 */
export function revisePlan(task: Task, actor: Actor): Task {
  ensure(actor.kind === "agent", "AI だけ");
  ensure(isOpen(task), "やること のときだけ");
  return noted({ ...task, completion: "まだ" }, actor, "変わった", [{ field: "計画", before: null, after: null, target: null }]);
}

/**
 * 手で足した Task に、完了条件を置く
 *
 * 計画がなくても、「やり終えたと自分で確かめる」（人が果たす完了条件）を持つ。
 */
export function defineCompletionByHand(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(isOpen(task), "やること のときだけ");
  ensure(task.completion === "未定", "完了条件が決まっていないときだけ");
  return noted({ ...task, completion: "まだ" }, actor, "変わった", [{ field: "完了条件", before: "未定", after: "まだ", target: null }]);
}

/**
 * 完了条件が未定になる
 *
 * 分かれ道で「選んでから考える」選択肢を選んだ（AI が先の計画を考えるまで、完了条件が分からない）。
 */
export function makeUndetermined(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(isOpen(task), "やること のときだけ");
  return noted({ ...task, completion: "未定" }, actor, "変わった", [{ field: "完了条件", before: task.completion, after: "未定", target: null }]);
}

/**
 * まだの完了条件ができる
 *
 * 分かれ道で、先の計画が決まっている選択肢を選んで差し込んだ・完了条件の Action Item を戻した。完了条件が未定でも（「選んでから考える」枝と並んでいた分かれ道で、決まっている枝を選んだ）、まだの完了条件ができる。
 */
export function addPendingCriteria(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  return noted({ ...task, completion: "まだ" }, actor, "変わった", [{ field: "完了条件", before: task.completion, after: "まだ", target: null }]);
}

/** 完了条件をすべて満たす（最後の完了条件の Action Item が果たされた） */
export function satisfyCompletion(task: Task, _actor: Actor): Task {
  ensure(task.completion === "まだ", "完了条件が決まっていて、まだのときだけ");
  return noted({ ...task, completion: "満たした" }, _actor, "変わった", [{ field: "完了条件", before: "まだ", after: "満たした", target: null }]);
}

/**
 * 届いたもの（Task Input）を受け取る
 *
 * 事実が増えた・変わった・外れたは AI が、書き込めなかったは規則（アプリ）が、AI の作業の成果はGenerationが、Task の言葉に置き換える。AI は、まず Decisions で済むかを見て、済まなければ Generation を使う。
 * - 項目が変わる: 置き換えた項目の変化を、どの入力から来たかと一緒に出来事に残す
 * - 何も変わらない（関係ないと判定した など）: Task は変えない。Task の外の受け取りのログにだけ残す
 * - 判定できなかった（refusal・閾値の間・想定外の応答）: 黙って何も変えないことはせず、今の状況に「確かめる」を書いて更新マークを付ける（fail closed）
 * - やることがなくなった（届いた事実で、もう済んだ・要らなくなった・ほかの人が済ませた・対象の PR がマージされた・閉じた と Decisions がはっきり答えた。初めは確率 0.7 以上）: AI が「もう要らなくなった」として終える（dismiss。完了レーンに移る）。何を受けて終えたかを出来事に残し、ユーザーはいつでもやり直せる。書き込みを頼んで結果を待っているときは終えられないので、今の状況に「確かめる」を書く
 * 同じ入力が 2 度届いても、反映は 1 回にする（出来事の cause で分かる）。
 */
export function receive(task: Task, actor: Actor, input: "事実" | "書き込めなかった" | "AI の作業の成果", outcome: "項目が変わる" | "何も変わらない" | "判定できなかった"): Task {
  ensure(input === "書き込めなかった" ? actor.kind === "app" : actor.kind === "agent", "事実と AI の作業の成果は AI、書き込めなかったはアプリだけ");
  if (outcome === "何も変わらない") return { ...task };
  if (outcome === "判定できなかった") {
    return noted({ ...task }, actor, "変わった", [{ field: "今の状況と次の一手", before: "レビュー待ち", after: "判定できなかった事実の変化がある。確かめる", target: null }], "activity:s1:3");
  }
  return noted({ ...task }, actor, "変わった", [{ field: "今の状況と次の一手", before: "レビュー待ち", after: input === "事実" ? "PR が merge された。確かめて閉じる" : "merge できなかった（権限が足りない）。権限をもらってからもう一度", target: null }], input === "事実" ? "activity:s1:3" : "write:w1");
}

/**
 * 事実を持つ
 *
 * 振り分けが、この Task の事実にすると決めた（自動・同期の識別子・ユーザーの手）。いくつの Task が同じ事実を持ってもよい。終わった Task には持たせない（終わった Task に関係する事実からは、新しい Task を作る。やらないことにした Task と同じ件の事実は、keepDeclinedFact で持たせる）。
 */
export function attachFact(task: Task, _actor: Actor): Task {
  ensure(task.status !== "終わった", "終わっていないときだけ");
  return { ...task };
}

/**
 * やらないことにした Task に、同じ件の事実を持たせる
 *
 * 振り分けが、届いた事実をユーザーがやらないことにした Task と同じ件（同じ事実・同じ PR）と決めた。同じ件の催促・念押しが届くたびに、同じ Task が作り直されないため。
 * 持たせても戻さず、出来事も足さない（更新マークを付けない）。提案の受け入れ・ユーザーの手の振り分けでは持たせない（閉じた Task に足しても、どこにも残らないため。その道は attachFact で断る）。
 */
export function keepDeclinedFact(task: Task, actor: Actor): Task {
  ensure(actor.kind === "agent", "AI だけ（振り分けが決める）");
  ensure(task.status === "終わった" && task.closure?.outcome === "dismissed" && task.closure.reason === "自分で片付けた", "ユーザーがやらないことにした Task のときだけ");
  return { ...task };
}

/** 事実を外す（ユーザーが外した・別の Task に移した・対象外にした）。外したら、計画を見直す必要があるかを Decisions で軽く判定し、要るなら AI が計画を直す（完了したときにすることも）。外すことは先に保存して画面に返し、見直しは後から行う */
export function detachFact(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  return { ...task };
}

/**
 * AI に頼んだ処理ができなかったことを残す
 *
 * 後から行った処理（計画を立てる・立て直す、選んでから考える選択肢の先を書く、定期の Task の下書き）が、書けなかった・AI に届かなかった。
 * 列・完了条件・計画は変えず、今の状況に「〇〇できなかった。もう一度頼む」と書く（ユーザーが待っているのに、何も起きないままにしないため）。
 * 選んでから考える選択肢の先を書けなかったときは、枝は空のまま置く（ユーザーは選び直すか、計画を立て直せる）。
 */
export function noteAiFailed(task: Task, actor: Actor, what: "計画" | "先の計画" | "定期の下書き"): Task {
  ensure(actor.kind === "app", "アプリだけ（後から行った処理の結果を受ける）");
  const after = what === "計画" ? "計画を立てられなかった。もう一度頼む" : what === "先の計画" ? "選んだ選択肢の先の計画を立てられなかった。選び直すか、計画を立て直す" : "定期の Task の下書きを作れなかった。もう一度頼む";
  return noted({ ...task }, actor, "変わった", [{ field: "今の状況と次の一手", before: "レビュー待ち", after, target: null }]);
}

/**
 * 計画の項目を、別の Task に切り出す
 *
 * 寄せすぎて、この Task が終わっても残る項目が混ざっていた。切り出した項目と、そのもとの事実で新しい Task を作る（事実は、関係が残るならこの Task にも残す）。
 */
export function splitOut(task: Task, actor: Actor): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(isOpen(task), "やること のときだけ");
  return noted({ ...task }, actor, "変わった", [{ field: "計画", before: null, after: "項目を切り出した", target: "a2" }]);
}

/**
 * 別の Task にまとめる
 *
 * 分けすぎていた（一緒に終わるものが 2 つの Task になっていた）。事実と、まだの Action Item をまとめ先に移して、この Task は終える（やり終えたでも、やらないことにしたでもなく、まとめたとして残す）。
 * AI が作業中はまとめない（作業の行き先が分からなくなるので、先に止めるか、終わるのを待つ）。作業中かは Task に持たず、Agent Thread から受け取る。
 */
export function mergeInto(task: Task, actor: Actor, aiWork: "作業していない" | "作業中"): Task {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(isOpen(task), "やること のときだけ");
  ensure(aiWork === "作業していない", "AI が作業中でないときだけ");
  return noted({ ...task, status: "終わった", closure: { outcome: "merged", into: "t2" } }, actor, "変わった", [
    { field: "列", before: task.status, after: "終わった", target: null },
    { field: "どう終わったか", before: null, after: "別の Task にまとめた", target: null },
  ]);
}

export const inputs = {
  initial: {
    自動: ["事実から自動で作った"],
    受け入れた: ["提案を受け入れた"],
    手で: ["手で足した"],
    定期: ["定期の Task から作った"],
    切り出した: ["切り出した"],
  },
  mergeInto: { 作業していない: ["作業していない"], 作業中: ["作業中"] },
  noteWork: { 始まった: ["始まった"], 終わった: ["終わった"], やめた: ["やめた"] },
  complete: {
    自分で: ["自分で完了にした", "完了したときにすることがない", "足した項目にまだのものがある"],
    完了条件を満たした: ["完了条件を満たした", "完了したときにすることがない", "足した項目はすべて済んだ"],
    完了したときにすることがある: ["完了条件を満たした", "完了したときにすることがある", "足した項目はすべて済んだ"],
    自分で完了にした・完了したときにすることがある: ["自分で完了にした", "完了したときにすることがある", "足した項目にまだのものがある"],
    足した項目が残っている: ["完了条件を満たした", "完了したときにすることがない", "足した項目にまだのものがある"],
  },
  receive: {
    事実で項目が変わる: ["事実", "項目が変わる"],
    事実で何も変わらない: ["事実", "何も変わらない"],
    事実を判定できなかった: ["事実", "判定できなかった"],
    書き込めなかった: ["書き込めなかった", "項目が変わる"],
    "AI の作業の成果": ["AI の作業の成果", "項目が変わる"],
  },
  noteProgress: { "Action Item": ["Action Item の進み"], 完了したときにすること: ["完了したときにすること"] },
  finishCompletion: { 済んだ: ["すべて済んだ"], まだ: ["まだ・書き込めなかったものがある"] },
  reopen: { 頼んだものはない: ["頼んだものはない"], 頼んだものがある: ["頼んだものがある"] },
  noteAiFailed: { 計画: ["計画"], 先の計画: ["先の計画"], 定期の下書き: ["定期の下書き"] },
  confirmCompletion: { 見せたとおり: ["見せたとおり"], 変わった: ["変わった"] },
  dismiss: {
    自分で: ["自分で片付けた", "頼んだものはない"],
    絞り込みの外: ["絞り込みの外になった", "頼んだものはない"],
    もう要らない: ["もう要らなくなった", "頼んだものはない"],
    頼んだものがある: ["自分で片付けた", "頼んだものがある"],
  },
};

export const invariants = {
  "終わり方を持つのは、終わった Task だけ": (task: Task) => (task.status === "終わった") === (task.closure !== null),
  "番号は 1 からの整数": (task: Task) => Number.isInteger(task.number) && task.number >= 1,
  "番号は、作ったあと変わらない": (before: Task, after: Task) => before.number === after.number,
};

/** 更新マークと新着（保存せず、履歴と最後に見た時刻から導いて見せる） */
/** 届いたものを、どの使い道で Task の言葉にするか（使い道は役割で分け、確かさで上げていかない。ADR-0022） */
function translateBy(input: {
  届いたもの: "事実" | "書き込めなかった" | "AI の作業の成果";
  "Decisions の答え": "使わない" | "関係ない" | "やることがなくなった" | "列・終わり方が変わる" | "文章・計画が変わる" | "迷った（閾値の間・refusal・形に合わない）";
  "Generation の答え": "書けた" | "返らない・形に合わない";
}): "規則で今の状況を書く" | "Generation が書く" | "何も変えない" | "今の状況に「確かめる」を書く" | "もう要らなくなったとして終える" {
  if (input.届いたもの === "書き込めなかった") return "規則で今の状況を書く";
  const generated = input["Generation の答え"] === "書けた";
  if (input.届いたもの === "AI の作業の成果") return generated ? "Generation が書く" : "今の状況に「確かめる」を書く";
  const answer = input["Decisions の答え"];
  if (answer === "関係ない") return "何も変えない";
  // やることがなくなったとはっきり言えるときだけ、AI が終える（終えた Task は完了レーンに残り、ユーザーはやり直せる。Generation の文は要らない）
  if (answer === "やることがなくなった") return "もう要らなくなったとして終える";
  if (!generated) return "今の状況に「確かめる」を書く";
  // また開いた・どちらとも言えない列の変化は、AI に決めさせずユーザーが決める（AI が黙って戻す・移すと、気づかないうちに todo が増える・消える）
  if (answer === "列・終わり方が変わる") return "今の状況に「確かめる」を書く";
  if (answer === "文章・計画が変わる") return "Generation が書く";
  return "今の状況に「確かめる」を書く";
}

function mark(input: { 最後に見た時刻: "ある" | "ない"; "最後に見たあとの、項目ごとの最後の変化": "ユーザー以外が変えた項目がある" | "どの項目もユーザーが最後に変えた" | "変化がない" }): "新着" | "更新マーク" | "なし" {
  if (input.最後に見た時刻 === "ない") return "新着";
  return input["最後に見たあとの、項目ごとの最後の変化"] === "ユーザー以外が変えた項目がある" ? "更新マーク" : "なし";
}

export const decisions = {
  "届いたものを、どの使い道で Task の言葉にするか": {
    decide: translateBy,
    cases: [
      { input: { 届いたもの: "書き込めなかった", "Decisions の答え": "使わない", "Generation の答え": "書けた" }, expect: "規則で今の状況を書く" },
      { input: { 届いたもの: "AI の作業の成果", "Decisions の答え": "使わない", "Generation の答え": "書けた" }, expect: "Generation が書く" },
      { input: { 届いたもの: "事実", "Decisions の答え": "関係ない", "Generation の答え": "書けた" }, expect: "何も変えない" },
      { input: { 届いたもの: "事実", "Decisions の答え": "やることがなくなった", "Generation の答え": "書けた" }, expect: "もう要らなくなったとして終える" },
      { input: { 届いたもの: "事実", "Decisions の答え": "やることがなくなった", "Generation の答え": "返らない・形に合わない" }, expect: "もう要らなくなったとして終える" },
      { input: { 届いたもの: "事実", "Decisions の答え": "列・終わり方が変わる", "Generation の答え": "書けた" }, expect: "今の状況に「確かめる」を書く" },
      { input: { 届いたもの: "事実", "Decisions の答え": "文章・計画が変わる", "Generation の答え": "書けた" }, expect: "Generation が書く" },
      { input: { 届いたもの: "事実", "Decisions の答え": "迷った（閾値の間・refusal・形に合わない）", "Generation の答え": "書けた" }, expect: "今の状況に「確かめる」を書く" },
      { input: { 届いたもの: "AI の作業の成果", "Decisions の答え": "使わない", "Generation の答え": "返らない・形に合わない" }, expect: "今の状況に「確かめる」を書く" },
      { input: { 届いたもの: "事実", "Decisions の答え": "文章・計画が変わる", "Generation の答え": "返らない・形に合わない" }, expect: "今の状況に「確かめる」を書く" },
    ],
  },
  "更新マークと新着": {
    decide: mark,
    cases: [
      { input: { 最後に見た時刻: "ない", "最後に見たあとの、項目ごとの最後の変化": "ユーザー以外が変えた項目がある" }, expect: "新着" },
      { input: { 最後に見た時刻: "ある", "最後に見たあとの、項目ごとの最後の変化": "ユーザー以外が変えた項目がある" }, expect: "更新マーク" },
      { input: { 最後に見た時刻: "ある", "最後に見たあとの、項目ごとの最後の変化": "どの項目もユーザーが最後に変えた" }, expect: "なし" },
      { input: { 最後に見た時刻: "ある", "最後に見たあとの、項目ごとの最後の変化": "変化がない" }, expect: "なし" },
    ],
  },
};

export const scenarios = {
  "Task を作れるのは、でき方ごとに決まった人だけ": [{ do: initial, by: "AI", input: "手で", denied: "事実から自動で作るのは AI、提案を受け入れる・手で足す・切り出すのはユーザー、定期の Task の回はアプリだけ" }],
  "自動で作るのは AI だけ": [{ do: initial, by: "ユーザー", input: "自動", denied: "事実から自動で作るのは AI、提案を受け入れる・手で足す・切り出すのはユーザー、定期の Task の回はアプリだけ" }],
  "定期の Task の回を作るのはアプリだけ": [{ do: initial, by: "同期", input: "定期", denied: "事実から自動で作るのは AI、提案を受け入れる・手で足す・切り出すのはユーザー、定期の Task の回はアプリだけ" }],
  "提案を受け入れてできた Task は、最初からやること": [{ do: initial, by: "ユーザー", input: "受け入れた", expect: { status: "やること", lastSeenAt: null } }],
  "定期の Task にする下書きを置くのは AI だけ": [
    { do: initial, by: "AI", input: "自動" },
    { do: approveRecurring, by: "ユーザー", denied: "下書きがあるときだけ" },
    { do: dismissRecurring, by: "ユーザー", denied: "下書きがあるときだけ" },
    { do: proposeRecurring, by: "ユーザー", denied: "AI だけ" },
    { do: proposeRecurring, by: "AI" },
    { do: approveRecurring, by: "AI", denied: "ユーザーだけ" },
    { do: approveRecurring, by: "ユーザー", expect: { recurringDraft: null } },
    { do: dismissRecurring, by: "AI", denied: "ユーザーだけ" },
  ],
  "期日を直せるのは、開いている Task でユーザーだけ": [
    { do: initial, by: "ユーザー", input: "手で" },
    { do: setDue, by: "アプリ", denied: "ユーザーだけ" },
    { do: setDue, by: "ユーザー" },
    { do: complete, by: "ユーザー", input: "自分で" },
    { do: setDue, by: "ユーザー", denied: "やること のときだけ" },
  ],
  "優先度の変化は、開いている Task にだけ残す": [
    { do: initial, by: "AI", input: "自動" },
    { do: notePriority, by: "アプリ" },
    { do: dismiss, by: "AI", input: "もう要らない", expect: { status: "終わった" } },
    { do: notePriority, by: "アプリ", denied: "やること のときだけ（終わった Task の優先度は判定しない）" },
  ],
  "届いたものは、事実は AI が、書き込めなかったはアプリが受け取る": [
    { do: initial, by: "AI", input: "自動" },
    { do: receive, by: "アプリ", input: "事実で項目が変わる", denied: "事実と AI の作業の成果は AI、書き込めなかったはアプリだけ" },
    { do: receive, by: "AI", input: "書き込めなかった", denied: "事実と AI の作業の成果は AI、書き込めなかったはアプリだけ" },
    { do: receive, by: "AI", input: "事実で何も変わらない", expect: { status: "やること" } },
    { do: receive, by: "アプリ", input: "書き込めなかった", expect: { status: "やること" } },
    { do: receive, by: "アプリ", input: "AI の作業の成果", denied: "事実と AI の作業の成果は AI、書き込めなかったはアプリだけ" },
    { do: receive, by: "AI", input: "AI の作業の成果", expect: { status: "やること" } },
    { do: noteProgress, by: "同期", input: "Action Item" },
  ],
  "後から立てる計画を書けなかったら、列も完了条件も変えずに、今の状況にそう書く": [
    { do: initial, by: "ユーザー", input: "受け入れた", expect: { status: "やること", completion: "未定" } },
    { do: noteAiFailed, by: "AI", input: "計画", denied: "アプリだけ（後から行った処理の結果を受ける）" },
    { do: noteAiFailed, by: "アプリ", input: "計画", expect: { status: "やること", completion: "未定" } },
  ],
  "事実の変化を判定できなかったら、列は変えずに「確かめる」を書く": [
    { do: initial, by: "AI", input: "自動" },
    { do: receive, by: "AI", input: "事実を判定できなかった", expect: { status: "やること" } },
  ],
  "Task を見たら、新着と更新マークが消える（見るのはユーザーだけ）": [
    { do: initial, by: "AI", input: "自動", expect: { lastSeenAt: null } },
    { do: view, by: "AI", denied: "ユーザーだけ" },
    { do: view, by: "アプリ", denied: "ユーザーだけ" },
    { do: view, by: "ユーザー", expect: { lastSeenAt: "2026-11-28T00:00:00Z" } },
  ],
  "完了したときにすることがあれば、完了待ちでチェックリストを確かめてから終わる": [
    { do: initial, by: "AI", input: "自動" },
    { do: revisePlan, by: "AI" },
    { do: satisfyCompletion, by: "同期" },
    { do: complete, by: "AI", input: "完了したときにすることがある", expect: { status: "完了待ち", closure: null } },
    { do: confirmCompletion, by: "AI", input: "見せたとおり", denied: "ユーザーだけ" },
    { do: confirmCompletion, by: "ユーザー", input: "変わった", denied: "見せたチェックリストが今も同じときだけ（見せたあとに足された・取りやめたものがあれば、見せ直す）" },
    { do: confirmCompletion, by: "ユーザー", input: "見せたとおり", expect: { status: "完了待ち" } },
    { do: reopen, by: "ユーザー", input: "頼んだものがある", denied: "書き込みを頼んで結果を待っている完了したときにすることがないときだけ（宙に浮かないように）" },
    { do: finishCompletion, by: "ユーザー", input: "済んだ", denied: "アプリだけ" },
    { do: finishCompletion, by: "アプリ", input: "まだ", denied: "完了したときにすることが、すべて書き込めた・外されたときだけ" },
    { do: finishCompletion, by: "アプリ", input: "済んだ", expect: { status: "終わった", closure: { outcome: "done", reason: "完了条件を満たした" } } },
    { do: confirmCompletion, by: "ユーザー", input: "見せたとおり", denied: "完了待ちのときだけ" },
  ],
  "完了待ちから、やらないことにする": [
    { do: initial, by: "ユーザー", input: "手で" },
    { do: complete, by: "ユーザー", input: "自分で完了にした・完了したときにすることがある" },
    { do: dismiss, by: "ユーザー", input: "頼んだものがある", denied: "書き込みを頼んで結果を待っている完了したときにすることがないときだけ（宙に浮かないように）" },
    { do: dismiss, by: "ユーザー", input: "自分で", expect: { status: "終わった", closure: { outcome: "dismissed" } } },
  ],
  "完了待ちから、やり直す": [
    { do: initial, by: "ユーザー", input: "手で" },
    { do: defineCompletionByHand, by: "ユーザー" },
    { do: complete, by: "ユーザー", input: "自分で完了にした・完了したときにすることがある", expect: { status: "完了待ち" } },
    { do: reopen, by: "ユーザー", input: "頼んだものはない", expect: { status: "やること" } },
  ],
  "自分で完了にしたときも、完了待ちを経て、自分で完了にしたとして終わる": [
    { do: initial, by: "ユーザー", input: "手で" },
    { do: complete, by: "ユーザー", input: "自分で完了にした・完了したときにすることがある" },
    { do: confirmCompletion, by: "ユーザー", input: "見せたとおり" },
    { do: finishCompletion, by: "アプリ", input: "済んだ", expect: { closure: { reason: "自分で完了にした" } } },
  ],
  "完了条件を満たしてやり終え、事実の変化でやり直す": [
    { do: initial, by: "AI", input: "自動", expect: { status: "やること", completion: "未定" } },
    { do: complete, by: "AI", input: "自分で", denied: "自分で完了にするのはユーザーだけ" },
    { do: complete, by: "AI", input: "完了条件を満たした", denied: "完了条件で終えるのは、完了条件をすべて満たしたときだけ" },
    { do: revisePlan, by: "AI", expect: { completion: "まだ" } },
    { do: satisfyCompletion, by: "同期", expect: { completion: "満たした" } },
    { do: satisfyCompletion, by: "同期", denied: "完了条件が決まっていて、まだのときだけ" },
    { do: complete, by: "AI", input: "完了条件を満たした", expect: { status: "終わった", closure: { outcome: "done", reason: "完了条件を満たした" } } },
    { do: reopen, by: "同期", input: "頼んだものはない", denied: "ユーザーか AI だけ" },
    { do: reopen, by: "AI", input: "頼んだものはない", expect: { status: "やること", completion: "未定" } },
  ],
  "事実から計画に足した項目が残っていれば、完了条件を満たしても自動では閉じない（切り出しを提案する）": [
    { do: initial, by: "AI", input: "自動" },
    { do: revisePlan, by: "AI" },
    { do: satisfyCompletion, by: "同期" },
    { do: complete, by: "AI", input: "足した項目が残っている", denied: "完了条件で自動で終えるのは、事実から計画に足した項目がすべて済んだときだけ（残っていれば、切り出しを提案する）" },
    { do: splitOut, by: "AI", denied: "ユーザーだけ" },
    { do: splitOut, by: "ユーザー", expect: { status: "やること" } },
    { do: complete, by: "AI", input: "完了条件を満たした", expect: { status: "終わった" } },
    { do: splitOut, by: "ユーザー", denied: "やること のときだけ" },
  ],
  "選んでから考える選択肢を選ぶと、完了条件が決まるまで自動では終わらない": [
    { do: initial, by: "ユーザー", input: "手で" },
    { do: defineCompletionByHand, by: "ユーザー", expect: { completion: "まだ" } },
    { do: defineCompletionByHand, by: "ユーザー", denied: "完了条件が決まっていないときだけ" },
    { do: makeUndetermined, by: "ユーザー", expect: { completion: "未定" } },
    { do: satisfyCompletion, by: "AI", denied: "完了条件が決まっていて、まだのときだけ" },
    { do: addPendingCriteria, by: "ユーザー", expect: { completion: "まだ" } },
    { do: makeUndetermined, by: "ユーザー" },
    { do: revisePlan, by: "AI", expect: { completion: "まだ" } },
    { do: satisfyCompletion, by: "ユーザー" },
    { do: addPendingCriteria, by: "ユーザー", expect: { completion: "まだ" } },
    { do: complete, by: "ユーザー", input: "自分で", expect: { status: "終わった" } },
  ],
  "分けすぎた Task は、別の Task にまとめる（AI が作業中はまとめない）": [
    { do: initial, by: "AI", input: "自動" },
    { do: mergeInto, by: "AI", input: "作業していない", denied: "ユーザーだけ" },
    { do: mergeInto, by: "ユーザー", input: "作業中", denied: "AI が作業中でないときだけ" },
    { do: mergeInto, by: "ユーザー", input: "作業していない", expect: { status: "終わった", closure: { outcome: "merged", into: "t2" } } },
    { do: mergeInto, by: "ユーザー", input: "作業していない", denied: "やること のときだけ" },
  ],
  "やらないことにした Task は、AI では戻らない": [
    { do: initial, by: "AI", input: "自動" },
    { do: dismiss, by: "ユーザー", input: "自分で", expect: { status: "終わった", closure: { outcome: "dismissed", reason: "自分で片付けた" } } },
    { do: reopen, by: "AI", input: "頼んだものはない", denied: "自分で片付けた Task は、AI では戻らない" },
    { do: reopen, by: "ユーザー", input: "頼んだものはない", expect: { status: "やること" } },
    { do: dismiss, by: "AI", input: "もう要らない", expect: { status: "終わった" } },
    { do: reopen, by: "AI", input: "頼んだものはない", expect: { status: "やること" } },
  ],
  "AI が作業中でも、終えることはできる（作業はアプリがやめる）": [
    { do: initial, by: "AI", input: "自動" },
    { do: receive, by: "AI", input: "事実で項目が変わる" },
    { do: noteWork, by: "アプリ", input: "始まった", expect: { status: "やること" } },
    { do: noteWork, by: "同期", input: "やめた", denied: "アプリだけ（Agent Run の段階を受ける）" },
    { do: dismiss, by: "同期", input: "絞り込みの外", expect: { status: "終わった" } },
    { do: noteWork, by: "アプリ", input: "始まった", denied: "作業が始まるのは、やること のときだけ" },
    { do: noteWork, by: "アプリ", input: "やめた" },
  ],
  "誰が終えられるかは、終わり方の理由で決まる": [
    { do: initial, by: "AI", input: "自動" },
    { do: dismiss, by: "ユーザー", input: "絞り込みの外", denied: "自分で片付けるのはユーザー、絞り込みの外は同期、もう要らないと判定するのは AI だけ" },
    { do: dismiss, by: "同期", input: "もう要らない", denied: "自分で片付けるのはユーザー、絞り込みの外は同期、もう要らないと判定するのは AI だけ" },
  ],
  "終わった Task には、事実を持たせない": [
    { do: initial, by: "AI", input: "自動" },
    { do: attachFact, by: "AI" },
    { do: detachFact, by: "AI", denied: "ユーザーだけ" },
    { do: detachFact, by: "ユーザー" },
    { do: complete, by: "ユーザー", input: "自分で" },
    { do: attachFact, by: "同期", denied: "終わっていないときだけ" },
    { do: keepDeclinedFact, by: "AI", denied: "ユーザーがやらないことにした Task のときだけ" },
  ],
  "やらないことにした Task は、同じ件の事実を持っても戻らない": [
    { do: initial, by: "AI", input: "自動" },
    { do: dismiss, by: "ユーザー", input: "自分で", expect: { status: "終わった", closure: { outcome: "dismissed", reason: "自分で片付けた" } } },
    { do: attachFact, by: "ユーザー", denied: "終わっていないときだけ" },
    { do: keepDeclinedFact, by: "ユーザー", denied: "AI だけ（振り分けが決める）" },
    { do: keepDeclinedFact, by: "AI", expect: { status: "終わった", closure: { outcome: "dismissed", reason: "自分で片付けた" } } },
    { do: reopen, by: "AI", input: "頼んだものはない", denied: "自分で片付けた Task は、AI では戻らない" },
  ],
  "操作はそれぞれ決まった人だけが起こす": [
    { do: initial, by: "AI", input: "自動" },
    { do: reopen, by: "ユーザー", input: "頼んだものはない", denied: "終わった・完了待ちのときだけ" },
    { do: finishCompletion, by: "アプリ", input: "済んだ", denied: "完了待ちのときだけ" },
    { do: receive, by: "同期", input: "事実で項目が変わる", denied: "事実と AI の作業の成果は AI、書き込めなかったはアプリだけ" },
    { do: defineCompletionByHand, by: "AI", denied: "ユーザーだけ" },
    { do: makeUndetermined, by: "AI", denied: "ユーザーだけ" },
    { do: revisePlan, by: "アプリ", denied: "AI だけ" },
    { do: noteWork, by: "同期", input: "始まった", denied: "アプリだけ（Agent Run の段階を受ける）" },
    { do: noteWork, by: "アプリ", input: "始まった" },
    { do: revisePlan, by: "ユーザー", denied: "AI だけ" },
    { do: noteWork, by: "ユーザー", input: "終わった", denied: "アプリだけ（Agent Run の段階を受ける）" },
    { do: noteWork, by: "アプリ", input: "終わった" },
    { do: addPendingCriteria, by: "同期", denied: "ユーザーだけ" },
    { do: complete, by: "ユーザー", input: "自分で" },
    { do: complete, by: "ユーザー", input: "自分で", denied: "やること のときだけ" },
    { do: dismiss, by: "ユーザー", input: "自分で", denied: "やること・完了待ちのときだけ" },
    { do: noteWork, by: "アプリ", input: "始まった", denied: "作業が始まるのは、やること のときだけ" },
    { do: defineCompletionByHand, by: "ユーザー", denied: "やること のときだけ" },
    { do: makeUndetermined, by: "ユーザー", denied: "やること のときだけ" },
    { do: revisePlan, by: "AI", denied: "やること のときだけ" },
  ],
};

export const reviewed = {
  "unused-field:number": "番号は画面で Task を指すためのもので、どの操作の可否にも使わない（作るときに振るだけ）。作ったあと変わらないことを、不変条件で確かめるために読んでいる",
  "equivalent-states:終わった · { outcome: done, reason: 自分で完了にした } · pendingReason=なし · 未定 · recurringDraft=なし/終わった · { outcome: dismissed, reason: 絞り込みの外になった } · pendingReason=なし · 未定 · recurringDraft=なし/終わった · { outcome: dismissed, reason: もう要らなくなった } · pendingReason=なし · 未定 · recurringDraft=なし/終わった · { outcome: merged } · pendingReason=なし · 未定 · recurringDraft=なし/終わった · { outcome: done, reason: 自分で完了にした } · pendingReason=なし · 満たした · recurringDraft=なし/終わった · { outcome: dismissed, reason: 絞り込みの外になった } · pendingReason=なし · 満たした · recurringDraft=なし/終わった · { outcome: dismissed, reason: もう要らなくなった } · pendingReason=なし · 満たした · recurringDraft=なし/終わった · { outcome: done, reason: 完了条件を満たした } · pendingReason=なし · 満たした · recurringDraft=なし/終わった · { outcome: merged } · pendingReason=なし · 満たした · recurringDraft=なし": "終わった Task は、どう終わったか（やり終えた・やらないことにした・まとめた）・完了条件の記録を見せるだけで、できること（やり直す）は同じ（自分で片付けた Task は AI では戻らない、だけが違う）",
  "equivalent-states:終わった · { outcome: dismissed, reason: 自分で片付けた } · pendingReason=なし · 未定 · recurringDraft=なし/終わった · { outcome: dismissed, reason: 自分で片付けた } · pendingReason=なし · 満たした · recurringDraft=なし": "終わった Task は、どう終わったか（やり終えた・やらないことにした・まとめた）・完了条件の記録を見せるだけで、できること（やり直す）は同じ（自分で片付けた Task は AI では戻らない、だけが違う）",
  "equivalent-states:終わった · { outcome: done, reason: 自分で完了にした } · pendingReason=なし · 未定 · {…}/終わった · { outcome: dismissed, reason: 絞り込みの外になった } · pendingReason=なし · 未定 · {…}/終わった · { outcome: dismissed, reason: もう要らなくなった } · pendingReason=なし · 未定 · {…}/終わった · { outcome: merged } · pendingReason=なし · 未定 · {…}/終わった · { outcome: done, reason: 自分で完了にした } · pendingReason=なし · 満たした · {…}/終わった · { outcome: dismissed, reason: 絞り込みの外になった } · pendingReason=なし · 満たした · {…}/終わった · { outcome: dismissed, reason: もう要らなくなった } · pendingReason=なし · 満たした · {…}/終わった · { outcome: done, reason: 完了条件を満たした } · pendingReason=なし · 満たした · {…}/終わった · { outcome: merged } · pendingReason=なし · 満たした · {…}": "終わった Task は、どう終わったか（やり終えた・やらないことにした・まとめた）・完了条件の記録を見せるだけで、できること（やり直す）は同じ（自分で片付けた Task は AI では戻らない、だけが違う）",
  "equivalent-states:終わった · { outcome: done, reason: 自分で完了にした } · pendingReason=なし · まだ · recurringDraft=なし/終わった · { outcome: dismissed, reason: 絞り込みの外になった } · pendingReason=なし · まだ · recurringDraft=なし/終わった · { outcome: dismissed, reason: もう要らなくなった } · pendingReason=なし · まだ · recurringDraft=なし/終わった · { outcome: merged } · pendingReason=なし · まだ · recurringDraft=なし/終わった · { outcome: done, reason: 完了条件を満たした } · pendingReason=なし · まだ · recurringDraft=なし": "終わった Task は、どう終わったか（やり終えた・やらないことにした・まとめた）・完了条件の記録を見せるだけで、できること（やり直す）は同じ（自分で片付けた Task は AI では戻らない、だけが違う）",
  "equivalent-states:終わった · { outcome: dismissed, reason: 自分で片付けた } · pendingReason=なし · 未定 · {…}/終わった · { outcome: dismissed, reason: 自分で片付けた } · pendingReason=なし · 満たした · {…}": "終わった Task は、どう終わったか（やり終えた・やらないことにした・まとめた）・完了条件の記録を見せるだけで、できること（やり直す）は同じ（自分で片付けた Task は AI では戻らない、だけが違う）",
  "equivalent-states:終わった · { outcome: done, reason: 自分で完了にした } · pendingReason=なし · まだ · {…}/終わった · { outcome: dismissed, reason: 絞り込みの外になった } · pendingReason=なし · まだ · {…}/終わった · { outcome: dismissed, reason: もう要らなくなった } · pendingReason=なし · まだ · {…}/終わった · { outcome: merged } · pendingReason=なし · まだ · {…}/終わった · { outcome: done, reason: 完了条件を満たした } · pendingReason=なし · まだ · {…}": "終わった Task は、どう終わったか（やり終えた・やらないことにした・まとめた）・完了条件の記録を見せるだけで、できること（やり直す）は同じ（自分で片付けた Task は AI では戻らない、だけが違う）",
  "anytime:proposeRecurring": "下書きは、どの列の Task にも置ける（終わった Task から、毎月の決まりにすることもある）。置くのは AI だけ（シナリオで確かめている）",
  "anytime:receive": "届いたものは、どの列の Task でも受け取る（終わった Task に事実の変化が届いたら、今の状況に「確かめる」を書く・やり直す）",
  "equivalent-states:完了待ち · closure=なし · 自分で完了にした · 未定 · recurringDraft=なし/完了待ち · closure=なし · 自分で完了にした · 満たした · recurringDraft=なし/完了待ち · closure=なし · 完了条件を満たした · 満たした · recurringDraft=なし": "完了待ちの Task は、完了待ちに入った理由と完了条件の記録が違っても、できること（完了のボタン・やり直す・やらないことにする）は同じ。理由は、すべて書き込めたときにその理由のまま終えるために持つ",
  "equivalent-states:完了待ち · closure=なし · 自分で完了にした · まだ · recurringDraft=なし/完了待ち · closure=なし · 完了条件を満たした · まだ · recurringDraft=なし": "完了待ちの Task は、完了待ちに入った理由と完了条件の記録が違っても、できること（完了のボタン・やり直す・やらないことにする）は同じ。理由は、すべて書き込めたときにその理由のまま終えるために持つ",
  "equivalent-states:完了待ち · closure=なし · 自分で完了にした · 未定 · {…}/完了待ち · closure=なし · 自分で完了にした · 満たした · {…}/完了待ち · closure=なし · 完了条件を満たした · 満たした · {…}": "完了待ちの Task は、完了待ちに入った理由と完了条件の記録が違っても、できること（完了のボタン・やり直す・やらないことにする）は同じ。理由は、すべて書き込めたときにその理由のまま終えるために持つ",
  "equivalent-states:完了待ち · closure=なし · 自分で完了にした · まだ · {…}/完了待ち · closure=なし · 完了条件を満たした · まだ · {…}": "完了待ちの Task は、完了待ちに入った理由と完了条件の記録が違っても、できること（完了のボタン・やり直す・やらないことにする）は同じ。理由は、すべて書き込めたときにその理由のまま終えるために持つ",
  "indistinguishable-example:noteWork:終わった,やめた": "作業が終わったか、やめたかは、出来事に残す言葉が違うだけで、Task の項目は変えない",
  "anytime:addPendingCriteria": "まだの完了条件ができるのは、分かれ道で決まっている枝を選んだ・完了条件の Action Item を戻したとき。完了条件が未定でも決まっていても、その時点でまだの完了条件があることになる",
  "anyone-can:notePriority": "優先度を決めた人（同期の規則・AI の判定・ユーザー）が、そのまま出来事に残る。だれが決めてよいかは Priority の側で確かめる",
  "same-for-similar-actors:notePriority": "優先度を決めた人を出来事に残すだけで、だれが決めてよいかは Priority の側で確かめる",
  "indistinguishable-example:receive:事実で項目が変わる,事実で何も変わらない,事実を判定できなかった,AI の作業の成果": "項目が変わるか・「確かめる」を書くかは、Task の出来事が残るかどうか（更新マークが付くかどうか）に出る。列などの状態は変わらないので、状態としては同じに見える",
  "anyone-can:noteProgress": "計画の中の Action Item・完了したときにすることが進んだことは、だれが進めても（ユーザー・AI・同期・アプリ）出来事として残す。だれが進めたかは出来事の by に残り、ユーザーが進めたものは更新マークにしない",
  "anytime:noteProgress": "計画の中の Action Item・完了したときにすることが進んだことは、だれが進めても（ユーザー・AI・同期・アプリ）出来事として残す。だれが進めたかは出来事の by に残り、ユーザーが進めたものは更新マークにしない",
  "ignores-input:noteProgress": "Action Item の進みか、完了したときにすることかは、出来事のどの項目かが違うだけで、Task の振る舞いは変えない",
  "same-for-similar-actors:noteProgress": "計画の中の Action Item・完了したときにすることが進んだことは、だれが進めても（ユーザー・AI・同期・アプリ）出来事として残す。だれが進めたかは出来事の by に残り、ユーザーが進めたものは更新マークにしない",
  "anytime:noteAiFailed": "後から行った処理の結果は、Task がどの列にあっても残す（定期の Task の下書きは、終わった Task からも頼める。計画を考えている間に Task が終わることもある）",
  "ignores-input:noteAiFailed": "何ができなかったか（計画・先の計画・定期の下書き）は、今の状況に書く文が違うだけで、Task の列・完了条件は変えない",
  "anytime:view": "Task は、どの列でもユーザーが見られる（終わった Task も、最近片付いたものから見る）",
  "anyone-can:attachFact": "事実を持たせるのは、振り分けた人（同期・AI・ユーザー）の決定の結果。誰が決めても、Task は同じように持つ",
  "same-for-similar-actors:attachFact": "事実を持たせるのは、誰が振り分けたかによらない",
  "anytime:detachFact": "ユーザーは、いつでも Task から事実を外せる（終わった Task でも、記録を直すために外せる）",
  "same-for-similar-actors:complete": "完了条件を満たして終えるのは、最後の完了条件を果たしたのが同期（条件を見張る Watcher・承認した書き込み）でも AI でも同じ。自分で完了にできるのはユーザーだけ（シナリオで確かめている）",
  "anyone-can:satisfyCompletion": "完了条件を満たすのは、最後の完了条件の Action Item を果たした人（ユーザー・同期・AI）の操作の結果。誰が果たしても同じ",
  "same-for-similar-actors:satisfyCompletion": "完了条件を満たすのは、最後の完了条件を誰が果たしたかによらない",
};

export const questions = [];
