import { Context, Effect, Layer, Option, Schema } from "effect";
import { busyTrack, TaskBusy } from "../task-busy.js";
import { addFact, addItem, itemsOf, supportItem, TaskProposal, propose } from "../../../domain/proposal/task-proposal.js";
import { createTask, linkTo, placeWork, Routing, route, startRouting } from "../../../domain/routing/routing.js";
import type { SourceItem } from "../../../domain/source-item/source-item.js";
import { attachFact, create, isDeclinedByUser, keepDeclinedFact, noteProgress, type Task } from "../../../domain/task/task.js";
import { pullRequestNumbersIn, pullRequestRefsOf, taskPullRequestsOf } from "../../../domain/source-item/pull-request-refs.js";
import { appendItem, hasCompletionCriteria } from "../../../domain/plan/plan.js";
import type { DecisionResult } from "../../../llm/decision/decisions.js";
import {
  factBelongsToTaskQuestion,
  factRequestsWorkQuestion,
  factSameAsProposalQuestion,
  interpretEffort,
  interpretSameCase,
  itemEffortQuestion,
  routingBand,
  workAlreadyPlannedQuestion,
  workNeedsNewActionQuestion,
  workOutlivesTaskQuestion,
} from "../../../llm/decision/questions/index.js";
import { extractWorkWriting, proposalReasonWriting, taskDraftWriting } from "../../../llm/generation/writings/index.js";
import type { Work } from "../../../llm/shared/materials.js";
import type { Effort } from "../../../llm/shared/vocabulary.js";
import type { CallRecord } from "../../../llm/shared/record.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import type { StoreCorrupted } from "../../../store/task-store.js";
import { AiUnreachableError } from "../../../llm/shared/errors.js";
import { TaskStore } from "../../../store/task-store.js";
import { ImprovementLog } from "../improvement/improvement-log.js";
import { clearKeptInputsInStore, type Noted, packDecisionInput } from "./decision-inputs.js";
import { AiServices } from "../ai/ai-services.js";
import { factContentOf, factMaterialOf, isAddressedToYou, isCompletedSaved, isSelfSaved, nearbyFactsOf, savedContextMarkOf, sourceOf, taskMaterialOf } from "../materials.js";
import { withYou, You } from "../you.js";
import { Calendar, Prioritizer } from "../prioritizer.js";
import { TaskIds } from "../task-service.js";
import { proposalWritesOrOwn } from "../proposals/proposal-writes.js";

export const routings = documentsOf("routing", Schema.Struct({ ...Routing.fields, id: Schema.String }));
export const proposals = documentsOf("proposal", TaskProposal);

/** 事実ごとに、AI の応答が続けて読めない形で返った・入力を受け付けなかった回数（routing.spec: 3 回続いたらユーザー待ち） */
const brokenResponses = documentsOf("broken-response", Schema.Struct({ id: Schema.String, count: Schema.Number }));
const BROKEN_RESPONSE_LIMIT = 3;
// 届かなかった（AiUnreachableError）のうち、やり直しても同じ入力なら同じに失敗しうるもの。流量の制限・通信・provider の不調は時間がたてば通るので数えない
const REPEATING_FAILURES: Record<string, string> = {
  InvalidResponse: "AI の応答が読めない形だった",
  Request: "AI が入力を受け付けなかった",
  Unknown: "AI が理由の分からない形で断った",
};

const agent = { kind: "agent" } as const;
const sync = { kind: "sync" } as const;
/** 1 つの事実について、判定 1 を同時に聞く Task の数（事実も並べて振り分けるので、掛け合わせて AI の流量制限に当たらない程度にする） */
const BELONGS_CONCURRENCY = 4;

/** 振り分けで決めたこと（AI を呼び終えてから、まとめて書く） */
type Plan = {
  links: Task[];
  /** 識別子が一致した、やらないことにした Task。refs は一致した PR（PR を指さない同じ事実で一致したなら空） */
  declined: Array<{ task: Task; refs: ReadonlyArray<string> }>;
  /** 紐づけた Task の計画で受ける作業（判定 2 で「計画に足す」） */
  add: Array<{ taskId: string; work: Work; effort: Effort }>;
  create: Array<{ title: string; brief: string; due: Work["due"] }>;
  propose: Array<{
    kind: "新しい Task" | "既存の Task に足す";
    title: string;
    brief: string;
    targetTaskId: string | null;
    work: { title: string; detail: string };
    /** Decisions が同じ件と確信した、別の事実から出た提案中の提案 */
    sameAs: string | null;
  }>;
  /** 見直し案の項目と同じ作業を求めていた（その項目の事実として足す。ADR-0028） */
  support: Array<{ proposalId: string; itemId: string }>;
  undecided: boolean;
  records: CallRecord[];
  /** AI に渡した材料と答えの写し（decision-inputs） */
  inputs: Noted[];
};

const summaryOf = (records: ReadonlyArray<CallRecord>) =>
  records
    .map((record) => {
      const probabilities = Object.values(record.answers).map((answer) => (answer._tag === "Answered" ? Object.values(answer.probabilities).map((p) => p.toFixed(2)).join("/") : answer.reason));
      return `${record.purpose} v${record.version} ${probabilities.join(",")}`.trim();
    })
    .join("・");

type Proposed = Plan["propose"][number];

/** 同じ事実から出た同じ種類・寄せ先・題の提案は、聞かずに同じ件とみなす（task-proposal.spec の addFact） */
const fromSameFact = (existing: TaskProposal, itemId: string, proposal: Proposed) =>
  existing.sourceItemIds.includes(itemId) &&
  existing.kind === proposal.kind &&
  existing.targetTaskId === proposal.targetTaskId &&
  existing.title === proposal.title &&
  (existing.status === "提案中" || existing.status === "見送った");

export type RouteResult = { status: Routing["status"]; changedTaskIds: ReadonlyArray<string>; createdTaskIds: ReadonlyArray<string> };

/**
 * 届いた事実を振り分ける（routing.spec の判断表 1〜3）。開いている Task には緩めに紐づけ、作業は既存の Task で受ける方に倒し、迷ったら提案にする（ADR-0025）。
 * AI に届かなかったら何も書かずに未振り分けのまま返す（次の同期でやり直す）。答えなかったら、ユーザー待ちにする（fail closed）。
 */
export class Router extends Context.Service<Router, { route(item: SourceItem): Effect.Effect<RouteResult, StoreCorrupted> }>()("live-todo/desktop/Router") {
  static readonly layer = Layer.effect(
    Router,
    Effect.gen(function* () {
      const tasks = yield* TaskStore;
      const ai = yield* AiServices;
      const prioritizer = yield* Prioritizer;
      const calendar = yield* Calendar;
      const ids = yield* TaskIds;
      const docs = yield* DocumentStore;
      const items = yield* SourceItemStore;
      const improvement = yield* ImprovementLog;
      const track = busyTrack(yield* Effect.serviceOption(TaskBusy));
      yield* clearKeptInputsInStore.pipe(Effect.provideService(DocumentStore, docs));
      const writes = yield* proposalWritesOrOwn;

      const materialOf = (task: Task) => Effect.map(items.findMany(task.sourceItemIds), (facts) => taskMaterialOf(task, facts));
      // 判定 1 だけには、Task が持つ事実の開く先も渡す（別の PR・別のスレッドを、同じ件と取り違えないため。routing.spec: 識別子は判定 1 の材料）
      // 計画の材料に足す行を「まだ」にするのは、問いが「済んだ・やらなくなった項目への改めての依頼は計画にない」と読むため（外した作業を、改めての依頼と取り違えさせない）
      const linesOf = (works: ReadonlyArray<{ title: string }>) => works.map((work) => ({ title: work.title, status: "まだ" as const, completes: false, effort: null, due: null, depth: 0 }));
      /**
       * 寄せ先の足す提案の様子（ADR-0028）。settled は、事実を足さなくてよい作業（ユーザーが外した作業と、見送った見直し案の項目）。
       * open は、提案中の見直し案の項目（同じ作業なら、その項目の事実として足す。足さないと、もとの事実が片付いたときに、まだ求めている作業ごと消える）
       */
      const addProposalsOf = (task: Task) =>
        Effect.gen(function* () {
          const held = (yield* proposals.all()).filter((p) => p.kind === "既存の Task に足す" && p.targetTaskId === task.id && (p.status === "提案中" || p.status === "見送った"));
          const open = held.find((p) => p.status === "提案中") ?? null;
          const settled = held.flatMap((p) => [...(p.status === "見送った" ? itemsOf(p) : []), ...(p.removedWorks ?? [])]);
          return { open, settled };
        });
      const linkMaterialOf = (task: Task) => Effect.map(items.findMany(task.sourceItemIds), (facts) => taskMaterialOf(task, facts, { withUrls: true }));

      // AI に聞かず識別子だけで決める（閉じた Task は増え続け、聞くと費用がその数だけ増えるため）
      const declinedSameCaseOf = (item: SourceItem) =>
        Effect.gen(function* () {
          const refs = pullRequestRefsOf(item);
          const candidates = refs.length === 0 ? (yield* tasks.listHolding(item.id)).filter(isDeclinedByUser) : yield* tasks.listDeclined();
          const matched: Plan["declined"] = [];
          for (const task of candidates) {
            const taskPullRequests = refs.length === 0 ? [] : taskPullRequestsOf(task, yield* items.findMany(task.sourceItemIds));
            const shared = refs.filter((ref) => taskPullRequests.includes(ref));
            // やり直しで同じ事実として一致したときも refs を持たせる（空だと、並んだ別の PR の作業まで聞いてしまう）
            const same = task.sourceItemIds.includes(item.id) || shared.length > 0;
            if (linkTo({ 候補: "やらないことにした Task", 識別子: same ? "一致する" : "一致しない", 関係するかの確率: "聞かない" }) === "紐づける") matched.push({ task, refs: shared });
          }
          return matched;
        });

      // 並んだ別の PR の作業まで聞くと呼び出しが増えるので、一致した PR の番号が作業の文になければ聞かない（PR の番号がない作業は聞く）
      const mayBeDeclinedWork = (work: Work, refs: ReadonlyArray<string>) => {
        if (refs.length === 0) return true;
        const numbers = pullRequestNumbersIn(`${work.title} ${work.detail}`);
        if (numbers.length === 0) return true;
        return refs.some((ref) => numbers.includes(ref.slice(ref.lastIndexOf("#") + 1)));
      };

      const decide = (item: SourceItem, open: ReadonlyArray<Task>, declined: Plan["declined"], mark: (taskIds: ReadonlyArray<string>) => Effect.Effect<void>) =>
        Effect.gen(function* () {
          const decisionsOption = yield* ai.decisions;
          const generationOption = yield* ai.generation;
          if (Option.isNone(decisionsOption) || Option.isNone(generationOption)) return null;
          const plan: Plan = { links: [], declined: [...declined], add: [], create: [], propose: [], support: [], undecided: false, records: [], inputs: [] };
          // 前後の会話を取れていない To-do から、中身のない Task を作らない（どんな話でも同じ件に見え、関係のない事実を吸い寄せたため。routing.spec）
          const contextMark = savedContextMarkOf(item);
          if (contextMark === "取り直す") return null;
          if (contextMark === "取れなかった") return { ...plan, undecided: true };
          // 渡した材料と答えの写しを取る（判定をあとからやり直せるように。ADR-0026）
          const decisions: typeof decisionsOption.value = {
            ...decisionsOption.value,
            ask: ((question: { purpose: string; version: number }, input: Record<string, unknown>) =>
              (decisionsOption.value.ask as (q: unknown, i: unknown) => Effect.Effect<{ record: CallRecord }, AiUnreachableError>)(question, input).pipe(
                Effect.tap((result) => Effect.sync(() => plan.inputs.push({ role: "Decisions", purpose: question.purpose, version: question.version, input, answers: result.record.answers }))),
              )) as unknown as typeof decisionsOption.value.ask,
          };
          const generation: typeof generationOption.value = {
            ...generationOption.value,
            write: ((writing: { purpose: string; version: number }, input: Record<string, unknown>) =>
              (generationOption.value.write as (w: unknown, i: unknown) => Effect.Effect<{ record: CallRecord; answer: { _tag: string; value?: unknown } }, AiUnreachableError>)(writing, input).pipe(
                Effect.tap((result) =>
                  Effect.sync(() =>
                    plan.inputs.push({ role: "Generation", purpose: writing.purpose, version: writing.version, input, answers: result.record.answers, output: result.answer._tag === "Answered" ? result.answer.value : null }),
                  ),
                ),
              )) as unknown as typeof generationOption.value.write,
          };
          const noted = <D extends Record<string, never>>(result: DecisionResult<D> | { record: CallRecord }) => {
            plan.records.push(result.record);
            return result;
          };
          // 事実の中の誰が自分かを添える（cc で名前が挙がっただけの人を、担当と読み違えないため）
          const youLines = yield* (yield* You).linesFor(item.uri);
          const fact = withYou(factMaterialOf(item), youLines);
          const content = withYou(factContentOf(item), youLines);
          // 自分で残した To-do・Saved は、それ自体が自分の todo（routing.spec）。何のための To-do かは、前後 1 時間の事実を手がかりにする
          const selfSaved = isSelfSaved(item);
          const nearby = selfSaved ? { nearby: yield* nearbyFactsOf(items, item) } : {};

          // 判定 1: 開いている Task ごとに、緩めに紐づける（識別子が一致するものは、もう持っている）
          // Task ごとに並べて聞く（開いている Task の数だけ待ち時間が延びるため）。
          // 1 回でまとめて聞かないのは、並んだ中で一番近い Task に紐づけてしまい、精度が落ちたため（src/bench/README.md の記録）
          const belongs = yield* Effect.forEach(
            open,
            (task) =>
              task.sourceItemIds.includes(item.id)
                ? Effect.succeed("紐づける" as const)
                : Effect.gen(function* () {
                    const result = yield* decisions.ask(factBelongsToTaskQuestion, { fact, task: yield* linkMaterialOf(task) });
                    noted(result as never);
                    const band = routingBand(factBelongsToTaskQuestion, result.answers.belongs);
                    return linkTo({ 識別子: "一致しない", 関係するかの確率: band === "中間" ? "中くらい" : band });
                  }),
            { concurrency: BELONGS_CONCURRENCY },
          );
          if (belongs.includes("判断できなかった")) return { ...plan, undecided: true };
          plan.links.push(...open.filter((_, index) => belongs[index] === "紐づける"));
          // 紐づけ先が決まってから処理中にする（紐づけ先を聞くのは開いている Task すべてなので、その間から見せると全部のカードが処理中になる）
          yield* mark(plan.links.map((task) => task.id));

          // もう完了にした To-do・Saved は、既存の Task の事実にするだけで、作業を切り出さず新しい Task も作らない（routing.spec の判定 3）
          if (isCompletedSaved(item)) return plan;

          // 自分宛てでない事実からは新しい Task も提案も作らない（routing.spec の判定 3）。紐づく Task がなければ、作業を聞いても行き先がないので、ここで終える
          const addressed = isAddressedToYou(item);
          if (!addressed && plan.links.length === 0) return plan;

          // 作業を求めない事実は、切り出しを呼ばずに持たせるだけ（迷ったときは切り出して確かめる）。自分で残した To-do は問わない（備忘録のつもりでも Task にする）
          if (!selfSaved) {
            const asks = yield* decisions.ask(factRequestsWorkQuestion, { fact: content });
            noted(asks as never);
            const requests = routingBand(factRequestsWorkQuestion, asks.answers.requestsWork);
            if (requests === "低い") return plan;
            // 答えなかったのに切り出しへ進むと、作業が 0 個なら「対象外」で黙って終わってしまう（fail open）
            if (requests === "判断できなかった") return { ...plan, undecided: true };
          }

          const extracted = yield* generation.write(extractWorkWriting, { fact, linkedTasks: yield* Effect.forEach(plan.links, materialOf), today: yield* calendar.today, ...nearby });
          plan.records.push(extracted.record);
          if (extracted.answer._tag === "Unanswered") return { ...plan, undecided: true };

          const works =
            selfSaved && extracted.answer.value.works.length === 0 && plan.links.length === 0
              ? // 作業が切り出せなくても、自分で残した To-do はどこにも入らなければ 1 つの Task にする（題は Task を書くときに、事実と前後の事実から書き直す）
                [{ title: item.latest.title, detail: "ユーザーが自分で To-do・Saved にしたメッセージ。何をするかは、事実と nearby から読み取る", due: null }]
              : extracted.answer.value.works;
          for (const work of works) {
            // 開いている Task より先に見る（やらないと決めた作業を、別の Task の計画に足して蘇らせないため）
            let declinedWork = false;
            for (const { task, refs } of plan.declined) {
              if (!mayBeDeclinedWork(work, refs)) continue;
              const outlives = yield* decisions.ask(workOutlivesTaskQuestion, { work, task: yield* materialOf(task) });
              noted(outlives as never);
              const placement = placeWork({
                寄せ先: "やらないことにした Task",
                事実が求める作業: "ある",
                // やらないことにした Task の計画には聞かない（同じ作業かは、完了したあとも残るかで見る）
                計画にすでにあるかの確率: "中間・低い",
                寄せ先の完了条件: task.completion === "未定" || task.plan === null ? "未定" : "決まっている",
                完了したあとも残るかの確率: routingBand(workOutlivesTaskQuestion, outlives.answers.outlives),
              });
              if (placement === "判断できなかった") return { ...plan, undecided: true };
              if (placement === "事実として持つだけ") {
                declinedWork = true;
                break;
              }
            }
            if (declinedWork) continue;

            // 判定 2: 紐づけた Task ごとに、完了条件を満たしたあとも残るかで、その Task で受けるかを決める
            let placed = false;
            for (const task of plan.links) {
              // 計画にすでにある作業を、足す提案・計画の追加にしない（Epic 規模の Task に計画の写しの提案が溜まったため。routing.spec の判定 2 の手前）
              const { open, settled } = yield* addProposalsOf(task);
              const openItems = open === null ? [] : itemsOf(open);
              // 同じ題の項目は、AI に聞かずに同じ作業とみなす（同じ事実がまた振り分けられても、判定の当たり外れで項目が増えないように）
              const sameTitle = openItems.find((entry) => entry.title === work.title);
              if (open !== null && sameTitle !== undefined) {
                plan.support.push({ proposalId: open.id, itemId: sameTitle.id });
                placed = true;
                break;
              }
              const base = yield* materialOf(task);
              const askPlanned = (lines: typeof base.plan) =>
                Effect.gen(function* () {
                  const asked = yield* decisions.ask(workAlreadyPlannedQuestion, { work, task: { ...base, plan: lines } });
                  noted(asked as never);
                  return routingBand(workAlreadyPlannedQuestion, asked.answers.planned);
                });
              let alreadyBand = yield* askPlanned([...base.plan, ...linesOf(settled)]);
              // 見直し案の項目と同じかは、項目があるときだけ聞き、同じならどの項目かを確かめて、その項目の事実にする
              if (alreadyBand !== "高い" && alreadyBand !== "判断できなかった" && open !== null && openItems.length > 0) {
                const withItems = yield* askPlanned([...base.plan, ...linesOf(settled), ...linesOf(openItems)]);
                if (withItems === "判断できなかった") alreadyBand = withItems;
                else if (withItems === "高い") {
                  let matched: string | null = null;
                  for (const entry of openItems) {
                    if ((yield* askPlanned(linesOf([entry]))) === "高い") {
                      matched = entry.id;
                      break;
                    }
                  }
                  // どの項目か決められなければ、計画にない作業として先に進める（黙って捨てない）
                  if (matched !== null) {
                    plan.support.push({ proposalId: open.id, itemId: matched });
                    placed = true;
                    break;
                  }
                }
              }
              const alreadyPlanned = alreadyBand === "判断できなかった" ? "判断できなかった" : alreadyBand === "高い" ? "高い" : "中間・低い";
              if (alreadyPlanned !== "中間・低い") {
                // 結果は計画にあるかだけで決まるので、完了したあとも残るかは聞かない（有料の呼び出しを減らす）。判断表に渡す値は結果に効かない
                const decided = placeWork({ 事実が求める作業: "ある", 計画にすでにあるかの確率: alreadyPlanned, 寄せ先の完了条件: "決まっている", 完了したあとも残るかの確率: "低い" });
                if (decided === "判断できなかった") return { ...plan, undecided: true };
                placed = true;
                break;
              }
              const outlives = yield* decisions.ask(workOutlivesTaskQuestion, { work, task: yield* materialOf(task) });
              noted(outlives as never);
              const placement = placeWork({
                事実が求める作業: "ある",
                計画にすでにあるかの確率: alreadyPlanned,
                // 手で完了条件を決めただけの Task は計画を持たず、足す先がない。完了条件が未定のときと同じく、自動では足さずに提案にする
                // 先に選んでから考える分かれ道があって未定でも、完了条件の印の付いた項目があれば比べられる（routing.spec の判定 2）
                寄せ先の完了条件: task.plan !== null && (task.completion !== "未定" || hasCompletionCriteria(task.plan)) ? "決まっている" : "未定",
                完了したあとも残るかの確率: routingBand(workOutlivesTaskQuestion, outlives.answers.outlives),
              });
              if (placement === "計画に足す") {
                const rated = yield* decisions.ask(itemEffortQuestion, { task: yield* materialOf(task), item: { title: work.title, how: "人がやる" } });
                noted(rated as never);
                const effort = interpretEffort(rated.answers.effort);
                // 決まらなければ重いほうに倒す（すぐ済むと扱うと、優先度を低く見積もる。planner と同じ）
                plan.add.push({ taskId: task.id, work, effort: effort === "判断できなかった" ? "hard" : effort });
                placed = true;
              }
              if (placement === "判断できなかった") return { ...plan, undecided: true };
              if (placement === "足す提案にする") {
                const reason = yield* generation.write(proposalReasonWriting, { kind: "計画に足す", work, facts: [fact], target: yield* materialOf(task) });
                plan.records.push(reason.record);
                // 外の人が書いた文（work.detail）を、提案の理由としてそのまま見せない
                if (reason.answer._tag === "Unanswered") return { ...plan, undecided: true };
                plan.propose.push({ kind: "既存の Task に足す", title: work.title, brief: reason.answer.value.brief, targetTaskId: task.id, work: { title: work.title, detail: work.detail }, sameAs: null });
                placed = true;
              }
              if (placed) break;
            }
            if (placed) continue;

            // 判定 3: どの Task にも入らない作業ごとに、確信が高ければ作り、迷えば提案にする（識別子は渡さない）
            const decision = selfSaved
              ? createTask({ 事実: "自分で残した To-do・Saved", 行動が要るかの確率: "問わない" })
              : !addressed
                ? createTask({ 事実: "自分宛てでない", 行動が要るかの確率: "問わない" })
                : yield* Effect.gen(function* () {
                    const needs = yield* decisions.ask(workNeedsNewActionQuestion, { work, fact: content });
                    noted(needs as never);
                    return createTask({ 事実: "自分宛て", 行動が要るかの確率: routingBand(workNeedsNewActionQuestion, needs.answers.needsAction) });
                  });
            if (decision === "判断できなかった") return { ...plan, undecided: true };
            if (decision === "作らない") continue;
            const draft = yield* generation.write(taskDraftWriting, { work, facts: [fact], ...nearby });
            plan.records.push(draft.record);
            // 書けなかったときに外の文の題のまま作ると、Task の言葉ではなく Source の言葉の Task ができる
            if (draft.answer._tag === "Unanswered") return { ...plan, undecided: true };
            const drafted = draft.answer.value;
            if (decision === "自動で Task を作る") {
              plan.create.push(drafted);
              continue;
            }
            const reason = yield* generation.write(proposalReasonWriting, { kind: "新しい Task", work, facts: [fact], target: null });
            plan.records.push(reason.record);
            if (reason.answer._tag === "Unanswered") return { ...plan, undecided: true };
            plan.propose.push({ kind: "新しい Task", title: drafted.title, brief: reason.answer.value.brief, targetTaskId: null, work: { title: work.title, detail: work.detail }, sameAs: null });
          }

          const existing = yield* proposals.all();
          for (const proposal of plan.propose) {
            // 足す提案は寄せ先ごとに 1 つの見直し案にまとめるので、同じ件かは聞かない（ADR-0028）
            if (proposal.kind === "既存の Task に足す") continue;
            if (existing.some((p) => fromSameFact(p, item.id, proposal))) continue;
            const candidates = existing.filter((p) => p.status === "提案中" && p.kind === proposal.kind && p.targetTaskId === proposal.targetTaskId);
            for (const candidate of candidates) {
              const facts = yield* items.findMany(candidate.sourceItemIds);
              const asked = yield* decisions
                .ask(factSameAsProposalQuestion, {
                  fact,
                  work: { external: [{ field: "作業", text: proposal.work.title }, { field: "作業の中身", text: proposal.work.detail }] },
                  proposal: {
                    kind: proposal.kind,
                    facts: facts.map((f) => ({ id: f.id, source: sourceOf(f.uri), kind: factContentOf(f).kind })),
                    external: [
                      { field: "提案の題", text: candidate.title },
                      { field: "提案の今の状況", text: candidate.brief },
                      ...(candidate.work == null ? [] : [{ field: "提案の作業" as const, text: candidate.work.title }, { field: "提案の作業の中身" as const, text: candidate.work.detail }]),
                      ...facts.map((f) => ({ field: "もとの事実の題" as const, text: f.latest.title })),
                    ],
                  },
                })
                // この問いに届かなかったからといって振り分け全体をやり直さない。別の提案として並べれば、ユーザーが見て気づける（fail closed）
                .pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed(null)));
              if (asked === null) continue;
              noted(asked as never);
              if (interpretSameCase(asked.answers.sameCase) === "同じ件") {
                proposal.sameAs = candidate.id;
                break;
              }
            }
          }
          return plan;
        });

      const apply = (item: SourceItem, routing: Routing, plan: Plan) =>
        Effect.gen(function* () {
          const changed: string[] = [];
          const created: string[] = [];
          const judgment = summaryOf(plan.records);
          const waitForUser = Effect.gen(function* () {
            const next = yield* Effect.orDie(route(routing, agent, "判断できなかった", judgment));
            yield* routings.save({ ...next, id: item.id });
            return { status: next.status, changedTaskIds: [], createdTaskIds: [] } as RouteResult;
          });
          // 決められなかったことがあれば、決まったぶんだけ書くこともしない（routing.spec「ユーザーが決めるまでどこにも入れない」）
          if (plan.undecided) return yield* waitForUser;
          // AI を待つあいだに Task が終わる・閉じることがある。書き始める前に確かめ、一部だけ書いた状態を残さない
          for (const task of plan.links) {
            const latest = yield* tasks.find(task.id);
            if (Option.isNone(latest) || latest.value.status === "終わった") return yield* waitForUser;
          }
          // 戻されていたら、同じ作業として捨てた作業がどこにも入らなくなる（fail closed）
          for (const { task } of plan.declined) {
            const latest = yield* tasks.find(task.id);
            if (Option.isNone(latest) || !isDeclinedByUser(latest.value)) return yield* waitForUser;
          }
          // 確かめたあとに閉じた Task へは書けないので、そのときもユーザー待ちにする（fail closed）
          let blocked = false;
          for (const task of plan.links) {
            // 読んだときの Task ではなく、保存の直前に読み直した Task に当てる（AI を待つあいだに入った変更と出来事を消さないため）
            const updated = yield* tasks.update(task.id, (latest) =>
              Effect.gen(function* () {
                const attached = yield* attachFact(latest, agent, item.id).pipe(Effect.option);
                if (Option.isNone(attached)) {
                  blocked = true;
                  return latest;
                }
                let next = attached.value;
                // 事実が求める作業を、その Task の計画の最後に足す（どの事実から足したかを持つ。足したことは出来事に残り、更新マークになる）
                for (const { work, effort } of plan.add.filter((entry) => entry.taskId === task.id)) {
                  if (next.plan === null) continue;
                  const added = appendItem(next.plan, { id: yield* ids.next, status: "まだ", definition: { title: work.title, effort, due: work.due, completes: false, how: { type: "human" } }, addedFrom: item.id, chosen: null });
                  const noted = yield* noteProgress(next, agent, added, item.id).pipe(Effect.option);
                  if (Option.isNone(noted)) {
                    blocked = true;
                    continue;
                  }
                  next = noted.value;
                }
                return next;
              }).pipe(Effect.flatMap(prioritizer.refresh)),
            );
            if (Option.isSome(updated)) changed.push(task.id);
          }
          // 閉じた Task なので、開いている Task と違って優先度は決め直さない
          for (const { task } of plan.declined) {
            yield* tasks.update(task.id, (latest) =>
              keepDeclinedFact(latest, agent, item.id).pipe(
                Effect.catch(() =>
                  Effect.sync(() => {
                    blocked = true;
                    return latest;
                  }),
                ),
              ),
            );
          }
          for (const draft of plan.create) {
            const task = yield* Effect.orDie(create({ id: yield* ids.next, title: draft.title, brief: draft.brief, due: draft.due, actor: agent, origin: "事実から自動で作った", sourceItemIds: [item.id] }));
            // 優先度の決まり方は Task を指すので、Task を先に保存する
            yield* tasks.save(task);
            yield* tasks.save(yield* prioritizer.refresh(task));
            changed.push(task.id);
            created.push(task.id);
          }
          for (const { proposalId, itemId } of plan.support) {
            // AI を待つあいだに受け入れ・見送られていたら足さない（事実は Task に持たせてある）
            const latest = yield* proposals.find(proposalId);
            if (Option.isNone(latest) || latest.value.status !== "提案中" || !itemsOf(latest.value).some((entry) => entry.id === itemId)) continue;
            yield* proposals.save(yield* Effect.orDie(supportItem(latest.value, agent, itemId, item.id, judgment)));
          }
          for (const { sameAs, ...proposal } of plan.propose) {
            const existing = yield* proposals.all();
            if (proposal.kind === "既存の Task に足す") {
              // 寄せ先に提案中の見直し案があれば、その項目に足す（ADR-0028。まだない作業かは、判定 2 の手前で確かめた）
              const open = existing.find((p) => p.kind === "既存の Task に足す" && p.status === "提案中" && p.targetTaskId === proposal.targetTaskId);
              if (open !== undefined) {
                yield* proposals.save(yield* Effect.orDie(addItem(open, agent, { id: yield* ids.next, title: proposal.work.title, detail: proposal.work.detail, sourceItemId: item.id }, judgment)));
                continue;
              }
              yield* proposals.save(yield* Effect.orDie(propose({ id: yield* ids.next, ...proposal, sourceItemId: item.id, judgment, openAddProposal: "ない" }, agent)));
              continue;
            }
            const same = existing.find((p) => fromSameFact(p, item.id, { ...proposal, sameAs }));
            // 見送った提案をもう一度出すかは、事実の変化で決める（routing.spec の factChanged → repropose）。ここでまた出すと、見送った判断が消える
            if (same?.status === "見送った") continue;
            // AI を待つあいだに、同じ件と答えた提案が受け入れ・取り下げられていたら、足さずに別の提案として並べる
            const target = same ?? existing.find((p) => p.id === sameAs && p.status === "提案中");
            if (target !== undefined) {
              yield* proposals.save(yield* Effect.orDie(addFact(target, agent, item.id, judgment)));
              continue;
            }
            yield* proposals.save(yield* Effect.orDie(propose({ id: yield* ids.next, ...proposal, sourceItemId: item.id, judgment }, agent)));
          }
          // 決められなかったことを、ほかの作業から Task・提案ができたことで覆い隠さない（ユーザーが見るまで待つ。fail closed）
          const outcome = blocked
            ? "判断できなかった"
            : plan.create.length > 0
              ? "新しい Task を作る"
              : plan.propose.length > 0
                ? "提案にする"
                : plan.links.length > 0 || plan.declined.length > 0
                    ? "既存の Task の事実にする"
                    : "対象外";
          const next = yield* Effect.orDie(route(routing, agent, outcome, judgment));
          yield* routings.save({ ...next, id: item.id });
          return { status: next.status, changedTaskIds: changed, createdTaskIds: created };
        });

      const routeItem = (item: SourceItem) =>
        track("振り分け", (mark) => Effect.gen(function* () {
          const found = yield* routings.find(item.id);
          const routing = Option.isSome(found) ? found.value : yield* Effect.orDie(startRouting(item.id, sync));
          if (Option.isNone(found)) yield* routings.save({ ...routing, id: item.id });
          if (routing.status !== "未振り分け") return { status: routing.status, changedTaskIds: [], createdTaskIds: [] } as RouteResult;
          const open = (yield* tasks.listForBoard()).filter((task) => task.status === "やること");
          const plan = yield* decide(item, open, yield* declinedSameCaseOf(item), mark).pipe(Effect.catchTag("AiUnreachableError", (error) => Effect.succeed(error)));
          const broken = Option.match(yield* brokenResponses.find(item.id), { onNone: () => 0, onSome: (record) => record.count });
          if (plan instanceof AiUnreachableError) {
            const repeating = REPEATING_FAILURES[plan.reason];
            if (repeating === undefined) return { status: "未振り分け", changedTaskIds: [], createdTaskIds: [] } as RouteResult;
            if (broken + 1 < BROKEN_RESPONSE_LIMIT) {
              yield* brokenResponses.save({ id: item.id, count: broken + 1 });
              return { status: "未振り分け", changedTaskIds: [], createdTaskIds: [] } as RouteResult;
            }
            yield* brokenResponses.save({ id: item.id, count: 0 });
            const next = yield* Effect.orDie(route(routing, agent, "判断できなかった", `${repeating}（${BROKEN_RESPONSE_LIMIT} 回続いた）`));
            yield* routings.save({ ...next, id: item.id });
            return { status: next.status, changedTaskIds: [], createdTaskIds: [] } as RouteResult;
          }
          if (plan === null) return { status: "未振り分け", changedTaskIds: [], createdTaskIds: [] } as RouteResult;
          if (plan.inputs.length > 0) {
            const { id: _id, at: _at, ...kept } = packDecisionInput(item.id, "", plan.inputs);
            yield* improvement.append({ type: "decision-input", ...kept });
          }
          if (broken > 0) yield* brokenResponses.save({ id: item.id, count: 0 });
          // 書き込みは 1 件ずつにする（AI を待つのは並べてよいが、提案を読んでから足すあいだに別の事実が同じ提案へ足すと、片方の事実が消える）
          return yield* writes.exclusive(apply(item, routing, plan));
        }));

      return Router.of({ route: (item) => routeItem(item).pipe(Effect.provideService(DocumentStore, docs)) });
    }),
  );
}
