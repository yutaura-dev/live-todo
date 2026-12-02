import { DateTime, Effect, Schema } from "effect";
import { DueDate } from "../values.js";
import { type ActionItem, appendItem, completionOf, fromDrafts, itemsOf, type PlanGroup, PlanGroupSchema, removeItems, retire, setItemDue as setPlanItemDue } from "../plan/plan.js";
import { RecurringSchedule } from "../recurring/recurring-task.js";
import { type ActivityBy, PLAN_FIELDS, TaskActivity, type TaskFieldChange } from "./activity.js";

// specs/task.spec.ts の Task。計画・事実・定期の Task・優先度は、それぞれの縦の一本で足す

export const TaskStatus = Schema.Literals(["やること", "完了待ち", "終わった"]);
export type TaskStatus = typeof TaskStatus.Type;
export const Completion = Schema.Literals(["未定", "まだ", "満たした"]);
export const CompleteReason = Schema.Literals(["自分で完了にした", "完了条件を満たした"]);
export type CompleteReason = typeof CompleteReason.Type;
export const DismissReason = Schema.Literals(["自分で片付けた", "絞り込みの外になった", "もう要らなくなった"]);
export type DismissReason = typeof DismissReason.Type;
export const Origin = Schema.Literals(["事実から自動で作った", "提案を受け入れた", "手で足した", "定期の Task から作った", "切り出した"]);
export type Origin = typeof Origin.Type;

export const Closure = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("done"), reason: CompleteReason }),
  Schema.Struct({ outcome: Schema.Literal("dismissed"), reason: DismissReason }),
  Schema.Struct({ outcome: Schema.Literal("merged"), into: Schema.String }),
]);

export const RecurringDraft = Schema.Struct({ title: Schema.String, schedule: RecurringSchedule, steps: Schema.Array(Schema.String) });
export type RecurringDraft = typeof RecurringDraft.Type;

export const Task = Schema.Struct({
  id: Schema.String,
  status: TaskStatus,
  closure: Schema.NullOr(Closure),
  pendingReason: Schema.NullOr(CompleteReason),
  completion: Completion,
  title: Schema.String,
  brief: Schema.NullOr(Schema.String),
  due: Schema.NullOr(DueDate),
  blocksOthers: Schema.Boolean,
  /** この Task についての事実（つながりの持ち主は Task。1 つの事実を、いくつの Task が持ってもよい） */
  sourceItemIds: Schema.Array(Schema.String),
  /** 次にやることの計画（まだ立てていなければ null） */
  plan: Schema.NullOr(PlanGroupSchema),
  /** 立て直す前の計画（済んだことは消さずに残す。今の完了条件には数えない） */
  previousPlans: Schema.Array(PlanGroupSchema),
  history: Schema.Array(TaskActivity),
  /** 定期の Task から作ったなら、どの決まりのどの回か（回は予定日）。同じ決まりの同じ回は、Task が 1 つまで */
  recurrence: Schema.NullOr(Schema.Struct({ recurringTaskId: Schema.String, occurrence: Schema.String })),
  /** AI が「定期の Task にしませんか」と置いた下書き。決まりを作るのは、ユーザーが承認してから */
  recurringDraft: Schema.NullOr(RecurringDraft),
  lastSeenAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Task = typeof Task.Type;

export type Actor = { readonly kind: "user" } | { readonly kind: "sync" } | { readonly kind: "agent" } | { readonly kind: "app" };

/** spec の ensure に当たる。reason は spec の理由の文のまま（テストと画面が同じ言葉で断る） */
export class TaskDenied extends Schema.TaggedError<TaskDenied>()("TaskDenied", { operation: Schema.String, reason: Schema.String }) {}

const BY: Record<Actor["kind"], ActivityBy> = { user: "ユーザー", agent: "AI", sync: "同期", app: "アプリ" };
const CREATED_BY: Record<Origin, Actor["kind"]> = {
  事実から自動で作った: "agent",
  提案を受け入れた: "user",
  手で足した: "user",
  "定期の Task から作った": "app",
  切り出した: "user",
};

const isOpen = (task: Task) => task.status === "やること";
const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const guard = (operation: string) => (holds: boolean, reason: string) => (holds ? Effect.void : Effect.fail(new TaskDenied({ operation, reason })));

/** 出来事を 1 つ足す。前と後が同じ変化は残さず、変化が残らなければ出来事も足さない（task-activity.value.ts の不変条件） */
const noted = (task: Task, actor: Actor, changes: ReadonlyArray<TaskFieldChange>, next: Partial<Task>, cause: string | null = null) =>
  Effect.gen(function* () {
    const kept = changes.filter((change) => PLAN_FIELDS.includes(change.field) || change.before !== change.after);
    if (kept.length === 0) return { ...task, ...next };
    const occurredAt = yield* nowIso;
    const activity: TaskActivity = { kind: "変わった", by: BY[actor.kind], occurredAt, changes: kept, cause };
    return { ...task, ...next, history: [...task.history, activity], updatedAt: occurredAt };
  });

export const create = Effect.fn("Task.create")(function* (input: {
  id: string;
  title: string;
  actor: Actor;
  origin: Origin;
  brief?: string | null;
  due?: DueDate | null;
  blocksOthers?: boolean;
  sourceItemIds?: ReadonlyArray<string>;
  plan?: PlanGroup | null;
  recurrence?: { readonly recurringTaskId: string; readonly occurrence: string } | null;
}) {
  const ensure = guard("initial");
  yield* ensure(input.actor.kind === CREATED_BY[input.origin], "事実から自動で作るのは AI、提案を受け入れる・手で足す・切り出すのはユーザー、定期の Task の回はアプリだけ");
  // spec にはない、実装の入力の検証（題のない Task はボードで見分けられない）
  yield* ensure(input.title.trim() !== "", "何をするかが要る");
  const now = yield* nowIso;
  const task: Task = {
    id: input.id,
    status: "やること",
    closure: null,
    pendingReason: null,
    completion: completionOf(input.plan ?? null),
    title: input.title.trim(),
    brief: input.brief ?? null,
    due: input.due ?? null,
    blocksOthers: input.blocksOthers ?? false,
    sourceItemIds: [...(input.sourceItemIds ?? [])],
    plan: input.plan ?? null,
    previousPlans: [],
    recurrence: input.recurrence ?? null,
    recurringDraft: null,
    history: [{ kind: "できた", by: BY[input.actor.kind], occurredAt: now, changes: [], cause: input.origin }],
    lastSeenAt: null,
    createdAt: now,
    updatedAt: now,
  };
  return task;
});

export const complete = Effect.fn("Task.complete")(function* (
  task: Task,
  actor: Actor,
  reason: CompleteReason,
  facts: { effects: "完了したときにすることがない" | "完了したときにすることがある"; added: "足した項目はすべて済んだ" | "足した項目にまだのものがある" },
) {
  const ensure = guard("complete");
  yield* ensure(reason !== "自分で完了にした" || actor.kind === "user", "自分で完了にするのはユーザーだけ");
  yield* ensure(isOpen(task), "やること のときだけ");
  yield* ensure(reason !== "完了条件を満たした" || task.completion === "満たした", "完了条件で終えるのは、完了条件をすべて満たしたときだけ");
  yield* ensure(
    reason !== "完了条件を満たした" || facts.added === "足した項目はすべて済んだ",
    "完了条件で自動で終えるのは、事実から計画に足した項目がすべて済んだときだけ（残っていれば、切り出しを提案する）",
  );
  if (facts.effects === "完了したときにすることがある") {
    return yield* noted(task, actor, [{ field: "列", before: task.status, after: "完了待ち", target: null }], { status: "完了待ち", pendingReason: reason });
  }
  return yield* noted(
    task,
    actor,
    [
      { field: "列", before: task.status, after: "終わった", target: null },
      { field: "どう終わったか", before: null, after: reason, target: null },
    ],
    { status: "終わった", closure: { outcome: "done", reason } },
  );
});

/** 完了待ちのチェックリストを確かめて、完了のボタンを押す（☑ の付いたものの書き込みを頼むのは、押したことを承認として呼び手がする） */
export const confirmCompletion = Effect.fn("Task.confirmCompletion")(function* (task: Task, actor: Actor, list: "見せたとおり" | "変わった") {
  const ensure = guard("confirmCompletion");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.status === "完了待ち", "完了待ちのときだけ");
  yield* ensure(list === "見せたとおり", "見せたチェックリストが今も同じときだけ（見せたあとに足された・取りやめたものがあれば、見せ直す）");
  return task;
});

/** 完了したときにすることが、すべて書き込めた・外されたので、完了待ちに入ったときの理由のまま終える */
export const finishCompletion = Effect.fn("Task.finishCompletion")(function* (task: Task, actor: Actor, effects: "すべて済んだ" | "まだ・書き込めなかったものがある") {
  const ensure = guard("finishCompletion");
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(task.status === "完了待ち", "完了待ちのときだけ");
  yield* ensure(effects === "すべて済んだ", "完了したときにすることが、すべて書き込めた・外されたときだけ");
  const reason = task.pendingReason ?? "自分で完了にした";
  return yield* noted(
    task,
    actor,
    [
      { field: "列", before: "完了待ち", after: "終わった", target: null },
      { field: "どう終わったか", before: null, after: reason, target: null },
    ],
    { status: "終わった", pendingReason: null, closure: { outcome: "done", reason } },
  );
});

/** 完了したときにすることが進んだ（☑・書き込めた・書き込めなかった・取りやめた）のを残す。完了待ち・終わったあとでも残す（spec の noteProgress） */
export const noteEffects = Effect.fn("Task.noteEffects")(function* (task: Task, actor: Actor, plan: PlanGroup, target: string) {
  return yield* noted(task, actor, [{ field: "完了したときにすること", before: null, after: null, target }], { plan });
});

export const dismiss = Effect.fn("Task.dismiss")(function* (
  task: Task,
  actor: Actor,
  reason: DismissReason,
  inFlight: "頼んだものはない" | "頼んだものがある",
  /** 何を受けて終えたか（事実の変化から AI が終えたときの出来事。同じ変化を 2 度受け取らないためにも使う） */
  cause: string | null = null,
) {
  const ensure = guard("dismiss");
  const allowed = reason === "自分で片付けた" ? "user" : reason === "絞り込みの外になった" ? "sync" : "agent";
  yield* ensure(actor.kind === allowed, "自分で片付けるのはユーザー、絞り込みの外は同期、もう要らないと判定するのは AI だけ");
  yield* ensure(isOpen(task) || task.status === "完了待ち", "やること・完了待ちのときだけ");
  yield* ensure(inFlight === "頼んだものはない", "書き込みを頼んで結果を待っている完了したときにすることがないときだけ（宙に浮かないように）");
  const skipped = task.plan === null ? [] : itemsOf(task.plan).filter((item) => item.status === "まだ");
  return yield* noted(
    task,
    actor,
    [
      { field: "列", before: task.status, after: "終わった", target: null },
      { field: "どう終わったか", before: null, after: reason, target: null },
      ...skipped.map((item) => ({ field: "Action Item の進み" as const, before: null, after: null, target: item.id })),
    ],
    { status: "終わった", pendingReason: null, closure: { outcome: "dismissed", reason }, plan: task.plan === null ? null : retire(task.plan) },
    cause,
  );
});

export const reopen = Effect.fn("Task.reopen")(function* (task: Task, actor: Actor, inFlight: "頼んだものはない" | "頼んだものがある") {
  const ensure = guard("reopen");
  yield* ensure(actor.kind === "user" || actor.kind === "agent", "ユーザーか AI だけ");
  yield* ensure(task.status === "終わった" || task.status === "完了待ち", "終わった・完了待ちのときだけ");
  yield* ensure(inFlight === "頼んだものはない", "書き込みを頼んで結果を待っている完了したときにすることがないときだけ（宙に浮かないように）");
  yield* ensure(
    actor.kind !== "agent" || !(task.closure?.outcome === "dismissed" && task.closure.reason === "自分で片付けた"),
    "自分で片付けた Task は、AI では戻らない",
  );
  return yield* noted(task, actor, [{ field: "列", before: task.status, after: "やること", target: null }], {
    status: "やること",
    closure: null,
    pendingReason: null,
    completion: "未定",
  });
});

export const setDue = Effect.fn("Task.setDue")(function* (task: Task, actor: Actor, due: DueDate | null) {
  const ensure = guard("setDue");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(isOpen(task), "やること のときだけ");
  return yield* noted(task, actor, [{ field: "期日", before: task.due?.text ?? null, after: due?.text ?? null, target: null }], { due });
});

/** まだの Action Item の期日を直す（action-item.spec の setDue）。どの Action Item の期日かを、出来事の target に残す */
export const setItemDue = Effect.fn("Task.setItemDue")(function* (task: Task, actor: Actor, itemId: string, due: DueDate | null) {
  if (task.plan === null) return yield* new TaskDenied({ operation: "setItemDue", reason: "計画があるときだけ" });
  const before = itemsOf(task.plan).find((item) => item.id === itemId)?.definition.due ?? null;
  const plan = yield* setPlanItemDue(task.plan, itemId, actor, due, isOpen(task) ? "やること" : "やることでない");
  return yield* noted(task, actor, [{ field: "期日", before: before?.text ?? null, after: due?.text ?? null, target: itemId }], { plan });
});

export const defineCompletionByHand = Effect.fn("Task.defineCompletionByHand")(function* (task: Task, actor: Actor) {
  const ensure = guard("defineCompletionByHand");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(isOpen(task), "やること のときだけ");
  yield* ensure(task.completion === "未定", "完了条件が決まっていないときだけ");
  return yield* noted(task, actor, [{ field: "完了条件", before: "未定", after: "まだ", target: null }], { completion: "まだ" });
});

/**
 * 計画を立て直す（Generation が、Task の dossier と届いたものから計画を書く）。前の計画は previousPlans に移す。
 * 完了条件は、新しい計画から導く（task.spec の revisePlan は「まだ」にするが、選んでから考える選択肢があれば未定のまま）
 */
export const revisePlan = Effect.fn("Task.revisePlan")(function* (task: Task, actor: Actor, plan: PlanGroup) {
  const ensure = guard("revisePlan");
  yield* ensure(actor.kind === "agent", "AI だけ");
  yield* ensure(isOpen(task), "やること のときだけ");
  const completion = completionOf(plan);
  return yield* noted(task, actor, [{ field: "計画", before: null, after: null, target: null }, { field: "完了条件", before: task.completion, after: completion, target: null }], {
    plan,
    previousPlans: task.plan === null ? task.previousPlans : [...task.previousPlans, retire(task.plan)],
    completion,
  });
});

/**
 * 計画の中の Action Item が進んだ（済んだ・やらない・戻した・選んだ・足した）。だれが進めたかと一緒に出来事に残し、完了条件を導き直す
 *
 * 完了条件をすべて満たしたら、spec の satisfyCompletion に当たる（Task を終えるかは、呼ぶ側が complete で決める）
 */
export const noteProgress = Effect.fn("Task.noteProgress")(function* (task: Task, actor: Actor, plan: PlanGroup, target: string) {
  yield* guard("noteProgress")(isOpen(task), "やること のときだけ");
  const completion = completionOf(plan);
  return yield* noted(task, actor, [{ field: "Action Item の進み", before: null, after: null, target }, { field: "完了条件", before: task.completion, after: completion, target: null }], { plan, completion });
});

/**
 * 届いたもの（Task Input）を受け取る。事実・AI の作業の成果は AI が、書き込めなかったはアプリが、Task の言葉に置き換える
 *
 * 判定できなかった（refusal・閾値の間・想定外の応答）ときも黙って何も変えず、今の状況に「確かめる」を書く（fail closed）。
 * 同じ入力が 2 度届いても、反映は 1 回にする（cause で分かる）。
 */
export const receive = Effect.fn("Task.receive")(function* (
  task: Task,
  actor: Actor,
  input: "事実" | "書き込めなかった" | "AI の作業の成果",
  change: { title?: string | null; brief?: string | null },
  cause: string,
) {
  yield* guard("receive")(input === "書き込めなかった" ? actor.kind === "app" : actor.kind === "agent", "事実と AI の作業の成果は AI、書き込めなかったはアプリだけ");
  if (task.history.some((activity) => activity.cause === cause)) return task;
  const changes: TaskFieldChange[] = [];
  if (change.title !== undefined && change.title !== null) changes.push({ field: "何をするか", before: task.title, after: change.title, target: null });
  if (change.brief !== undefined) changes.push({ field: "今の状況と次の一手", before: task.brief, after: change.brief, target: null });
  return yield* noted(task, actor, changes, { ...(change.title ? { title: change.title } : {}), ...(change.brief !== undefined ? { brief: change.brief } : {}) }, cause);
});

/**
 * AI の作業が始まった・終わった・やめたことを、出来事に残す（Agent Run の段階を受けて、アプリが残す）
 *
 * 作業中かは Task に持たず、Agent Run から導く。終わった Task でも、作業が終わった・やめたことは残す（知らないうちに作業が消えないように）
 */
export const noteWork = Effect.fn("Task.noteWork")(function* (task: Task, actor: Actor, what: "始まった" | "終わった" | "やめた", cause: string) {
  yield* guard("noteWork")(actor.kind === "app", "アプリだけ（Agent Run の段階を受ける）");
  yield* guard("noteWork")(what !== "始まった" || isOpen(task), "作業が始まるのは、やること のときだけ");
  return yield* noted(task, actor, [{ field: "AI の作業", before: null, after: what, target: null }], {}, cause);
});

/** ユーザーがやらないことにした Task か（AI では戻らず、同じ件の事実が届いても作り直さない） */
export const isDeclinedByUser = (task: Task) => task.status === "終わった" && task.closure?.outcome === "dismissed" && task.closure.reason === "自分で片付けた";

const AI_FAILED_BRIEF = {
  計画: "計画を立てられなかった。もう一度頼む",
  先の計画: "選んだ選択肢の先の計画を立てられなかった。選び直すか、計画を立て直す",
  定期の下書き: "定期の Task の下書きを作れなかった。もう一度頼む",
} as const;

/**
 * 後から行った AI の処理（計画・選んだ選択肢の先の計画・定期の Task の下書き）ができなかったことを、今の状況に書く（task.spec の noteAiFailed）
 *
 * 列・完了条件・計画は変えない。今の状況は消さずに、後ろに書き足す（AI や人が書いた今の状況を、固定の文言で消さないため）。
 * 同じ文がもう書いてあれば出来事を増やさない（失敗が続いても、履歴を同じ出来事で埋めないため）
 */
export const noteAiFailed = Effect.fn("Task.noteAiFailed")(function* (task: Task, actor: Actor, what: keyof typeof AI_FAILED_BRIEF) {
  yield* guard("noteAiFailed")(actor.kind === "app", "アプリだけ（後から行った処理の結果を受ける）");
  const note = AI_FAILED_BRIEF[what];
  if (task.brief !== null && task.brief.endsWith(note)) return task;
  const brief = task.brief === null || task.brief.trim() === "" ? note : `${task.brief}\n${note}`;
  return yield* noted(task, actor, [{ field: "今の状況と次の一手", before: task.brief, after: brief, target: null }], { brief });
});

/** 事実を持つ（振り分けが、この Task の事実にすると決めた）。事実は出来事にしない（task-activity.value.ts） */
export const attachFact = Effect.fn("Task.attachFact")(function* (task: Task, _actor: Actor, sourceItemId: string) {
  yield* guard("attachFact")(task.status !== "終わった", "終わっていないときだけ");
  return task.sourceItemIds.includes(sourceItemId) ? task : { ...task, sourceItemIds: [...task.sourceItemIds, sourceItemId] };
});

/**
 * やらないことにした Task に、同じ件の事実を持たせる（戻さず、出来事も足さない）。
 * attachFact を緩めずに分ける理由: 提案の受け入れ・手の振り分けは、閉じた Task を attachFact が断ることで「もう開いていません」と返している。緩めると、閉じた Task に足して成功したように見え、依頼が消える
 */
export const keepDeclinedFact = Effect.fn("Task.keepDeclinedFact")(function* (task: Task, actor: Actor, sourceItemId: string) {
  const ensure = guard("keepDeclinedFact");
  yield* ensure(actor.kind === "agent", "AI だけ（振り分けが決める）");
  yield* ensure(isDeclinedByUser(task), "ユーザーがやらないことにした Task のときだけ");
  return task.sourceItemIds.includes(sourceItemId) ? task : { ...task, sourceItemIds: [...task.sourceItemIds, sourceItemId] };
});

/** 計画のまだの Action Item を、別の Task に切り出す（切り出した Action Item を返す。新しい Task は、呼ぶ側がそのもとの事実で作る） */
export const splitOut = Effect.fn("Task.splitOut")(function* (task: Task, actor: Actor, itemIds: ReadonlyArray<string>) {
  const ensure = guard("splitOut");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(isOpen(task), "やること のときだけ");
  const pending = task.plan === null ? [] : itemsOf(task.plan, { activeOnly: true }).filter((item) => item.status === "まだ");
  const items = pending.filter((item) => itemIds.includes(item.id));
  // spec にはない、実装の入力の検証（済んだ Action Item は、この Task でやったことなので残す）
  yield* ensure(itemIds.length > 0 && items.length === itemIds.length, "まだの Action Item だけ切り出せる");
  const plan = removeItems(task.plan!, new Set(itemIds));
  const changed = yield* noted(task, actor, [...itemIds.map((id) => ({ field: "計画" as const, before: null, after: "項目を切り出した", target: id })), { field: "完了条件", before: task.completion, after: completionOf(plan), target: null }], {
    plan,
    completion: completionOf(plan),
  });
  return { task: changed, items: items as ReadonlyArray<ActionItem> };
});

/** 別の Task にまとめて、この Task は終える（事実とまだの Action Item は、まとめ先が absorbMerged で受け取る） */
export const mergeInto = Effect.fn("Task.mergeInto")(function* (task: Task, actor: Actor, aiWork: "作業していない" | "作業中", into: string) {
  const ensure = guard("mergeInto");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(isOpen(task), "やること のときだけ");
  yield* ensure(aiWork === "作業していない", "AI が作業中でないときだけ");
  // spec にはない、実装の入力の検証
  yield* ensure(into !== task.id, "ほかの Task にだけまとめられる");
  return yield* noted(
    task,
    actor,
    [
      { field: "列", before: task.status, after: "終わった", target: null },
      { field: "どう終わったか", before: null, after: "別の Task にまとめた", target: null },
    ],
    { status: "終わった", pendingReason: null, closure: { outcome: "merged", into } },
  );
});

/** まとめた Task の事実と、まだの Action Item を受け取る（mergeInto のまとめ先） */
export const absorbMerged = Effect.fn("Task.absorbMerged")(function* (task: Task, actor: Actor, from: Task) {
  yield* guard("absorbMerged")(isOpen(task), "まとめ先がやること のときだけ");
  const moved = from.plan === null ? [] : itemsOf(from.plan, { activeOnly: true }).filter((item) => item.status === "まだ");
  const base = task.plan ?? fromDrafts({ type: "serial", items: [] }, () => "").plan;
  const plan = moved.length === 0 ? task.plan : moved.reduce((acc, item) => appendItem(acc, item), base);
  const sourceItemIds = [...new Set([...task.sourceItemIds, ...from.sourceItemIds])];
  return yield* noted(task, actor, [{ field: "計画", before: null, after: `「${from.title}」をまとめた`, target: from.id }, { field: "完了条件", before: task.completion, after: completionOf(plan), target: null }], {
    plan,
    sourceItemIds,
    completion: completionOf(plan),
  });
});

/** 事実を外す（ユーザーが外した・別の Task に移した・対象外にした） */
export const detachFact = Effect.fn("Task.detachFact")(function* (task: Task, actor: Actor, sourceItemId: string) {
  yield* guard("detachFact")(actor.kind === "user", "ユーザーだけ");
  return { ...task, sourceItemIds: task.sourceItemIds.filter((id) => id !== sourceItemId) };
});

/** 優先度の段階が変わった（優先度の決まり方から届く）。ラベル未定は「ラベル未定」として残す */
export const notePriority = Effect.fn("Task.notePriority")(function* (task: Task, actor: Actor, before: string | null, after: string | null) {
  yield* guard("notePriority")(isOpen(task), "やること のときだけ（終わった Task の優先度は判定しない）");
  return yield* noted(task, actor, [{ field: "優先度", before, after, target: null }], {});
});

/** 見ても、最後に変えた日時は変えない（Task の中身は変わらないので） */
export const view = Effect.fn("Task.view")(function* (task: Task, actor: Actor) {
  yield* guard("view")(actor.kind === "user", "ユーザーだけ");
  return { ...task, lastSeenAt: yield* nowIso };
});

/** 更新マークと新着（spec の判断表）。保存せず、履歴と最後に見た時刻から導く */
export function markOf(task: Task): "新着" | "更新マーク" | "なし" {
  if (task.lastSeenAt === null) return "新着";
  const seenAt = task.lastSeenAt;
  const lastBy = new Map<string, ActivityBy>();
  for (const activity of task.history) {
    if (activity.occurredAt <= seenAt) continue;
    for (const change of activity.changes) lastBy.set(change.field, activity.by);
  }
  return [...lastBy.values()].some((by) => by !== "ユーザー") ? "更新マーク" : "なし";
}

export const proposeRecurring = Effect.fn("Task.proposeRecurring")(function* (task: Task, actor: Actor, draft: RecurringDraft) {
  yield* guard("proposeRecurring")(actor.kind === "agent", "AI だけ");
  return { ...task, recurringDraft: draft };
});

/** 決まりは RecurringService が作る。ここでは下書きを消すだけ */
export const approveRecurring = Effect.fn("Task.approveRecurring")(function* (task: Task, actor: Actor) {
  const ensure = guard("approveRecurring");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.recurringDraft !== null, "下書きがあるときだけ");
  return { ...task, recurringDraft: null };
});

export const dismissRecurring = Effect.fn("Task.dismissRecurring")(function* (task: Task, actor: Actor) {
  const ensure = guard("dismissRecurring");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(task.recurringDraft !== null, "下書きがあるときだけ");
  return { ...task, recurringDraft: null };
});
