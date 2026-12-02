import { Effect, Option, Schema } from "effect";
import { Aspect, Effort, WaitEstimate as WaitEstimateSchema } from "../../llm/shared/vocabulary.js";
import { CompletionEffect, withdraw as withdrawEffect } from "../completion-effect/completion-effect.js";
import { guard } from "../denied.js";
import { DueDate } from "../values.js";

// specs/task.spec.ts の Plan・Branch と specs/action-item.spec.ts の Action Item、action-definition.value.ts の中身

export interface DraftTree {
  readonly type: "serial" | "parallel";
  readonly items: ReadonlyArray<Definition | DraftTree | EffectDraft>;
}
/** 完了したときにすることの中身（番に入らず、完了条件にもならない） */
export type EffectDraft = {
  readonly kind: "completionEffect";
  readonly title: string;
  readonly subjectUri: string;
  readonly operation: string;
  readonly paramsJson: string;
  /** 計画を立てたときに書き込み先が答えた版（Generation は書かない。withVersions が持たせる） */
  readonly version?: string | null | undefined;
};
/** 得るもの・失うもの 1 つ（観点は Decisions が、中身は Generation が決める） */
export type Point = { readonly aspect: Aspect; readonly detail: string };
export type Option = {
  readonly label: string;
  // 省くのは、この形より前に保存した計画を読めるようにするため（ないときは比べる材料がないものとして見せる）
  readonly gains?: ReadonlyArray<Point> | undefined;
  readonly costs?: ReadonlyArray<Point> | undefined;
  readonly unclear?: ReadonlyArray<Aspect> | undefined;
  readonly then: { readonly type: "planned"; readonly plan: DraftTree } | { readonly type: "planLater"; readonly direction: string };
};
/** 待つ見込み（長いほうの日数で優先度の余裕から引く。分からなければ null） */
export type WaitEstimate = { readonly text: string; readonly minDays: number; readonly maxDays: number; readonly businessDays: boolean };
// 場所・待つ見込みなどを省けるのは、これらを持つ前に保存した計画を読めるようにするため
export type How =
  | { readonly type: "human"; readonly place?: { readonly url: string; readonly label: string } | null | undefined }
  | { readonly type: "claude"; readonly tools?: "読むだけ" | "直す" | undefined; readonly trigger: "on_request" | "auto"; readonly subjectUri?: string | null | undefined }
  | {
      readonly type: "condition";
      readonly subjectUri: string;
      readonly name: string;
      readonly label: string;
      readonly afterStart?: boolean | undefined;
      readonly expectedWait?: WaitEstimate | null | undefined;
    }
  | {
      readonly type: "write";
      readonly subjectUri: string;
      readonly operation: string;
      readonly paramsJson: string;
      readonly trigger: "on_request" | "auto";
      /** 計画を立てたときの対象の版（版を持たない操作は null）。この版のまま自動で書き込む。省くのは、版を持たせる前に保存した計画を読めるようにするため */
      readonly version?: string | null | undefined;
      /** 作る操作で、作る場所（作らない操作は null） */
      readonly place?: { readonly uri: string } | null | undefined;
    }
  | {
      readonly type: "decision";
      readonly kind: "確かめる" | "選ぶ";
      readonly question: string;
      readonly howToCheck: string | null;
      readonly options: ReadonlyArray<Option>;
      /** AI のおすすめ（選ぶ分かれ道で、Decisions が閾値以上で選んだときだけ） */
      readonly recommendation?: { readonly label: string; readonly reason: string } | null | undefined;
    };
const titlesOf = (tree: DraftTree): string[] => tree.items.flatMap((entry) => (isTree(entry) ? titlesOf(entry) : isEffectDraft(entry) ? [] : [entry.title]));

/** 選んだらどう進めるかを 1 行で（選ぶ人に見せ、Decisions・Generation に比べる材料として渡す） */
export const thenOf = (option: Option): string =>
  option.then.type === "planned" ? `このあと: ${titlesOf(option.then.plan).join(" → ")}` : `選んでから考える: ${option.then.direction}`;

export type Definition = { readonly title: string; readonly effort: Effort; readonly due: DueDate | null; readonly completes: boolean; readonly how: How };
export type ItemStatus = "まだ" | "済んだ" | "やらなくなった";
export type ActionItem = {
  readonly id: string;
  readonly status: ItemStatus;
  readonly definition: Definition;
  readonly addedFrom: string | null;
  readonly chosen?: number | null | undefined;
  /** Claude Code に頼んだ作業（Agent Run）の ID。作業の段階と成果は Agent Run が持つ */
  readonly agentRunId?: string | null | undefined;
  /** 待つ条件を確かめた結果（待つ条件の Action Item だけ。まだ確かめていなければ省く） */
  readonly observed?: ConditionResult | undefined;
};
export type ConditionResult = "まだ" | "成り立った" | "達成できない";
export type PlanNode =
  | { readonly type: "item"; readonly item: ActionItem }
  | { readonly type: "group"; readonly group: PlanGroup }
  | { readonly type: "effect"; readonly effect: CompletionEffect }
  | { readonly type: "branch"; readonly decisionId: string; readonly option: string; readonly state: "進めている" | "取りやめた"; readonly plan: PlanGroup | null };
export interface PlanGroup {
  readonly arrangement: "serial" | "parallel";
  readonly nodes: ReadonlyArray<PlanNode>;
}

const suspendedDraft = Schema.suspend((): Schema.Codec<DraftTree> => DraftTreeSchema);
const suspendedGroup = Schema.suspend((): Schema.Codec<PlanGroup> => PlanGroupSchema);
const Trigger = Schema.Literals(["on_request", "auto"]);
const PointSchema = Schema.Struct({ aspect: Aspect, detail: Schema.String });
const HowSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("human"), place: Schema.optional(Schema.NullOr(Schema.Struct({ url: Schema.String, label: Schema.String }))) }),
  // subjectUri は作業が追う元の項目（片付いたら、やめるか続けるかを判断させる）。対象を持つ前に保存した計画も読めるよう、なくてもよい。
  // tools（読むだけ・直す）は前の版の道具の段で、読めるようにだけ残し、使わない（ADR-0027）
  Schema.Struct({ type: Schema.Literal("claude"), tools: Schema.optional(Schema.Literals(["読むだけ", "直す"])), trigger: Trigger, subjectUri: Schema.optional(Schema.NullOr(Schema.String)) }),
  Schema.Struct({
    type: Schema.Literal("condition"),
    subjectUri: Schema.String,
    name: Schema.String,
    label: Schema.String,
    afterStart: Schema.optional(Schema.Boolean),
    expectedWait: Schema.optional(Schema.NullOr(WaitEstimateSchema)),
  }),
  Schema.Struct({
    type: Schema.Literal("write"),
    subjectUri: Schema.String,
    operation: Schema.String,
    paramsJson: Schema.String,
    trigger: Trigger,
    version: Schema.optional(Schema.NullOr(Schema.String)),
    place: Schema.optional(Schema.NullOr(Schema.Struct({ uri: Schema.String }))),
  }),
  Schema.Struct({
    type: Schema.Literal("decision"),
    kind: Schema.Literals(["確かめる", "選ぶ"]),
    question: Schema.String,
    howToCheck: Schema.NullOr(Schema.String),
    options: Schema.Array(
      Schema.Struct({
        label: Schema.String,
        gains: Schema.optional(Schema.Array(PointSchema)),
        costs: Schema.optional(Schema.Array(PointSchema)),
        unclear: Schema.optional(Schema.Array(Aspect)),
        then: Schema.Union([Schema.Struct({ type: Schema.Literal("planned"), plan: suspendedDraft }), Schema.Struct({ type: Schema.Literal("planLater"), direction: Schema.String })]),
      }),
    ),
    recommendation: Schema.optional(Schema.NullOr(Schema.Struct({ label: Schema.String, reason: Schema.String }))),
  }),
]);
export const DefinitionSchema = Schema.Struct({ title: Schema.String, effort: Effort, due: Schema.NullOr(DueDate), completes: Schema.Boolean, how: HowSchema });
const EffectDraftSchema = Schema.Struct({ kind: Schema.Literal("completionEffect"), title: Schema.String, subjectUri: Schema.String, operation: Schema.String, paramsJson: Schema.String, version: Schema.optional(Schema.NullOr(Schema.String)) });
const DraftTreeSchema: Schema.Codec<DraftTree> = Schema.Struct({ type: Schema.Literals(["serial", "parallel"]), items: Schema.Array(Schema.Union([DefinitionSchema, suspendedDraft, EffectDraftSchema])) });
const ActionItemSchema = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["まだ", "済んだ", "やらなくなった"]),
  definition: DefinitionSchema,
  addedFrom: Schema.NullOr(Schema.String),
  chosen: Schema.optional(Schema.NullOr(Schema.Number)),
  agentRunId: Schema.optional(Schema.NullOr(Schema.String)),
  observed: Schema.optional(Schema.Literals(["まだ", "成り立った", "達成できない"])),
});
const PlanNodeSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("item"), item: ActionItemSchema }),
  Schema.Struct({ type: Schema.Literal("group"), group: suspendedGroup }),
  Schema.Struct({ type: Schema.Literal("effect"), effect: CompletionEffect }),
  Schema.Struct({ type: Schema.Literal("branch"), decisionId: Schema.String, option: Schema.String, state: Schema.Literals(["進めている", "取りやめた"]), plan: Schema.NullOr(suspendedGroup) }),
]);
export const PlanGroupSchema: Schema.Codec<PlanGroup> = Schema.Struct({ arrangement: Schema.Literals(["serial", "parallel"]), nodes: Schema.Array(PlanNodeSchema) });

export type PlanActor = { readonly kind: "user" } | { readonly kind: "sync" } | { readonly kind: "agent" } | { readonly kind: "scheduler" } | { readonly kind: "app" };
export type Turn = "番が来ている" | "番待ち" | "済んだ" | "やらない";

const isTree = (entry: Definition | DraftTree | EffectDraft): entry is DraftTree => "items" in entry;
const isEffectDraft = (entry: Definition | DraftTree | EffectDraft): entry is EffectDraft => "kind" in entry && entry.kind === "completionEffect";

/** 下書きの完了したときにすることは、AI が足したものとして ☑ で置く。中身が JSON として読めなければ null にする（空の中身にすると、書き込み先が既定の方法で書き込んでしまう。null は書き込み先の形に合わず、書き込まない） */
const decodeParams = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const effectOf = (draft: EffectDraft, id: string): CompletionEffect => {
  const params = Option.getOrNull(decodeParams(draft.paramsJson));
  return { id, checked: true, delivery: "まだ", addedBy: { type: "AI" }, title: draft.title, subject: { uri: draft.subjectUri }, operation: draft.operation, params, version: draft.version ?? null, writeId: null };
};

/**
 * 計画を立てたときの、書き込む対象の版を持たせる（分かれ道の選択肢の先も、計画と一緒に見せるので同じとき）。
 * 版は、足したあと変えない（completion-effect.spec・write.spec の不変条件）ので、あとで見せるときに取り直さない
 */
export const withVersions = <E, R>(tree: DraftTree, versionOf: (subjectUri: string, operation: string, paramsJson: string) => Effect.Effect<string | null, E, R>): Effect.Effect<DraftTree, E, R> =>
  Effect.gen(function* () {
    const items: Array<Definition | DraftTree | EffectDraft> = [];
    for (const entry of tree.items) {
      if (isTree(entry)) items.push(yield* withVersions(entry, versionOf));
      else if (isEffectDraft(entry)) items.push({ ...entry, version: yield* versionOf(entry.subjectUri, entry.operation, entry.paramsJson) });
      else if (entry.how.type === "write") items.push({ ...entry, how: { ...entry.how, version: yield* versionOf(entry.how.subjectUri, entry.how.operation, entry.how.paramsJson) } });
      else if (entry.how.type === "decision") {
        const options: Option[] = [];
        for (const option of entry.how.options) options.push(option.then.type === "planned" ? { ...option, then: { type: "planned", plan: yield* withVersions(option.then.plan, versionOf) } } : option);
        items.push({ ...entry, how: { ...entry.how, options } });
      } else items.push(entry);
    }
    return { ...tree, items };
  });

/** 計画の中身（Generation の下書き・選んだ選択肢の先）から、Action Item の並びを作る */
export function fromDrafts(draft: DraftTree, nextId: () => string, addedFrom: string | null = null): { plan: PlanGroup } {
  const build = (tree: DraftTree): PlanGroup => ({
    arrangement: tree.type,
    nodes: tree.items.map((entry): PlanNode =>
      isTree(entry) ? { type: "group", group: build(entry) } : isEffectDraft(entry) ? { type: "effect", effect: effectOf(entry, nextId()) } : { type: "item", item: { id: nextId(), status: "まだ", definition: entry, addedFrom, chosen: null } },
    ),
  });
  return { plan: build(draft) };
}

const finished = (node: PlanNode): boolean => {
  if (node.type === "item") return node.item.status !== "まだ";
  if (node.type === "group") return node.group.nodes.every(finished);
  if (node.type === "effect") return true;
  if (node.state === "取りやめた") return true;
  return node.plan !== null && node.plan.nodes.every(finished);
};

/** 番を、Action Item ごとに出す（前から順の並びは、まだのものの先頭にだけ。同時の並びは、すべてに） */
export function turnsOf(plan: PlanGroup): Map<string, Turn> {
  const turns = new Map<string, Turn>();
  const walk = (group: PlanGroup, active: boolean) => {
    let open = active;
    for (const node of group.nodes) {
      const here = group.arrangement === "parallel" ? active : open;
      if (node.type === "item") turns.set(node.item.id, node.item.status === "済んだ" ? "済んだ" : node.item.status === "やらなくなった" ? "やらない" : here ? "番が来ている" : "番待ち");
      if (node.type === "group") walk(node.group, here);
      if (node.type === "branch" && node.plan !== null) walk(node.plan, here && node.state === "進めている");
      if (group.arrangement === "serial" && !finished(node)) open = false;
    }
  };
  walk(plan, true);
  return turns;
}

export const turnOf = (plan: PlanGroup, id: string): Turn | undefined => turnsOf(plan).get(id);

export function itemsOf(plan: PlanGroup, options: { activeOnly: boolean } = { activeOnly: false }): ActionItem[] {
  return plan.nodes.flatMap((node) => {
    if (node.type === "item") return [node.item];
    if (node.type === "group") return itemsOf(node.group, options);
    if (node.type === "effect") return [];
    if (options.activeOnly && node.state === "取りやめた") return [];
    return node.plan === null ? [] : itemsOf(node.plan, options);
  });
}

const findItem = (plan: PlanGroup, id: string) => itemsOf(plan).find((item) => item.id === id);

const mapItems = (plan: PlanGroup, change: (item: ActionItem) => ActionItem): PlanGroup => ({
  ...plan,
  nodes: plan.nodes.map((node) => {
    if (node.type === "item") return { ...node, item: change(node.item) };
    if (node.type === "group") return { ...node, group: mapItems(node.group, change) };
    if (node.type === "effect") return node;
    return node.plan === null ? node : { ...node, plan: mapItems(node.plan, change) };
  }),
});

const setStatus = (plan: PlanGroup, id: string, status: ItemStatus, chosen?: number) =>
  mapItems(plan, (item) => (item.id === id ? { ...item, status, ...(chosen === undefined ? {} : { chosen }) } : item));

/** 完了条件の状態を、計画から導く（task.spec の Completion） */
export function completionOf(plan: PlanGroup | null): "未定" | "まだ" | "満たした" {
  if (plan === null) return "未定";
  let undetermined = false;
  let pending = false;
  let criteria = 0;
  const walk = (group: PlanGroup) => {
    for (const node of group.nodes) {
      if (node.type === "group") walk(node.group);
      if (node.type === "branch") {
        if (node.state === "取りやめた") continue;
        if (node.plan === null) undetermined = true;
        else walk(node.plan);
      }
      if (node.type !== "item") continue;
      const { item } = node;
      if (item.definition.how.type === "decision" && item.status === "まだ") {
        for (const option of item.definition.how.options) {
          if (option.then.type === "planLater") undetermined = true;
          else if (draftHasCriteria(option.then.plan)) {
            criteria += 1;
            pending = true;
          }
        }
      }
      if (item.definition.completes && item.status !== "やらなくなった") {
        criteria += 1;
        if (item.status === "まだ") pending = true;
      }
    }
  };
  walk(plan);
  if (undetermined || criteria === 0) return "未定";
  return pending ? "まだ" : "満たした";
}

/**
 * 計画に、やらなくなったものを除いて、完了条件の印の付いた Action Item があるか（routing.spec の判定 2）。
 * completionOf が未定でも（先に選んでから考える分かれ道がある）、印の付いた項目があれば、届いた作業をその完了条件と比べられる
 */
export function hasCompletionCriteria(plan: PlanGroup | null): boolean {
  return plan !== null && itemsOf(plan).some((item) => item.definition.completes && item.status !== "やらなくなった");
}

const draftHasCriteria = (tree: DraftTree): boolean => tree.items.some((entry) => (isTree(entry) ? draftHasCriteria(entry) : !isEffectDraft(entry) && entry.completes));

const fulfilledByHand = (item: ActionItem) => item.definition.how.type === "human" || item.definition.how.type === "claude";

export const completeItem = Effect.fn("Plan.completeItem")(function* (plan: PlanGroup, id: string, actor: PlanActor) {
  const ensure = guard("action-item", "complete");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(item?.status === "まだ", "まだのときだけ");
  yield* ensure(turnOf(plan, id) === "番が来ている", "番が来ているときだけ");
  yield* ensure(item !== undefined && fulfilledByHand(item), "人か Claude Code が果たす Action Item だけ");
  return setStatus(plan, id, "済んだ");
});

/** 書き込みが承認されて成功したので、その Action Item を果たす（書き込みの結果を受けたアプリだけ） */
export const completeByWrite = Effect.fn("Plan.completeByWrite")(function* (plan: PlanGroup, id: string, actor: PlanActor) {
  const ensure = guard("action-item", "completeByWrite");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(item?.status === "まだ", "まだのときだけ");
  yield* ensure(turnOf(plan, id) === "番が来ている", "番が来ているときだけ");
  yield* ensure(item?.definition.how.type === "write", "書き込みで果たされる Action Item だけ");
  return setStatus(plan, id, "済んだ");
});

/** 待つ条件の Action Item の、確かめた結果（待つ条件でなければ null） */
export const conditionOf = (plan: PlanGroup, id: string): { readonly observed: ConditionResult } | null => {
  const item = findItem(plan, id);
  return item?.definition.how.type === "condition" ? { observed: item.observed ?? "まだ" } : null;
};
const withObserved = (plan: PlanGroup, id: string, observed: ConditionResult) => mapItems(plan, (item) => (item.id === id ? { ...item, observed } : item));

/** 待つ条件を確かめた結果が出る（Watcher が見つける）。番が来ていなくても、成り立ったことは持っておく */
export const observeCondition = Effect.fn("Plan.observeCondition")(function* (plan: PlanGroup, id: string, actor: PlanActor, verdict: "成り立った" | "達成できない") {
  const ensure = guard("action-item", "observeCondition");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(findItem(plan, id)?.status === "まだ", "まだのときだけ");
  yield* ensure(conditionOf(plan, id)?.observed === "まだ", "待つ条件で、まだ結果が出ていないときだけ");
  return withObserved(plan, id, verdict);
});

/** 待つ条件で果たされる。番が来ていて、確かめ直しても成り立っていれば */
export const finishByCondition = Effect.fn("Plan.finishByCondition")(function* (plan: PlanGroup, id: string, actor: PlanActor, still: "今も成り立つ" | "崩れた") {
  const ensure = guard("action-item", "finishByCondition");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(findItem(plan, id)?.status === "まだ", "まだのときだけ");
  yield* ensure(turnOf(plan, id) === "番が来ている", "番が来ているときだけ");
  yield* ensure(conditionOf(plan, id)?.observed === "成り立った", "待つ条件が成り立ったときだけ");
  yield* ensure(still === "今も成り立つ", "今も成り立っているときだけ（番待ちの間に崩れたら、待ち直す）");
  return setStatus(plan, id, "済んだ");
});

/** 待つ対象がまた現れたので、達成できないを取り消して、また待つ */
export const resetCondition = Effect.fn("Plan.resetCondition")(function* (plan: PlanGroup, id: string, actor: PlanActor) {
  const ensure = guard("action-item", "resetCondition");
  yield* ensure(actor.kind === "sync", "同期だけ");
  yield* ensure(findItem(plan, id)?.status === "まだ", "まだのときだけ");
  yield* ensure(conditionOf(plan, id)?.observed === "達成できない", "達成できないになったときだけ");
  return withObserved(plan, id, "まだ");
});

export const agentRunOf = (plan: PlanGroup, id: string) => findItem(plan, id)?.agentRunId ?? null;
const withRun = (plan: PlanGroup, id: string, runId: string) => mapItems(plan, (item) => (item.id === id ? { ...item, agentRunId: runId } : item));

/** Claude Code に頼む（ボタンで）。番が来る前でも頼める（果たすのは番が来てから） */
export const requestAgent = Effect.fn("Plan.requestAgent")(function* (
  plan: PlanGroup,
  id: string,
  actor: PlanActor,
  given: { running: "終わっていない作業はない" | "終わっていない作業がある"; task: "開いている" | "開いていない" },
  runId: string,
) {
  const ensure = guard("action-item", "request");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(item?.status === "まだ", "まだのときだけ");
  yield* ensure(item?.definition.how.type === "claude", "Claude Code が果たす Action Item だけ");
  yield* ensure(given.running === "終わっていない作業はない", "この Action Item の作業が終わっているときだけ（待ち行列も含む）");
  yield* ensure(given.task === "開いている", "Task がやること のときだけ（完了待ちの Task では頼まない）");
  return withRun(plan, id, runId);
});

/** 番が来たので、自動で Claude Code に頼む（自動でやってよい範囲に入る作業だけ。一度だけ） */
export const autoStartAgent = Effect.fn("Plan.autoStartAgent")(function* (
  plan: PlanGroup,
  id: string,
  actor: PlanActor,
  given: { policy: "範囲に入る" | "範囲に入らない"; task: "やること" | "やることでない" },
  runId: string,
) {
  const ensure = guard("action-item", "autoStart");
  const item = findItem(plan, id);
  const how = item?.definition.how;
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(item?.status === "まだ", "まだのときだけ");
  yield* ensure(turnOf(plan, id) === "番が来ている", "番が来ているときだけ");
  yield* ensure(how?.type === "claude" && how.trigger === "auto", "自動でやる Action Item だけ");
  yield* ensure((item?.agentRunId ?? null) === null, "一度も頼んでいないときだけ");
  yield* ensure(given.policy === "範囲に入る", "自動でやってよい範囲に入る作業だけ（入らなければ、ボタンで頼むまで待つ）");
  yield* ensure(given.task === "やること", "Task がやること のときだけ（完了待ちでは、自動で頼まない）");
  return withRun(plan, id, runId);
});

/** Claude Code がやり遂げた作業で、Action Item を果たす（作業がやり遂げたとき、または番が来たとき） */
export const succeedByAgent = Effect.fn("Plan.succeedByAgent")(function* (
  plan: PlanGroup,
  id: string,
  actor: PlanActor,
  given: { run: "やり遂げた" | "まだやり遂げていない"; subject: "頼んだときのまま" | "変わった" },
) {
  const ensure = guard("action-item", "succeed");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(item?.status === "まだ", "まだのときだけ");
  yield* ensure(turnOf(plan, id) === "番が来ている", "番が来ているときだけ（番が来る前にやり遂げたら、番が来るまで待つ）");
  yield* ensure(item?.definition.how.type === "claude" && (item.agentRunId ?? null) !== null, "Claude Code に頼んだ Action Item だけ");
  yield* ensure(given.run === "やり遂げた", "頼んだ作業がやり遂げたときだけ");
  yield* ensure(given.subject === "頼んだときのまま", "頼んだときから元の項目（PR の commit など）が変わっていないときだけ（変わっていたら果たさず、もう一度頼むよう見せる）");
  return setStatus(plan, id, "済んだ");
});

export const reopenItem = Effect.fn("Plan.reopenItem")(function* (plan: PlanGroup, id: string, actor: PlanActor) {
  const ensure = guard("action-item", "reopen");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(item?.status === "済んだ", "済んだときだけ");
  yield* ensure(item !== undefined && fulfilledByHand(item), "人か Claude Code が果たす Action Item だけ");
  return setStatus(plan, id, "まだ");
});

export const skipItem = Effect.fn("Plan.skipItem")(function* (plan: PlanGroup, id: string, actor: PlanActor) {
  const ensure = guard("action-item", "skip");
  yield* ensure(actor.kind === "user" || actor.kind === "sync" || actor.kind === "agent", "ユーザーか同期か AI だけ");
  yield* ensure(findItem(plan, id)?.status === "まだ", "まだのときだけ");
  return setStatus(plan, id, "やらなくなった");
});

/** まだの Action Item の期日を直す（ユーザーが Task の詳細で）。期日のほかの中身は変えない */
export const setItemDue = Effect.fn("Plan.setItemDue")(function* (plan: PlanGroup, id: string, actor: PlanActor, due: DueDate | null, task: "やること" | "やることでない") {
  const ensure = guard("action-item", "setDue");
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(findItem(plan, id)?.status === "まだ", "まだのときだけ");
  yield* ensure(task === "やること", "Task がやること のときだけ");
  return mapItems(plan, (item) => (item.id === id ? { ...item, definition: { ...item.definition, due } } : item));
});

/** 分かれ道で選ぶ。先の計画が決まっていれば、その中身から Action Item を作って、分かれ道のすぐ後ろに枝として差し込む */
export const chooseOption = Effect.fn("Plan.chooseOption")(function* (plan: PlanGroup, id: string, optionIndex: number, actor: PlanActor, nextId: () => string) {
  const ensure = guard("action-item", "choose");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(item?.status === "まだ", "まだのときだけ");
  yield* ensure(turnOf(plan, id) === "番が来ている", "番が来ているときだけ");
  const how = item?.definition.how;
  if (how?.type !== "decision") return yield* guard("action-item", "choose")(false, "分かれ道だけ").pipe(Effect.as(plan));
  const option = how.options[optionIndex];
  if (option === undefined) return yield* guard("action-item", "choose")(false, "選択肢から選ぶときだけ").pipe(Effect.as(plan));
  const branch: PlanNode = {
    type: "branch",
    decisionId: id,
    option: option.label,
    state: "進めている",
    plan: option.then.type === "planned" ? fromDrafts(option.then.plan, nextId).plan : null,
  };
  const insert = (group: PlanGroup): PlanGroup => ({
    ...group,
    nodes: group.nodes.flatMap((node): PlanNode[] => {
      if (node.type === "item") return node.item.id === id ? [{ ...node, item: { ...node.item, status: "済んだ", chosen: optionIndex } }, branch] : [node];
      if (node.type === "group") return [{ ...node, group: insert(node.group) }];
      if (node.type === "effect") return [node];
      return [node.plan === null ? node : { ...node, plan: insert(node.plan) }];
    }),
  });
  return insert(plan);
});

/** 番が来た、自動でやる書き込みの Action Item に、書き込みを頼めるか（頼むのは WriteService。計画は変えない） */
export const autoRequestWrite = Effect.fn("Plan.autoRequestWrite")(function* (plan: PlanGroup, id: string, actor: PlanActor) {
  const ensure = guard("action-item", "autoRequestWrite");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "app", "アプリだけ");
  yield* ensure(item?.status === "まだ", "まだのときだけ");
  yield* ensure(turnOf(plan, id) === "番が来ている", "番が来ているときだけ");
  const how = item?.definition.how;
  yield* ensure(how?.type === "write" && how.trigger === "auto", "書き込みで果たされる、自動でやる Action Item だけ");
  return plan;
});

/** 分かれ道で選び直す。前に選んだ枝は取りやめ（済んだものは残し、まだのものはやらなくなる）、新しく選んだ選択肢の先を、その後ろに差し込む */
export const rechooseOption = Effect.fn("Plan.rechooseOption")(function* (plan: PlanGroup, id: string, optionIndex: number, actor: PlanActor, nextId: () => string) {
  const ensure = guard("action-item", "rechoose");
  const item = findItem(plan, id);
  yield* ensure(actor.kind === "user", "ユーザーだけ");
  yield* ensure(item !== undefined && item.chosen !== null, "選んだあとだけ");
  const how = item?.definition.how;
  const option = how?.type === "decision" ? how.options[optionIndex] : undefined;
  yield* ensure(option !== undefined, "選択肢から選ぶときだけ");
  const branch: PlanNode = { type: "branch", decisionId: id, option: option!.label, state: "進めている", plan: option!.then.type === "planned" ? fromDrafts(option!.then.plan, nextId).plan : null };
  const retired: PlanGroup[] = [];
  const rewrite = (group: PlanGroup): PlanGroup => {
    const nodes = group.nodes.map((node): PlanNode => {
      if (node.type === "item") return node.item.id === id ? { ...node, item: { ...node.item, chosen: optionIndex } } : node;
      if (node.type === "group") return { ...node, group: rewrite(node.group) };
      if (node.type === "effect") return node;
      if (node.decisionId === id && node.state === "進めている") {
        if (node.plan !== null) retired.push(node.plan);
        return { ...node, state: "取りやめた", plan: node.plan === null ? null : retire(node.plan) };
      }
      return node.plan === null ? node : { ...node, plan: rewrite(node.plan) };
    });
    // 新しい枝は、この分かれ道の枝の並びの最後に置く（取りやめた枝は、やったことの記録として残す）
    const last = nodes.reduce((at, node, index) => ((node.type === "item" && node.item.id === id) || (node.type === "branch" && node.decisionId === id) ? index : at), -1);
    return last === -1 ? { ...group, nodes } : { ...group, nodes: [...nodes.slice(0, last + 1), branch, ...nodes.slice(last + 1)] };
  };
  let next = rewrite(plan);
  // 頼んで結果を待っているものは取りやめられない（書き込みの結果を待つ）ので、取りやめられたものだけを差し替える
  for (const effect of retired.flatMap((group) => effectsOf(group, { activeOnly: false }))) {
    const withdrawn = yield* withdrawEffect(effect, { kind: "app" }).pipe(Effect.option);
    if (Option.isSome(withdrawn)) next = replaceEffect(next, withdrawn.value);
  }
  return next;
});

/** 選んでから考える枝に、Generation が考えた先の計画を入れる */
export const fillBranch = (plan: PlanGroup, decisionId: string, filled: PlanGroup, option?: string): PlanGroup => ({
  ...plan,
  nodes: plan.nodes.map((node) => {
    // option を渡したら、その選択肢の枝にだけ入れる（先の計画を考えている間に別の選択肢へ選び直したら、前の選択肢のための計画を新しい枝に入れないため）
    if (node.type === "branch")
      return node.decisionId === decisionId && node.state === "進めている" && node.plan === null && (option === undefined || node.option === option)
        ? { ...node, plan: filled }
        : node.plan === null
          ? node
          : { ...node, plan: fillBranch(node.plan, decisionId, filled, option) };
    if (node.type === "group") return { ...node, group: fillBranch(node.group, decisionId, filled, option) };
    return node;
  }),
});

/** 事実から計画に Action Item を足す（計画の最後に並べる。どの事実から足したかを持つ） */
export const appendItem = (plan: PlanGroup, item: ActionItem): PlanGroup => ({ ...plan, nodes: [...plan.nodes, { type: "item", item }] });

export const removeItems = (plan: PlanGroup, ids: ReadonlySet<string>): PlanGroup => ({
  ...plan,
  nodes: plan.nodes.flatMap((node): PlanNode[] => {
    if (node.type === "item") return ids.has(node.item.id) ? [] : [node];
    if (node.type === "group") return [{ ...node, group: removeItems(node.group, ids) }];
    if (node.type === "effect") return [node];
    return [node.plan === null ? node : { ...node, plan: removeItems(node.plan, ids) }];
  }),
});

/** 今すぐ番が来るところに Action Item を足す（前から順の並びなら、まだのものの先頭。最後に足すと、前のまだのものが終わるまで番が来ないため） */
export const insertAtTurn = (plan: PlanGroup, item: ActionItem): PlanGroup => {
  const at = plan.arrangement === "serial" ? plan.nodes.findIndex((node) => !finished(node)) : -1;
  if (at === -1) return appendItem(plan, item);
  return { ...plan, nodes: [...plan.nodes.slice(0, at), { type: "item", item }, ...plan.nodes.slice(at)] };
};

/** id の Action Item のすぐ後ろに足す（その Action Item の作業から生まれた続きを、その Action Item の番を奪わずに並べる）。見つからなければ最後に足す */
export const insertAfter = (plan: PlanGroup, id: string, item: ActionItem): PlanGroup => {
  const inserted = insertAfterIn(plan, id, item);
  return inserted ?? appendItem(plan, item);
};

const insertAfterIn = (plan: PlanGroup, id: string, item: ActionItem): PlanGroup | null => {
  for (const [i, node] of plan.nodes.entries()) {
    if (node.type === "item" && node.item.id === id) return { ...plan, nodes: [...plan.nodes.slice(0, i + 1), { type: "item", item }, ...plan.nodes.slice(i + 1)] };
    const inner = node.type === "group" ? node.group : node.type === "branch" ? node.plan : null;
    const replaced = inner === null ? null : insertAfterIn(inner, id, item);
    if (replaced !== null) return { ...plan, nodes: plan.nodes.map((other, j) => (j !== i ? other : other.type === "group" ? { ...other, group: replaced } : { ...(other as Extract<PlanNode, { type: "branch" }>), plan: replaced })) };
  }
  return null;
};

/** 計画を立て直すときに、前の計画のまだの Action Item をやらなくする（済んだものは消さない） */
export const retire = (plan: PlanGroup): PlanGroup => mapItems(plan, (item) => (item.status === "まだ" ? { ...item, status: "やらなくなった" } : item));

/** 完了したときにすること。activeOnly なら、取りやめた枝の下にあるものは除く（置いた枝を選んだときだけ効くため） */
export function effectsOf(plan: PlanGroup, options: { activeOnly: boolean } = { activeOnly: true }): CompletionEffect[] {
  return plan.nodes.flatMap((node) => {
    if (node.type === "effect") return [node.effect];
    if (node.type === "group") return effectsOf(node.group, options);
    if (node.type === "item") return [];
    if (options.activeOnly && node.state === "取りやめた") return [];
    return node.plan === null ? [] : effectsOf(node.plan, options);
  });
}

export const replaceEffect = (plan: PlanGroup, next: CompletionEffect): PlanGroup => ({
  ...plan,
  nodes: plan.nodes.map((node) => {
    if (node.type === "effect") return node.effect.id === next.id ? { ...node, effect: next } : node;
    if (node.type === "group") return { ...node, group: replaceEffect(node.group, next) };
    if (node.type === "item") return node;
    return node.plan === null ? node : { ...node, plan: replaceEffect(node.plan, next) };
  }),
});
