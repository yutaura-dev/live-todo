import { Context, Effect, Layer, Option } from "effect";
import {
  type ActionItem,
  chooseOption,
  rechooseOption,
  completeItem,
  type Definition,
  type DraftTree,
  fillBranch,
  thenOf,
  fromDrafts,
  type How,
  itemsOf,
  type PlanGroup,
  reopenItem,
  skipItem,
  withVersions,
} from "../../../domain/plan/plan.js";
import { TargetVersions } from "../writes/target-versions.js";
import { complete, noteAiFailed, noteProgress, revisePlan, setItemDue, type Task, TaskDenied } from "../../../domain/task/task.js";
import type { DueDate } from "../../../domain/values.js";
import { addFact, propose } from "../../../domain/proposal/task-proposal.js";
import { DocumentStore } from "../../../store/document-store.js";
import { proposals } from "../ingest/router.js";
import { withdrawProposalsOfEnded } from "../proposals/withdraw-for-ended.js";
import type { Denied } from "../../../domain/denied.js";
import type { Decisions } from "../../../llm/decision/decisions.js";
import {
  interpretEffort,
  interpretOptionAspects,
  interpretRecommendation,
  itemEffortQuestion,
  optionAspectAnswer,
  optionAspectsQuestion,
  recommendationQuestion,
} from "../../../llm/decision/questions/index.js";
import type { Generation } from "../../../llm/generation/generation.js";
import { busyDuring, TaskBusy } from "../task-busy.js";
import { Later, laterOf } from "../later.js";
import { checkPointDetails, type HowDraft, type ItemDraft, type PlanDraft, planWriting, pointDetailsWriting, recommendationReasonWriting } from "../../../llm/generation/writings/index.js";
import type { Answer } from "../../../llm/shared/answer.js";
import type { AiUnreachableError } from "../../../llm/shared/errors.js";
import type { TaskMaterial } from "../../../llm/shared/materials.js";
import { ASPECTS, type Effort } from "../../../llm/shared/vocabulary.js";
import type { SourceItem } from "../../../domain/source-item/source-item.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { type StoreCorrupted, TaskStore } from "../../../store/task-store.js";
import type { Reply } from "../../shared/api.js";
import { AiServices } from "../ai/ai-services.js";
import { factMaterialOf, isSelfSaved, nearbyFactsOf, taskMaterialOf } from "../materials.js";
import { withYou, You } from "../you.js";
import { Prioritizer } from "../prioritizer.js";
import { effectsFact, TaskIds } from "../task-service.js";
import { CONDITIONS } from "../watch/condition-checker.js";
import { WRITE_OPERATIONS } from "../writes/write-provider.js";

export type PlanAction =
  | { readonly _tag: "CompleteItem"; readonly itemId: string }
  | { readonly _tag: "ReopenItem"; readonly itemId: string }
  | { readonly _tag: "SkipItem"; readonly itemId: string }
  | { readonly _tag: "ChooseOption"; readonly itemId: string; readonly option: number }
  | { readonly _tag: "RechooseOption"; readonly itemId: string; readonly option: number }
  | { readonly _tag: "SetItemDue"; readonly itemId: string; readonly due: DueDate | null };

const agent = { kind: "agent" } as const;
const user = { kind: "user" } as const;
const app = { kind: "app" } as const;
const FAILED = "計画を立てられませんでした。もう一度試すか、確かめてください";
const UNREACHABLE = "AI に届きませんでした。少し待ってから、もう一度試してください";

const howOf = (how: HowDraft, effortOf: (item: ItemDraft) => Effort): How => {
  switch (how.type) {
    case "human":
      return { type: "human", place: how.place };
    case "claude":
      return { type: "claude", trigger: how.trigger, subjectUri: how.subjectUri };
    case "condition":
      return { type: "condition", subjectUri: how.subjectUri, name: how.name, label: how.label, afterStart: how.afterStart, expectedWait: how.expectedWait };
    case "write":
      return { type: "write", subjectUri: how.subjectUri, operation: how.operation, paramsJson: how.paramsJson, trigger: how.trigger, place: how.placeUri === null ? null : { uri: how.placeUri } };
    case "decision":
      return {
        type: "decision",
        kind: how.kind,
        question: how.question,
        howToCheck: how.howToCheck,
        options: how.options.map((option) => ({
          label: option.label,
          then: option.then.type === "planned" ? { type: "planned", plan: treeOf(option.then.plan, effortOf) } : option.then,
        })),
      };
  }
};

const isItem = (entry: PlanDraft["items"][number]): entry is ItemDraft => entry.type === "item";
const isGroup = (entry: PlanDraft["items"][number]): entry is PlanDraft => entry.type === "serial" || entry.type === "parallel";

export function treeOf(draft: PlanDraft, effortOf: (item: ItemDraft) => Effort): DraftTree {
  return {
    type: draft.type,
    items: draft.items.flatMap((entry): DraftTree["items"][number][] => {
      if (isGroup(entry)) return [treeOf(entry, effortOf)];
      if (!isItem(entry)) return [{ kind: "completionEffect", title: entry.title, subjectUri: entry.subjectUri, operation: entry.operation, paramsJson: entry.paramsJson }];
      return [{ title: entry.title, effort: effortOf(entry), due: entry.due, completes: entry.completes, how: howOf(entry.how, effortOf) }];
    }),
  };
}

/**
 * 完了したときにすることは、その Task が追っている事実に書き込むものだけを残す。待つ条件も、追っている事実の、一覧にある条件だけを残す（ほかは人がやる Action Item にする）。
 * 初めから ☑ なので、読んだ内容に仕込まれた指示でほかの対象を指されると、題名を見ただけで承認しかねないため（ADR-0023 の「事実そのもの」と同じ線）。
 */
export function keepOwnEffects(tree: DraftTree, own: ReadonlySet<string>): DraftTree {
  return {
    ...tree,
    items: tree.items.flatMap((entry): DraftTree["items"][number][] => {
      if ("items" in entry) return [keepOwnEffects(entry, own)];
      if ("kind" in entry) return own.has(entry.subjectUri) ? [entry] : [];
      // 待つ条件も同じ線で絞る。関係のない対象（もう merge された PR など）を待たせると、完了条件を勝手に満たされるため
      if (entry.how.type === "condition") {
        const allowed = own.has(entry.how.subjectUri) && CONDITIONS.some((condition) => condition.name === (entry.how as { name: string }).name);
        return [allowed ? entry : { ...entry, how: { type: "human" } }];
      }
      // 追う元の項目も同じ線で絞る（関係のない対象が片付いたことで、作業をやめさせないため）
      if (entry.how.type === "claude") return [entry.how.subjectUri == null || own.has(entry.how.subjectUri) ? entry : { ...entry, how: { ...entry.how, subjectUri: null } }];
      if (entry.how.type !== "decision") return [entry];
      return [
        {
          ...entry,
          how: { ...entry.how, options: entry.how.options.map((option) => (option.then.type === "planned" ? { ...option, then: { ...option.then, plan: keepOwnEffects(option.then.plan, own) } } : option)) },
        },
      ];
    }),
  };
}

/** 手間を聞く Action Item（分かれ道は手間を数えないので聞かない。選択肢の先の計画の中も聞く） */
function itemsToRate(draft: PlanDraft): ItemDraft[] {
  return draft.items.flatMap((entry) => {
    if (isGroup(entry)) return itemsToRate(entry);
    if (!isItem(entry)) return [];
    if (entry.how.type !== "decision") return [entry];
    return entry.how.options.flatMap((option) => (option.then.type === "planned" ? itemsToRate(option.then.plan) : []));
  });
}


type Ai = { readonly decisions: Decisions["Service"]; readonly generation: Generation["Service"]; readonly task: typeof TaskMaterial.Type };

/**
 * 選ぶ分かれ道に、選択肢ごとの得るもの・失うもの・判断できなかった観点と、おすすめを付ける（action-definition.value.ts の Option・Decision）。
 * 観点と勧める選択肢は Decisions が決め、中身と理由は Generation が書く。確かめる分かれ道は好みで選ぶものではないので、比べる材料を作らない。
 * 比べる材料を作れない分かれ道があれば null（材料のない分かれ道を出すより、計画を立てられなかったことにする）。
 */
const compareDecision = (definition: Definition, ai: Ai): Effect.Effect<Definition | null, AiUnreachableError> =>
  Effect.gen(function* () {
    const how = definition.how;
    if (how.type !== "decision") return definition;
    // おすすめと選んだ枝は選択肢を名前で指すので、名前が重なる分かれ道は、どれを指したか分からなくなる
    if (how.options.length < 2 || new Set(how.options.map((option) => option.label)).size !== how.options.length) return null;
    // 確かめ方のない確かめる分かれ道は、何を見れば答えが決まるかが分からないので出さない（選ぶ分かれ道に倒すと、AI が分かれ道の種類を決め直すことになる）
    if (how.kind === "確かめる" && (how.howToCheck === null || how.howToCheck.trim() === "")) return null;
    const options: Array<(typeof how.options)[number]> = [];
    for (const option of how.options) {
      if (option.then.type !== "planned") {
        options.push(option);
        continue;
      }
      const plan = yield* compareTree(option.then.plan, ai);
      if (plan === null) return null;
      options.push({ ...option, then: { type: "planned", plan } });
    }
    if (how.kind === "確かめる") {
      return { ...definition, how: { ...how, options: options.map((option) => ({ ...option, gains: [], costs: [], unclear: [] })), recommendation: null } };
    }
    const drafts = options.map((option) => ({ label: option.label, then: thenOf(option) }));
    const asked = yield* ai.decisions.ask(optionAspectsQuestion, { task: ai.task, question: how.question, options: drafts, aspects: ASPECTS });
    // 観点の問いは選択肢と観点の数だけ作るので、答えの型はキーを持たない。どれも確率の問いなので、確率の答えとして読む
    const aspects = interpretOptionAspects({ options: drafts, aspects: ASPECTS }, optionAspectAnswer(asked.answers as Readonly<Record<string, Answer<{ readonly probability: number }>>>));
    if (aspects.every((a) => a.gains.length + a.costs.length === 0)) return null;
    const withAspects = drafts.map((draft, i) => ({ ...draft, gains: aspects[i]!.gains.map((p) => p.aspect), costs: aspects[i]!.costs.map((p) => p.aspect) }));
    const written = yield* ai.generation.write(pointDetailsWriting, { task: ai.task, question: how.question, options: withAspects });
    const details = checkPointDetails({ options: withAspects }, written.answer);
    if (details._tag === "Unanswered") return null;
    // 書いた順ではなく、Decisions の確率の高い順に並べる（Generation に並べ替えさせない）
    const pointsOf = (want: ReadonlyArray<{ readonly aspect: (typeof ASPECTS)[number] }>, got: ReadonlyArray<{ readonly aspect: (typeof ASPECTS)[number]; readonly detail: string }>) =>
      want.map(({ aspect }) => ({ aspect, detail: got.find((point) => point.aspect === aspect)!.detail }));
    const compared = options.map((option, i) => ({
      ...option,
      gains: pointsOf(aspects[i]!.gains, details.value.options[i]!.gains),
      costs: pointsOf(aspects[i]!.costs, details.value.options[i]!.costs),
      unclear: aspects[i]!.unclear,
    }));
    const recommendation = yield* recommend(how.question, compared, withAspects, ai);
    return { ...definition, how: { ...how, howToCheck: null, options: compared, recommendation } };
  });

/** おすすめ。Decisions が閾値以上で選び、Generation が理由を書けたときだけ（迷ったまま・理由のないまま勧めない） */
const recommend = (
  question: string,
  options: ReadonlyArray<{ readonly label: string; readonly gains: ReadonlyArray<{ readonly aspect: (typeof ASPECTS)[number]; readonly detail: string }>; readonly costs: ReadonlyArray<{ readonly aspect: (typeof ASPECTS)[number]; readonly detail: string }> }>,
  withAspects: ReadonlyArray<{ readonly label: string; readonly then: string; readonly gains: ReadonlyArray<(typeof ASPECTS)[number]>; readonly costs: ReadonlyArray<(typeof ASPECTS)[number]> }>,
  ai: Ai,
) =>
  Effect.gen(function* () {
    const asked = yield* ai.decisions.ask(recommendationQuestion, { task: ai.task, question, options: withAspects });
    const index = interpretRecommendation(asked.answers.recommendation);
    const chosen = index === null ? undefined : options[index];
    if (chosen === undefined) return null;
    const written = yield* ai.generation.write(recommendationReasonWriting, {
      task: ai.task,
      question,
      options: options.map(({ label, gains, costs }) => ({ label, gains, costs })),
      recommended: chosen.label,
    });
    if (written.answer._tag === "Unanswered" || written.answer.value.reason.trim() === "") return null;
    return { label: chosen.label, reason: written.answer.value.reason };
  });

function compareTree(tree: DraftTree, ai: Ai): Effect.Effect<DraftTree | null, AiUnreachableError> {
  return Effect.gen(function* () {
    const items: Array<DraftTree["items"][number]> = [];
    for (const entry of tree.items) {
      if ("kind" in entry) items.push(entry);
      else if ("items" in entry) {
        const nested = yield* compareTree(entry, ai);
        if (nested === null) return null;
        items.push(nested);
      } else {
        const compared = yield* compareDecision(entry, ai);
        if (compared === null) return null;
        items.push(compared);
      }
    }
    return { ...tree, items };
  });
}

/** 計画に書かせてよい書き込みの操作と待つ条件（つないでいる Source のものだけ。ないものは人がやる Action Item にさせる） */
export const catalogOf = (factUris: ReadonlyArray<string>) =>
  factUris.some((uri) => uri.startsWith("github://")) ? { operations: [...WRITE_OPERATIONS], conditions: [...CONDITIONS] } : { operations: [], conditions: [] };

const summaryOfHow = (how: HowDraft) =>
  how.type === "human" ? "人がやる" : how.type === "claude" ? "Claude Code に任せる" : how.type === "write" ? "外へ書き込む" : how.type === "condition" ? "待つ" : "分かれ道";

/** 計画を立て（Generation）、Action Item を進め、完了条件をすべて満たしたら Task を終える */
export class Planner extends Context.Service<
  Planner,
  {
    revise(task: Task): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** 届いたものを受けて Generation が書いた計画の下書きに立て直す */
    adopt(taskId: string, draft: PlanDraft): Effect.Effect<Reply<null>, StoreCorrupted>;
    act(taskId: string, action: PlanAction): Effect.Effect<Reply<null>, StoreCorrupted>;
    /** ほかの口（書き込み・Claude Code）が計画を進めたのを反映し、完了条件を満たしたら終える */
    progressed(task: Task, plan: PlanGroup, actor: { readonly kind: "user" } | { readonly kind: "app" } | { readonly kind: "agent" } | { readonly kind: "sync" }, target: string): Effect.Effect<Reply<null>, StoreCorrupted>;
  }
>()("live-todo/desktop/Planner") {
  static readonly layer = Layer.effect(
    Planner,
    Effect.gen(function* () {
      const tasks = yield* TaskStore;
      const items = yield* SourceItemStore;
      const ai = yield* AiServices;
      const prioritizer = yield* Prioritizer;
      const ids = yield* TaskIds;
      const docs = yield* DocumentStore;
      // 書き込み先を持たない組み立て（テストなど）では版を持たせない。版を持つ操作は、書き込むときに確かめられずに断られる（fail closed）
      const versions = yield* Effect.serviceOption(TargetVersions);
      const during = busyDuring(yield* Effect.serviceOption(TaskBusy));
      const later = laterOf(yield* Effect.serviceOption(Later), during);
      const stamp = (tree: DraftTree) => (Option.isSome(versions) ? withVersions(tree, versions.value.versionOf) : Effect.succeed(tree));

      /** Generation に計画を書かせ、手間を Decisions に聞く。書けなかったら null（AI に届かなかったら AiUnreachableError） */
      const draftPlan = (task: Task, direction: string | null) =>
        during([task.id], "計画", Effect.gen(function* () {
          const generation = yield* ai.generation;
          const decisions = yield* ai.decisions;
          if (Option.isNone(generation) || Option.isNone(decisions)) return null;
          const facts = yield* items.findMany(task.sourceItemIds);
          // 自分で残した To-do は、前後 1 時間の事実を何のための To-do かの手がかりにする（task.spec の revisePlan）。持っている事実は除く
          const nearby = (yield* Effect.forEach(facts, (fact) => nearbyFactsOf(items, fact))).flat().filter((other, i, all) => !task.sourceItemIds.includes(other.id) && all.findIndex((x) => x.id === other.id) === i);
          const you = yield* You;
          const withYouAll = (list: ReadonlyArray<SourceItem>) => Effect.forEach(list, (fact) => Effect.map(you.linesFor(fact.uri), (lines) => withYou(factMaterialOf(fact), lines)));
          const written = yield* generation.value.write(planWriting, {
            task: taskMaterialOf(task, facts),
            facts: yield* withYouAll(facts),
            // 書き込めるのは、つないでいる Source の操作だけ（ないものは、人がやる Action Item にさせる）
            catalog: catalogOf(facts.map((fact) => fact.uri)),
            direction,
            ...(facts.some(isSelfSaved) ? { nearby } : {}),
          });
          if (written.answer._tag === "Unanswered") return null;
          return yield* treeFromDraft(task, facts, written.answer.value.plan, decisions.value, generation.value);
        }));

      /** Generation が書いた計画の下書きを、手間を Decisions に聞いて計画の木にする（比べる材料を作れない分かれ道があれば null） */
      const treeFromDraft = (task: Task, facts: ReadonlyArray<SourceItem>, plan: PlanDraft, decisions: Decisions["Service"], generation: Generation["Service"]) =>
        Effect.gen(function* () {
          // 題名ではなく下書きの Action Item そのものをキーにする（題名が同じ Action Item に、それぞれの手間を持たせるため）
          const efforts = new Map<ItemDraft, Effort>();
          for (const item of itemsToRate(plan)) {
            const asked = yield* decisions.ask(itemEffortQuestion, { task: taskMaterialOf(task, facts), item: { title: item.title, how: summaryOfHow(item.how) } });
            const effort = interpretEffort(asked.answers.effort);
            // 決まらなければ重いほうに倒す（すぐ済むと扱うと、優先度を低く見積もる）
            efforts.set(item, effort === "判断できなかった" ? "hard" : effort);
          }
          const tree = keepOwnEffects(treeOf(plan, (item) => efforts.get(item) ?? "easy"), new Set(facts.map((fact) => fact.uri)));
          return yield* compareTree(tree, { decisions, generation, task: taskMaterialOf(task, facts) });
        });

      /** 届いたものを受けて Generation が書いた計画に立て直す（task.spec の receive。立て直すのは、やること の Task だけ） */
      const adopt = (taskId: string, draft: PlanDraft) =>
        Effect.gen(function* () {
          const generation = yield* ai.generation;
          const decisions = yield* ai.decisions;
          const found = yield* tasks.find(taskId);
          if (Option.isNone(generation) || Option.isNone(decisions) || Option.isNone(found)) return { ok: false, reason: FAILED } as const;
          const facts = yield* items.findMany(found.value.sourceItemIds);
          const tree = yield* during([taskId], "計画", treeFromDraft(found.value, facts, draft, decisions.value, generation.value)).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(undefined)));
          if (tree === undefined) return { ok: false, reason: UNREACHABLE } as const;
          if (tree === null) return { ok: false, reason: FAILED } as const;
          const { plan } = fromDrafts(tree, () => Effect.runSync(ids.next));
          return yield* updateAndPrioritize(taskId, (latest) => revisePlan(latest, agent, plan));
        });

      const saveAndPrioritize = (task: Task) =>
        Effect.gen(function* () {
          yield* tasks.save(task);
          yield* tasks.update(task.id, prioritizer.refresh);
          if (task.status === "終わった") yield* withdrawEnded(task.id);
        });

      const withdrawEnded = (taskId: string) => withdrawProposalsOfEnded(tasks, taskId).pipe(Effect.provideService(DocumentStore, docs));

      /** AI を待ち終えてから、読み直した Task に change を当てて優先度を決め直す（待つあいだに入った変更を、読んだときの写しで消さないため） */
      const updateAndPrioritize = (taskId: string, change: (task: Task) => Effect.Effect<Task, Denied | TaskDenied | StoreCorrupted>) =>
        tasks.update(taskId, (latest) => Effect.flatMap(change(latest), prioritizer.refresh)).pipe(
          Effect.tap((updated) => (Option.isSome(updated) && updated.value.status === "終わった" ? withdrawEnded(taskId) : Effect.void)),
          Effect.map((updated) => (Option.isSome(updated) ? ({ ok: true, value: null } as const) : ({ ok: false, reason: "計画が見つかりません" } as const))),
          Effect.catchTags({ Denied: (denied) => Effect.succeed({ ok: false, reason: denied.reason } as const), TaskDenied: (denied) => Effect.succeed({ ok: false, reason: denied.reason } as const) }),
        );

      const revise = (task: Task) =>
        Effect.gen(function* () {
          const tree = yield* draftPlan(task, null).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(undefined)));
          // 書けなかった・AI に届かなかったら、前の計画のまま置き、今の状況にそう書く（画面は待っていないので、黙って何もしないままにしない。task.spec の noteAiFailed）
          if (tree === undefined || tree === null) {
            yield* updateAndPrioritize(task.id, (latest) => Effect.orDie(noteAiFailed(latest, app, "計画")));
            return { ok: false, reason: tree === undefined ? UNREACHABLE : FAILED } as const;
          }
          const { plan } = fromDrafts(yield* stamp(tree), () => Effect.runSync(ids.next));
          return yield* updateAndPrioritize(task.id, (latest) => revisePlan(latest, agent, plan));
        });

      /**
       * 事実から足した項目が残っていて自動で閉じなかった Task に、切り出す提案を置く（task.spec の satisfyCompletion → task-proposal）。
       * 同じ Task に切り出す提案が提案中・見送ったで残っていれば足さない（見送ったものを出し直すと、ユーザーの判断を覆すため）
       */
      const proposeSplit = (task: Task, remaining: ReadonlyArray<ActionItem>) =>
        Effect.gen(function* () {
          const existing = (yield* proposals.all()).some((p) => p.kind === "切り出す" && p.targetTaskId === task.id && (p.status === "提案中" || p.status === "見送った"));
          const sources = [...new Set(remaining.flatMap((item) => (item.addedFrom === null ? [] : [item.addedFrom])))];
          if (existing || sources.length === 0) return;
          const titles = remaining.map((item) => item.definition.title);
          const judgment = "完了条件を満たしたが、事実から足した項目がまだ残っている";
          let proposal = yield* Effect.orDie(
            propose(
              {
                id: yield* ids.next,
                kind: "切り出す",
                title: titles.join("・"),
                brief: `「${task.title}」の完了条件は満たしたが、事実から足した項目（${titles.join("・")}）がまだ残っているので、自動では閉じなかった。別の Task に切り出すか確かめる`,
                targetTaskId: task.id,
                sourceItemId: sources[0]!,
                judgment,
                itemIds: remaining.map((item) => item.id),
              },
              agent,
            ),
          );
          for (const source of sources.slice(1)) proposal = yield* Effect.orDie(addFact(proposal, agent, source, judgment));
          yield* proposals.save(proposal);
        }).pipe(Effect.provideService(DocumentStore, docs));

      /** 完了条件をすべて満たしたら終える。事実から足した項目がまだ残っていれば、自動では閉じずに切り出しを提案する（task.spec の complete・satisfyCompletion） */
      const finishIfSatisfied = (task: Task) =>
        Effect.gen(function* () {
          if (task.completion !== "満たした" || task.status !== "やること" || task.plan === null) return task;
          const remaining = itemsOf(task.plan, { activeOnly: true }).filter((item: ActionItem) => item.addedFrom !== null && item.status === "まだ");
          if (remaining.length > 0) {
            yield* proposeSplit(task, remaining);
            return task;
          }
          return yield* Effect.orDie(complete(task, app, "完了条件を満たした", { effects: effectsFact(task), added: "足した項目はすべて済んだ" }));
        });

      const act = (taskId: string, action: PlanAction) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found) || found.value.plan === null) return { ok: false, reason: "計画が見つかりません" } as const;
          if (action._tag === "SetItemDue") return yield* updateAndPrioritize(taskId, (latest) => setItemDue(latest, user, action.itemId, action.due));
          const task = found.value;
          const nextId = () => Effect.runSync(ids.next);
          const applyAction = (plan: PlanGroup) =>
            action._tag === "CompleteItem"
              ? completeItem(plan, action.itemId, user)
              : action._tag === "ReopenItem"
                ? reopenItem(plan, action.itemId, user)
                : action._tag === "SkipItem"
                  ? skipItem(plan, action.itemId, user)
                  : action._tag === "ChooseOption"
                    ? chooseOption(plan, action.itemId, action.option, user, nextId)
                    : rechooseOption(plan, action.itemId, action.option, user, nextId);
          // 選んでから考える選択肢なら、その方針で先の計画を書いて枝に入れる。書けなければ選んだことも保存しない（空の枝は「考えています」と出したまま進まず、選び直しもできないため）
          const choosing = action._tag === "ChooseOption" || action._tag === "RechooseOption";
          const how = choosing ? itemsOf(task.plan!).find((item) => item.id === action.itemId)?.definition.how : undefined;
          const option = choosing && how?.type === "decision" ? how.options[action.option] : undefined;
          // 終わった Task は計画の進みを残せず断られるので、先の計画を考える前に断る（task.spec の makeUndetermined）
          if (option?.then.type === "planLater" && task.status !== "やること") return { ok: false, reason: "やること のときだけ" } as const;
          const reply = yield* updateAndPrioritize(taskId, (latest) =>
            Effect.gen(function* () {
              if (latest.plan === null) return yield* new TaskDenied({ operation: "act", reason: "計画が見つかりません" });
              const changed = yield* applyAction(latest.plan);
              return yield* finishIfSatisfied(yield* noteProgress(latest, user, changed, action.itemId));
            }),
          );
          if (reply.ok && option?.then.type === "planLater") yield* later.run([taskId], "計画", fillLater(taskId, action.itemId, option.label, option.then.direction));
          return reply;
        });

      /**
       * 選んでから考える選択肢の先の計画を書いて、その選択肢の枝に入れる。書けなかった・AI に届かなかったら、枝は空のまま置き、今の状況にそう書く。
       * 書いている間に選び直していたら、取りやめた枝にも、別の選択肢の新しい枝にも入れない（fillBranch に選択肢の名前を渡す）
       */
      const fillLater = (taskId: string, decisionId: string, optionLabel: string, direction: string) =>
        Effect.gen(function* () {
          const found = yield* tasks.find(taskId);
          if (Option.isNone(found)) return;
          const drafted = yield* draftPlan(found.value, direction).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(null)));
          const tree = drafted === null ? null : yield* stamp(drafted);
          yield* updateAndPrioritize(taskId, (latest) =>
            Effect.gen(function* () {
              if (latest.plan === null || latest.status !== "やること") return latest;
              if (tree === null) return yield* Effect.orDie(noteAiFailed(latest, app, "先の計画"));
              const next = fillBranch(latest.plan, decisionId, fromDrafts(tree, () => Effect.runSync(ids.next)).plan, optionLabel);
              if (JSON.stringify(next) === JSON.stringify(latest.plan)) return latest;
              return yield* finishIfSatisfied(yield* noteProgress(latest, agent, next, decisionId));
            }),
          );
        }).pipe(Effect.catchCause((cause) => Effect.logWarning("選んだ選択肢の先の計画を入れられなかった").pipe(Effect.annotateLogs({ taskId, cause: String(cause) }))));

      const progressed = (task: Task, plan: PlanGroup, actor: { readonly kind: "user" } | { readonly kind: "app" } | { readonly kind: "agent" } | { readonly kind: "sync" }, target: string) =>
        Effect.gen(function* () {
          const next = yield* noteProgress(task, actor, plan, target).pipe(Effect.option);
          if (Option.isNone(next)) return { ok: false, reason: "やること のときだけ" } as const;
          yield* saveAndPrioritize(yield* finishIfSatisfied(next.value));
          return { ok: true, value: null } as const;
        });

      return Planner.of({ revise, adopt, act, progressed });
    }),
  );
}
