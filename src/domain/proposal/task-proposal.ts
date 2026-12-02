import { DateTime, Effect, Schema } from "effect";
import { guard } from "../denied.js";

// specs/task-proposal.spec.ts の TaskProposal（計画の案は、計画の縦の一本で足す）

export const ProposalKind = Schema.Literals(["新しい Task", "既存の Task に足す", "切り出す"]);
export type ProposalKind = typeof ProposalKind.Type;

/** 足す提案の見直し案の項目 1 つ（ADR-0028）。どの事実から出た作業か（sourceItemId）を持つ */
export const ProposalItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  sourceItemId: Schema.String,
  /** 同じ作業をあとから求めた、ほかの事実（もとの事実が片付いても、これが残れば項目を残す） */
  supportedBy: Schema.optional(Schema.Array(Schema.String)),
  /** 計画にすでにあるかを確かめたときの、寄せ先の計画の指紋（変わっていなければ聞き直さない。有料の呼び出しを減らす） */
  plannedCheck: Schema.optional(Schema.String),
});
export type ProposalItem = typeof ProposalItem.Type;

export const TaskProposal = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["提案中", "受け入れた", "見送った", "取り下げた"]),
  kind: ProposalKind,
  title: Schema.String,
  brief: Schema.String,
  targetTaskId: Schema.NullOr(Schema.String),
  sourceItemIds: Schema.Array(Schema.String),
  judgment: Schema.String,
  createdAt: Schema.String,
  /** 提案のもとになった作業（事実が変わったときに、同じ判定をし直すため）。持つ前に保存した提案も読めるよう、なくてもよい */
  work: Schema.optional(Schema.NullOr(Schema.Struct({ title: Schema.String, detail: Schema.String }))),
  /** 切り出す提案で、寄せ先から切り出す Action Item（task-proposal.spec の plan）。持つ前に保存した提案も読めるよう、なくてもよい */
  itemIds: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  /** 足す提案の見直し案の項目（ADR-0028）。持つ前に保存した足す提案は、work を 1 つ目の項目として読む */
  items: Schema.optional(Schema.NullOr(Schema.Array(ProposalItem))),
  /** ユーザーが外した作業。同じ見直し案に戻さない（ADR-0028） */
  removedWorks: Schema.optional(Schema.Array(Schema.Struct({ title: Schema.String, detail: Schema.String }))),
});
export type TaskProposal = typeof TaskProposal.Type;

export type ProposalActor = { readonly kind: "agent" } | { readonly kind: "user" };

/** 足す提案の見直し案の項目。項目を持つ前に保存した足す提案は、作業を 1 つ目の項目として読む */
export const itemsOf = (proposal: TaskProposal): ReadonlyArray<ProposalItem> => {
  if (proposal.kind !== "既存の Task に足す") return [];
  if (proposal.items != null) return proposal.items;
  const work = proposal.work ?? { title: proposal.title, detail: proposal.brief };
  // 項目を持つ前は、addFact で足した事実もすべて、この 1 つの作業の事実だった
  return [{ id: proposal.id, title: work.title, detail: work.detail, sourceItemId: proposal.sourceItemIds[0] ?? "", supportedBy: proposal.sourceItemIds.slice(1) }];
};

/** 項目を求めている事実（もとの事実と、あとから同じ作業を求めた事実） */
export const sourcesOf = (item: ProposalItem): ReadonlyArray<string> => [item.sourceItemId, ...(item.supportedBy ?? [])];

/** 同じ作業を求める別の事実を、見直し案の項目の事実として足す（提案の事実にも足す。ADR-0028） */
export const supportItem = Effect.fn("TaskProposal.supportItem")(function* (proposal: TaskProposal, actor: ProposalActor, itemId: string, sourceItemId: string, judgment: string) {
  const withFact = yield* addFact(proposal, actor, sourceItemId, judgment);
  const items = itemsOf(proposal).map((item) => (item.id !== itemId || sourcesOf(item).includes(sourceItemId) ? item : { ...item, supportedBy: [...(item.supportedBy ?? []), sourceItemId] }));
  return { ...withFact, items };
});

export const propose = Effect.fn("TaskProposal.propose")(function* (
  input: {
    id: string;
    kind: ProposalKind;
    title: string;
    brief: string;
    targetTaskId: string | null;
    sourceItemId: string;
    judgment: string;
    work?: { title: string; detail: string } | null;
    itemIds?: ReadonlyArray<string> | null;
    /** 寄せ先に提案中の足す提案があるか（足す提案のときだけ読む） */
    openAddProposal?: "ない" | "ある";
  },
  actor: ProposalActor,
) {
  const ensure = guard("task-proposal", "initial");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(input.kind !== "既存の Task に足す" || input.openAddProposal !== "ある", "寄せ先に提案中の足す提案がないときだけ（あれば、その見直し案の項目に足す）");
  const proposal: TaskProposal = {
    id: input.id,
    status: "提案中",
    kind: input.kind,
    title: input.title,
    brief: input.brief,
    targetTaskId: input.targetTaskId,
    sourceItemIds: [input.sourceItemId],
    judgment: input.judgment,
    createdAt: DateTime.formatIso(yield* DateTime.now),
    work: input.work ?? null,
    itemIds: input.itemIds ?? null,
  };
  if (input.kind !== "既存の Task に足す") return proposal;
  return { ...proposal, items: itemsOf(proposal) };
});

export const addFact = Effect.fn("TaskProposal.addFact")(function* (proposal: TaskProposal, actor: ProposalActor, sourceItemId: string, judgment: string) {
  const ensure = guard("task-proposal", "addFact");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(proposal.status === "提案中", "提案中のときだけ");
  const ids = proposal.sourceItemIds.includes(sourceItemId) ? proposal.sourceItemIds : [...proposal.sourceItemIds, sourceItemId];
  return { ...proposal, sourceItemIds: ids, judgment };
});

/** 足す提案の見直し案に項目を足す（同じ寄せ先へ足す作業が届いた。ADR-0028。まだない作業かは、呼ぶ側が確かめる） */
export const addItem = Effect.fn("TaskProposal.addItem")(function* (proposal: TaskProposal, actor: ProposalActor, item: ProposalItem, judgment: string) {
  const ensure = guard("task-proposal", "addFact");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(proposal.status === "提案中", "提案中のときだけ");
  const withFact = yield* addFact(proposal, actor, item.sourceItemId, judgment);
  return { ...withFact, items: [...itemsOf(proposal), item] };
});

/** 確信が上がったので自動で受け入れる。足す提案は、itemId の項目だけを見直し案から消し、ほかの項目が残れば提案のまま置く（ADR-0028） */
export const autoAccept = Effect.fn("TaskProposal.autoAccept")(function* (proposal: TaskProposal, actor: ProposalActor, confidence: "閾値を超えた" | "閾値に届かない", itemId?: string) {
  const ensure = guard("task-proposal", "autoAccept");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(proposal.status === "提案中", "提案中のときだけ");
  yield* ensure(proposal.kind !== "切り出す", "切り出すかは、ユーザーが決める");
  yield* ensure(confidence === "閾値を超えた", "判定し直した確率が、自動の閾値を超えたときだけ");
  if (proposal.kind !== "既存の Task に足す" || itemId === undefined) return { ...proposal, status: "受け入れた" as const };
  const remaining = itemsOf(proposal).filter((item) => item.id !== itemId);
  return { ...proposal, items: remaining, status: remaining.length === 0 ? ("受け入れた" as const) : ("提案中" as const) };
});

/**
 * もとの事実が片付いたので取り下げる。足す提案の見直し案は、その事実から出た項目だけを除き、項目がなくなったら取り下げる（ほかの事実の項目まで巻き込まない。ADR-0028）
 */
export const withdrawFor = Effect.fn("TaskProposal.withdrawFor")(function* (proposal: TaskProposal, actor: ProposalActor, sourceItemId: string) {
  if (proposal.kind !== "既存の Task に足す") return yield* withdraw(proposal, actor);
  // 同じ作業をまだ求める事実が残る項目は、片付いた事実だけを外して残す
  const remaining = itemsOf(proposal).flatMap((item) => {
    const [first, ...rest] = sourcesOf(item).filter((id) => id !== sourceItemId);
    return first === undefined ? [] : [{ ...item, sourceItemId: first, supportedBy: rest }];
  });
  if (remaining.length === 0) return yield* withdraw(proposal, actor);
  const ensure = guard("task-proposal", "withdraw");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(proposal.status === "提案中" || proposal.status === "見送った", "提案中か見送ったときだけ");
  return { ...proposal, items: remaining, sourceItemIds: proposal.sourceItemIds.filter((id) => id !== sourceItemId) };
});

/** 計画に入った項目を除く（AI が、寄せ先の計画にすでにあると確信した。項目がなくなったら取り下げる。ADR-0028） */
export const dropPlannedItem = Effect.fn("TaskProposal.dropPlannedItem")(function* (proposal: TaskProposal, actor: ProposalActor, itemId: string) {
  const ensure = guard("task-proposal", "dropPlannedItem");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(proposal.status === "提案中", "提案中のときだけ");
  yield* ensure(proposal.kind === "既存の Task に足す", "足す提案だけ（項目を並べるのは足す提案だけ）");
  const remaining = itemsOf(proposal).filter((item) => item.id !== itemId);
  return { ...proposal, items: remaining, status: remaining.length === 0 ? ("取り下げた" as const) : ("提案中" as const) };
});

/** 項目を外す（外した作業は覚えて、同じ見直し案に戻さない。すべて外したら見送ったにする。ADR-0028） */
export const removeItem = Effect.fn("TaskProposal.removeItem")(function* (proposal: TaskProposal, actor: ProposalActor, itemId: string) {
  const ensure = guard("task-proposal", "removeItem");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(proposal.status === "提案中", "提案中のときだけ");
  yield* ensure(proposal.kind === "既存の Task に足す", "足す提案だけ（項目を並べるのは足す提案だけ）");
  const items = itemsOf(proposal);
  const removed = items.find((item) => item.id === itemId);
  const remaining = items.filter((item) => item.id !== itemId);
  return {
    ...proposal,
    items: remaining,
    removedWorks: removed === undefined ? (proposal.removedWorks ?? []) : [...(proposal.removedWorks ?? []), { title: removed.title, detail: removed.detail }],
    status: remaining.length === 0 ? ("見送った" as const) : ("提案中" as const),
  };
});

export const accept = Effect.fn("TaskProposal.accept")(function* (proposal: TaskProposal, actor: ProposalActor) {
  const ensure = guard("task-proposal", "accept");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(proposal.status === "提案中", "提案中のときだけ");
  return { ...proposal, status: "受け入れた" as const };
});

export const decline = Effect.fn("TaskProposal.decline")(function* (proposal: TaskProposal, actor: ProposalActor) {
  const ensure = guard("task-proposal", "decline");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(proposal.status === "提案中", "提案中のときだけ");
  return { ...proposal, status: "見送った" as const };
});

export const repropose = Effect.fn("TaskProposal.repropose")(function* (proposal: TaskProposal, actor: ProposalActor) {
  const ensure = guard("task-proposal", "repropose");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(proposal.status === "見送った", "見送ったときだけ");
  return { ...proposal, status: "提案中" as const };
});

export const withdraw = Effect.fn("TaskProposal.withdraw")(function* (proposal: TaskProposal, actor: ProposalActor) {
  const ensure = guard("task-proposal", "withdraw");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(proposal.status === "提案中" || proposal.status === "見送った", "提案中か見送ったときだけ");
  return { ...proposal, status: "取り下げた" as const };
});
