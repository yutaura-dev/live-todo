import { ensure } from "@yutaura/live-spec";
import type { Plan } from "./task.spec.ts";

/**
 * Task の提案（AI が「こうするとよいと思う」とユーザーに差し出すもの）。提案は Task ではないので、Task の数を増やさない。
 * 届いた事実から、新しい Task を作るか・既存の Task の計画に足すかを AI が決めきれなかったとき（確率が中間）と、
 * 完了条件を満たした Task に、事実から計画に足した項目がまだ残っていて、自動で閉じるのを止めたときにできる（ADR-0025）。
 * 提案には、関係する事実が届くたびに足されていく。確信が上がれば、AI が自動で受け入れる（ユーザーを待たない）。
 * 見送った提案の事実が、あとで行動を求めるように変われば、もう一度提案する。
 * 見送った提案は、期限を置かずに、もとの事実が開いている間は残す（もう一度提案するかは、同期がもともと見張っている事実の変化で決まるので、残しても手間はかからない。消すと「見送った」という判断ごと消え、同じ件の提案がまた出てしまう）。事実が片付いたら取り下げる。画面では、見送ったものは閉じた一覧に入れて目に入らないようにする。
 * 足す提案は、寄せ先の Task ごとに 1 つの見直し案にまとめる（ADR-0028）。提案中の足す提案は寄せ先ごとに 1 つまでで、足す提案にする作業が届いたら、新しい提案を作らずにその項目に足す。項目に足すのは、寄せ先の計画にも、見直し案の項目にも、ユーザーが外した・見送った作業にもない作業だけ（あるかは、計画にすでにあるかの問いにまとめて聞く）。項目はユーザーが 1 つずつ外せる。
 * 提案は、受け入れるか見送るかを決められるだけの材料と一緒に見せる: 提案の作業の中身（何を・どこで。中にあるリンクは、取り込んだ事実か、つないでいるアカウントのサイトのものだけ開ける）、足す提案なら寄せ先の Task（押すと開く）と、その今の計画（まだの手順と完了条件）。
 */
export type TaskProposal = {
  /** 提案の段階 */
  status: ProposalStatus;
  /** 何の提案か（作ったときに決まる） */
  kind: ProposalKind;
  /** 提案を見分ける ID */
  id: string;
  /** 作る Task の題（何をするか）。既存の Task に足す提案なら、足す Action Item の題 */
  title: string;
  /** 今の状況と、なぜ提案するか（Generation が書く。Decisions は理由を返さないので） */
  brief: string;
  /** 作る Task の計画の案（足す提案・切り出す提案なら、足す・切り出す Action Item の並び） */
  plan: Plan | null;
  /** 寄せ先の Task（既存の Task に足す・既存の Task から切り出す提案のとき。新しい Task の提案なら null） @ref task */
  targetTaskId: string | null;
  /** 提案のもとになった事実（足されていく） */
  sourceItemIds: string[];
  /** 判定の記録（問いの版・確率）。理由を返さない Decisions の判定を、あとから追えるように残す */
  judgment: string;
  createdAt: string;
};

export const ProposalStatus = {
  /** ユーザーが決めるのを待っている */
  open: "提案中",
  /** 受け入れた（ユーザーが受け入れたか、確信が上がって AI が自動で受け入れた）。Task を作ったか、既存の Task に足した */
  accepted: "受け入れた",
  /** ユーザーが見送った。もとの事実が開いている間は残し、事実が行動を求めるように変われば、もう一度提案する */
  declined: "見送った",
  /** もとの事実が片付いて（PR が merge された など）か、寄せ先の Task が終わって、提案が要らなくなった */
  withdrawn: "取り下げた",
} as const;
export type ProposalStatus = (typeof ProposalStatus)[keyof typeof ProposalStatus];

export const ProposalKind = {
  /** 新しい Task を作る（確率が中間で、自動では作らなかった） */
  newTask: "新しい Task",
  /** 既存の Task の計画に足す（寄せ先つき。確率が中間・寄せ先の完了条件が未定で、自動では足さなかった）。既定の操作は「足す」 */
  addToTask: "既存の Task に足す",
  /** 既存の Task から切り出す（完了条件を満たしたのに、事実から足した項目がまだ残っていて、自動で閉じるのを止めた） */
  splitOut: "切り出す",
} as const;
export type ProposalKind = (typeof ProposalKind)[keyof typeof ProposalKind];

type Actor = { kind: "agent" } | { kind: "user" } | { kind: "sync" };

export const actors: Record<string, Actor> = {
  AI: { kind: "agent" },
  ユーザー: { kind: "user" },
  同期: { kind: "sync" },
};

export const inputs = {
  initial: {
    "新しい Task": ["新しい Task", "ない"],
    "既存の Task に足す": ["既存の Task に足す", "ない"],
    寄せ先にもう見直し案がある: ["既存の Task に足す", "ある"],
    切り出す: ["切り出す", "ない"],
  },
  autoAccept: { 確信が上がった: ["閾値を超えた", "なくなる"], ほかの項目が残る: ["閾値を超えた", "残る"], まだ迷う: ["閾値に届かない", "なくなる"] },
  removeItem: { ほかの項目が残る: ["残る"], 最後の項目: ["なくなる"] },
  dropPlannedItem: { ほかの項目が残る: ["残る"], 最後の項目: ["なくなる"] },
  accept: { 提案どおり: ["提案どおり"], 別の形で: ["別の形で"] },
};

/** 提案する（AI が、判定が中間だった事実から・自動で閉じるのを止めた Task から） */
export function initial(actor: Actor, kind: ProposalKind, openAddProposal: "ない" | "ある"): TaskProposal {
  ensure(actor.kind === "agent", "AI だけ");
  ensure(kind !== "既存の Task に足す" || openAddProposal === "ない", "寄せ先に提案中の足す提案がないときだけ（あれば、その見直し案の項目に足す）");
  return {
    status: "提案中",
    kind,
    id: "p1",
    title: kind === "新しい Task" ? "監視の仕組みを見直す" : "リリース可否を返信する",
    brief: "障害の振り返りで、来月までに見直すことになった",
    plan: null,
    targetTaskId: kind === "新しい Task" ? null : "t1",
    sourceItemIds: ["s1"],
    judgment: "問い v1・確率 0.62",
    createdAt: "2026-11-28T00:00:00Z",
  };
}

/**
 * 関係する事実を足す（同じ件の事実が、受け入れる前に続けて届いた。新しい提案は作らない）
 *
 * 足す提案には、同じ寄せ先へ足す作業が届くたびに事実を足し、まだない作業なら項目にも足す（ADR-0028。別の事実から出た提案と同じ件かは聞かない）。以下は、新しい Task の提案の決め方。
 * 同じ事実から出た、同じ種類・同じ寄せ先・同じ題の提案は、聞かずに同じ件とみなす。
 * それ以外に、同じ種類・同じ寄せ先で提案中の提案があれば、Decisions に「この事実はこの提案と同じ件か」を聞き、確信が高いとき（初めは 0.8 以上。自動で Task を作る閾値と同じ）だけ、その提案に事実を足す。
 * 迷った・断られた・AI に届かなかったときは、別の提案として並べる（別の依頼を黙ってまとめて消さないため。fail closed）。別の提案が並ぶだけならユーザーが見て気づけるが、まとめて消えた依頼には気づけない
 */
export function addFact(proposal: TaskProposal, actor: Actor): TaskProposal {
  ensure(actor.kind === "agent", "AI だけ");
  ensure(proposal.status === "提案中", "提案中のときだけ");
  return { ...proposal, sourceItemIds: [...proposal.sourceItemIds, "s2"], judgment: "問い v1・確率 0.78" };
}

/**
 * 確信が上がったので、自動で受け入れる
 *
 * 事実が足されて判定し直した確率が、自動で作る・足す閾値を超えた。切り出す提案は、ユーザーが決める（自動で閉じるのを止めたあとの判断なので）。
 * 足す提案は、確信が上がった項目だけを寄せ先の計画に足して見直し案から消し、ほかの項目が残るなら提案のまま置く（ADR-0028）。
 *
 * 「確率が中間」の幅（提案にする範囲）と、自動で受け入れる閾値は、初めは次の値にする（自動で作る・足す閾値と同じ）。提案が毎朝いくつも溜まるようなら、幅を狭める。
 * - 事実が作業を求めているか: 0.7 以上なら判定し直しに進む（0.2 未満なら提案を取り下げる。その間は提案のまま置く）
 * - 新しい Task の提案（自分が新しく行動する必要があるか）: 0.55 以上 0.8 未満が中間。0.8 以上で自動で受け入れる（初めは 0.4 以上だったが、新しい Task の提案 7 件のうち 5 件が見送られ、見送った提案はどれも 0.55 未満だったので狭めた。2026-11-30、src/bench/README.md の記録）
 * - 既存の Task に足す提案（完了条件を満たしたあとも作業が残るか）: 0.35 以上 0.75 未満が中間。0.35 未満で自動で受け入れる（0.75 以上は別の Task の候補にする）
 */
export function autoAccept(proposal: TaskProposal, actor: Actor, confidence: "閾値を超えた" | "閾値に届かない", remaining: "残る" | "なくなる"): TaskProposal {
  ensure(actor.kind === "agent", "AI だけ");
  ensure(proposal.status === "提案中", "提案中のときだけ");
  ensure(proposal.kind !== "切り出す", "切り出すかは、ユーザーが決める");
  ensure(confidence === "閾値を超えた", "判定し直した確率が、自動の閾値を超えたときだけ");
  return { ...proposal, status: proposal.kind === "既存の Task に足す" && remaining === "残る" ? "提案中" : "受け入れた" };
}

/**
 * 計画に入った項目を除く（足す提案の見直し案の項目が、寄せ先の計画にすでにある・寄せ先の題そのものと同じと、Decisions が確信した）
 *
 * 受け入れても計画の写しが増えるだけで、Task を進めれば済むため（routing.spec の判定 2 の手前と同じ問い）。項目がなくなったら取り下げる（ADR-0028）。
 * 確かめるのは、アプリを起動したとき（その前に溜まった計画の写しを片付ける。起動は待たせない）。そのとき、同じ寄せ先に提案中の足す提案が複数あれば、先にいちばん古い提案に項目と事実をまとめ、ほかを取り下げる。
 * 見送った提案は確かめない（見送った判断を残す）。迷った・答えなかった・AI に届かなかったときは除かない（計画にない作業を、黙って消さないため）
 */
export function dropPlannedItem(proposal: TaskProposal, actor: Actor, remaining: "残る" | "なくなる"): TaskProposal {
  ensure(actor.kind === "agent", "AI だけ");
  ensure(proposal.status === "提案中", "提案中のときだけ");
  ensure(proposal.kind === "既存の Task に足す", "足す提案だけ（項目を並べるのは足す提案だけ）");
  return { ...proposal, status: remaining === "なくなる" ? "取り下げた" : "提案中" };
}

/**
 * 項目を外す（足す提案の見直し案から、要らない項目を除く）
 *
 * 外した作業は、同じ見直し案に戻さない。項目をすべて外したら、見送ったにする（ADR-0028）
 */
export function removeItem(proposal: TaskProposal, actor: Actor, remaining: "残る" | "なくなる"): TaskProposal {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(proposal.status === "提案中", "提案中のときだけ");
  ensure(proposal.kind === "既存の Task に足す", "足す提案だけ（項目を並べるのは足す提案だけ）");
  return { ...proposal, status: remaining === "なくなる" ? "見送った" : "提案中" };
}

/**
 * 受け入れる
 *
 * 提案どおり（新しい Task を作る・寄せ先の計画に足す・切り出す）か、別の形で（新しい Task の提案を既存の Task に足す・足す提案を新しい Task にする）受け入れる。
 * 受け入れたら、提案はすぐに受け入れたになり、画面は AI を待たない。Task を作る・切り出すのはその場で行い、寄せ先の計画に足す（足す作業の手間を Decisions に聞く）・Task の計画を立てるのは後から行う。その間、その Task を「処理中」と見せる。
 * 受け入れる時点で寄せ先の Task が開いていなければ、受け入れない（提案中のまま）。受け入れたあと足すまでの間に寄せ先の Task が終わったら、足すはずだった作業で新しい Task を作る（受け入れた作業を、黙って消さないため）。
 */
export function accept(proposal: TaskProposal, actor: Actor, _how: "提案どおり" | "別の形で"): TaskProposal {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(proposal.status === "提案中", "提案中のときだけ");
  return { ...proposal, status: "受け入れた" };
}

/** 見送る（Task も作らず、計画にも足さない） */
export function decline(proposal: TaskProposal, actor: Actor): TaskProposal {
  ensure(actor.kind === "user", "ユーザーだけ");
  ensure(proposal.status === "提案中", "提案中のときだけ");
  return { ...proposal, status: "見送った" };
}

/** もう一度提案する（見送った提案の事実が、あとで行動を求めるように変わった。たとえば、あとから自分へのレビュー依頼が付いた） */
export function repropose(proposal: TaskProposal, actor: Actor): TaskProposal {
  ensure(actor.kind === "agent", "AI だけ");
  ensure(proposal.status === "見送った", "見送ったときだけ");
  return { ...proposal, status: "提案中" };
}

/**
 * 取り下げる（もとの事実が片付いて、もう行動を求めない。PR が merge された・元の項目がなくなった など）
 *
 * 寄せ先の Task が終わった（やらないことにした・やり終えた・別の Task にまとめた）ときも、アプリが取り下げる（足す・切り出す提案は寄せ先の Task のための提案なので、受け入れても足す先がなく、見送った一覧に残しても判断の材料にならない）。
 * Task を終えたときに取り下げる。その前から終わっている Task の提案は、アプリを起動したときに取り下げる。Task をやり直しても、取り下げた提案は戻さない（要る作業なら、事実が変わったときにまた提案する）
 *
 * 足す提案の項目がすべて、計画に入った項目として除かれたとき（dropPlannedItem）も、アプリが取り下げる。
 * 足す提案の見直し案は、別々の事実から出た項目を持つので、もとの事実が片付いたときは、その事実から出た項目だけを除き、項目がなくなったら取り下げる（ほかの事実の項目まで巻き込まない。ADR-0028）。
 */
export function withdraw(proposal: TaskProposal, actor: Actor): TaskProposal {
  ensure(actor.kind === "agent", "AI だけ");
  ensure(proposal.status === "提案中" || proposal.status === "見送った", "提案中か見送ったときだけ");
  return { ...proposal, status: "取り下げた" };
}

export const invariants = {
  "受け入れた・取り下げた提案は、もう変わらない": (before: TaskProposal, after: TaskProposal) =>
    (before.status !== "受け入れた" && before.status !== "取り下げた") || before.status === after.status,
  "新しい Task の提案には寄せ先がなく、足す・切り出す提案には寄せ先がある": (proposal: TaskProposal) => (proposal.kind === "新しい Task") === (proposal.targetTaskId === null),
};

export const links = [
  { from: accept, to: "task", label: "新しい Task として受け入れたら、Task を作り、提案の事実を持たせる" },
  { from: accept, to: "task", action: "receive", label: "寄せ先に足すとして受け入れたら、寄せ先の Task が計画を直す（足した項目として印を付ける）" },
  { from: accept, to: "task", action: "splitOut", label: "切り出すとして受け入れたら、寄せ先の Task から項目を切り出す" },
  { from: accept, to: "task", label: "受け入れたあと足すまでの間に寄せ先の Task が終わっていたら、足すはずだった作業で新しい Task を作る" },
  { from: autoAccept, to: "task", label: "新しい Task の提案なら、Task を作る（自動で作った、として履歴に残す）" },
  { from: autoAccept, to: "task", action: "receive", label: "足す提案なら、寄せ先の Task が計画を直す" },
];

export const scenarios = {
  "提案するのは AI だけ": [{ do: initial, by: "同期", input: "新しい Task", denied: "AI だけ" }],
  "迷った事実は提案になり、受け入れて Task にする": [
    { do: initial, by: "AI", input: "新しい Task", expect: { status: "提案中" } },
    { do: addFact, by: "ユーザー", denied: "AI だけ" },
    { do: accept, by: "AI", input: "提案どおり", denied: "ユーザーだけ" },
    { do: accept, by: "ユーザー", input: "提案どおり", expect: { status: "受け入れた" } },
    { do: decline, by: "ユーザー", denied: "提案中のときだけ" },
  ],
  "関係する事実が続けて届いて確信が上がったら、自動で受け入れる": [
    { do: initial, by: "AI", input: "新しい Task" },
    { do: addFact, by: "AI", expect: { status: "提案中" } },
    { do: autoAccept, by: "AI", input: "まだ迷う", denied: "判定し直した確率が、自動の閾値を超えたときだけ" },
    { do: autoAccept, by: "ユーザー", input: "確信が上がった", denied: "AI だけ" },
    { do: addFact, by: "AI" },
    { do: autoAccept, by: "AI", input: "確信が上がった", expect: { status: "受け入れた" } },
    { do: addFact, by: "AI", denied: "提案中のときだけ" },
  ],
  "見送った提案は、事実が行動を求めるように変わったら、もう一度提案する": [
    { do: initial, by: "AI", input: "既存の Task に足す" },
    { do: decline, by: "AI", denied: "ユーザーだけ" },
    { do: decline, by: "ユーザー", expect: { status: "見送った" } },
    { do: repropose, by: "ユーザー", denied: "AI だけ" },
    { do: repropose, by: "AI", expect: { status: "提案中" } },
    { do: accept, by: "ユーザー", input: "別の形で", expect: { status: "受け入れた" } },
  ],
  "寄せ先に見直し案があれば、足す提案を新しく作らない": [
    { do: initial, by: "AI", input: "寄せ先にもう見直し案がある", denied: "寄せ先に提案中の足す提案がないときだけ（あれば、その見直し案の項目に足す）" },
  ],
  "同じ寄せ先への作業は 1 つの見直し案にまとまり、項目を外して受け入れる": [
    { do: initial, by: "AI", input: "既存の Task に足す", expect: { status: "提案中" } },
    { do: addFact, by: "AI", expect: { status: "提案中" } },
    { do: autoAccept, by: "AI", input: "ほかの項目が残る", expect: { status: "提案中" } },
    { do: removeItem, by: "AI", input: "ほかの項目が残る", denied: "ユーザーだけ" },
    { do: removeItem, by: "ユーザー", input: "ほかの項目が残る", expect: { status: "提案中" } },
    { do: accept, by: "ユーザー", input: "提案どおり", expect: { status: "受け入れた" } },
  ],
  "計画に入った項目は AI が除き、項目がなくなったら取り下げる": [
    { do: initial, by: "AI", input: "既存の Task に足す" },
    { do: dropPlannedItem, by: "ユーザー", input: "ほかの項目が残る", denied: "AI だけ" },
    { do: dropPlannedItem, by: "AI", input: "ほかの項目が残る", expect: { status: "提案中" } },
    { do: dropPlannedItem, by: "AI", input: "最後の項目", expect: { status: "取り下げた" } },
  ],
  "項目をすべて外したら、見送ったにする": [
    { do: initial, by: "AI", input: "既存の Task に足す" },
    { do: removeItem, by: "ユーザー", input: "最後の項目", expect: { status: "見送った" } },
  ],
  "新しい Task の提案には項目がなく、外せない": [
    { do: initial, by: "AI", input: "新しい Task" },
    { do: removeItem, by: "ユーザー", input: "ほかの項目が残る", denied: "足す提案だけ（項目を並べるのは足す提案だけ）" },
    { do: dropPlannedItem, by: "AI", input: "ほかの項目が残る", denied: "足す提案だけ（項目を並べるのは足す提案だけ）" },
  ],
  "切り出すかはユーザーが決め、もとの事実が片付いたら取り下げる": [
    { do: initial, by: "AI", input: "切り出す" },
    { do: autoAccept, by: "AI", input: "確信が上がった", denied: "切り出すかは、ユーザーが決める" },
    { do: withdraw, by: "ユーザー", denied: "AI だけ" },
    { do: withdraw, by: "AI", expect: { status: "取り下げた" } },
    { do: repropose, by: "AI", denied: "見送ったときだけ" },
  ],
};

export const reviewed = {
  "ignores-input:accept": "提案どおりか別の形かで変わるのは、何を作るか（新しい Task か、既存の Task の計画に足すか）で、つながり（links）に書いている。提案の段階はどちらも受け入れたになる",
};

export const questions = [];
