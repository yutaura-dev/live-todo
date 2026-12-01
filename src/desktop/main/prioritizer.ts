import { Context, DateTime, Effect, Fiber, Layer, Option, Schema, Semaphore } from "effect";
import { blockingNowQuestion, blocksOthersQuestion, interpretBlockingNow, interpretPriorityLevel, priorityLevelQuestion } from "../../llm/decision/questions/index.js";
import { blocksOthersBand } from "../../llm/decision/questions/task.js";
import type { PriorityLevel } from "../../llm/shared/vocabulary.js";
import {
  basisChanged,
  clearByUser,
  decideByRule,
  hurry,
  isConfirmingDue,
  judge,
  type JudgeResult,
  type Prioritization,
  resume,
  setByUser,
  start,
  stop,
} from "../../domain/priority/prioritization.js";
import { type Deadline, dueDaysUntil, effortDays, ruleLevel, type RuleResult, tightestDeadline } from "../../domain/priority/rule.js";
import { type ActionItem, itemsOf } from "../../domain/plan/plan.js";
import { waitCalendarDays } from "../../llm/shared/priority-rule.js";
import { notePriority, type Task } from "../../domain/task/task.js";
import { isReadableDue } from "../../domain/values.js";
import type { SourceItem } from "../../domain/source-item/source-item.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { AiServices } from "./ai/ai-services.js";
import { factMaterialOf, taskMaterialOf } from "./materials.js";
import { type StoreCorrupted, TaskStore } from "../../store/task-store.js";

/** 今日の日付と地域。期日までの日数を数えるのに使う（テストでは固定する） */
export class Calendar extends Context.Service<Calendar, { readonly today: Effect.Effect<string>; readonly timeZone: string }>()("live-todo/desktop/Calendar") {
  static readonly fixed = (input: { today: string; timeZone: string }) => Layer.succeed(Calendar, Calendar.of({ today: Effect.succeed(input.today), timeZone: input.timeZone }));
  static readonly system = Layer.sync(Calendar, () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    return Calendar.of({ today: Effect.map(DateTime.now, (now) => format.format(DateTime.toDateUtc(now))), timeZone });
  });
}

const sync = { kind: "sync" } as const;
const TASK_DUE = "Task の期日";

type Facts = { readonly key: string; readonly judgedFor: string | null };
const decodeBasis = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ blocksOthersFor: Schema.NullOr(Schema.String) })));
/** 止めているかを、どの事実の指紋で判定したか（材料の指紋に入れて持つ。読めない古い指紋なら、まだ判定していない） */
const judgedForOf = (basis: string) => Option.match(decodeBasis(basis), { onNone: () => null, onSome: (decoded) => decoded.blocksOthersFor });

const reasonOf = (deadline: Deadline & { item: ActionItem | null }) => {
  if (deadline.期日まで < 0) return deadline.item === null ? "期日を過ぎている" : `「${deadline.item.definition.title}」の期日を過ぎている`;
  const head = `${deadline.item === null ? "" : `「${deadline.item.definition.title}」の`}期日まで ${deadline.期日まで} 日`;
  const rest = [deadline.手間 > 0 ? `手間が ${deadline.手間} 日` : null, typeof deadline.待ち === "number" && deadline.待ち > 0 ? `待つ見込みが ${deadline.待ち} 日` : null].filter((part) => part !== null);
  return rest.length === 0 ? head : `${head}で、${rest.join("、")}`;
};
const decisionsActor = { kind: "decisions" } as const;

const canDecide = (p: Prioritization) => p.status === "未判定" || p.status === "ラベル未定" || isConfirmingDue(p);
const shown = (p: Prioritization | null): string | null => (p === null ? null : p.status === "ラベル未定" || isConfirmingDue(p) ? p.status : (p.priority?.level ?? null));
const decidedByRule = (rule: RuleResult): rule is Exclude<RuleResult, "規則では決めない" | "今日中以上（今すぐかは判定）"> => rule !== "規則では決めない" && rule !== "今日中以上（今すぐかは判定）";

const sameAs = (a: Prioritization | null, b: Prioritization | null) => (a === null || b === null ? a === b : a.status === b.status && a.basisFingerprint === b.basisFingerprint);

/** 答えを待つ間に Prioritization が変わったので、答えを捨てた（変えた側の決め直しに任せる） */
const discarded = Symbol("discarded");

/** Decisions の答えをまだ持っていないので、後から聞く（決め直す間は前のラベルのまま置く。prioritization.spec の basisChanged） */
const later = Symbol("later");

/**
 * Decisions への問いの聞き方。slot は、同じ Task・同じ材料への同じ問いを指す（答えを使い回す鍵）。
 * その場で聞く・先に聞いて覚えておく・覚えた答えだけを使う（なければ later）を差し替える
 */
type Ask = <A>(slot: string, live: Effect.Effect<A, StoreCorrupted>) => Effect.Effect<A | typeof later, StoreCorrupted>;
type Mode = { readonly ask: Ask; readonly dry: boolean };
const askNow: Ask = (_slot, live) => live;

/** 後から決める 1 回の中で、材料が変わって答えを使えなかったときに聞き直す回数の上限（材料が変わり続けても AI を呼び続けないため） */
const MAX_LATER_ROUNDS = 3;
/** 後から決めるときに、同時に Decisions に聞く Task の数（日が変わってすべての Task を決め直すときに、一度に呼びすぎないため） */
const LATER_CONCURRENCY = 3;

/**
 * Task の優先度を決める。規則で決まればそれで決め、決まらなければ Decisions に聞く（prioritization.spec）。
 * Decisions がない（AI 設定がまだ）ときは、未判定のまま置く（次の機会にやり直す）。届かなかったときは、低い優先度ではなくラベル未定に倒す（fail closed）。
 */
export class Prioritizer extends Context.Service<
  Prioritizer,
  {
    refresh(task: Task): Effect.Effect<Task, StoreCorrupted>;
    setByUser(task: Task, level: PriorityLevel): Effect.Effect<Task, StoreCorrupted | { readonly _tag: "PrioritizationDenied"; readonly reason: string }>;
    clearByUser(task: Task): Effect.Effect<Task, StoreCorrupted | { readonly _tag: "PrioritizationDenied"; readonly reason: string }>;
    /** 期日の確認待ちの Task を、期日を直さずに今すぐか今日中に急いで着手する */
    hurry(task: Task, level: "今すぐ" | "今日中"): Effect.Effect<Task, StoreCorrupted | { readonly _tag: "PrioritizationDenied"; readonly reason: string }>;
    /** 後から決めた（deferred）ときに、決めた Task を知らせる */
    onJudged(listener: (taskId: string) => void): Effect.Effect<void>;
    /** 後から決めている途中のものが、すべて終わるまで待つ（テストと、終わるのを待ちたい呼び出し元のため） */
    readonly whenIdle: Effect.Effect<void>;
  }
>()("live-todo/desktop/Prioritizer") {
  /** その場で Decisions に聞いて決める（決めた結果を、呼び出し元がすぐ使う組み立てのため） */
  static readonly layer = Layer.effect(
    Prioritizer,
    Effect.suspend(() => make(null)),
  );

  /**
   * Decisions に聞く判定を、操作の応答の外で後から当てる（画面の操作が AI の答えを待たないように）。
   * 規則で決まるものはその場で決める。後から聞くときは Task の lock を握らずに聞き、答えを lock の中で当て直す（待つあいだに入った変更を消さないため）
   */
  static readonly deferred = Layer.effect(
    Prioritizer,
    Effect.gen(function* () {
      return yield* make(yield* TaskStore);
    }),
  );
}

const make = (taskStore: TaskStore["Service"] | null) =>
    Effect.gen(function* () {
      const store = yield* PrioritizationStore;
      const sourceItems = yield* SourceItemStore;
      const calendar = yield* Calendar;
      const ai = yield* AiServices;

      const effortOf = (item: ActionItem) => (item.definition.how.type === "decision" || item.definition.how.type === "condition" ? 0 : effortDays(item.definition.effort));
      const waitOf = (item: ActionItem, today: string): number | "分からない" => {
        const how = item.definition.how;
        if (how.type !== "condition") return 0;
        return how.expectedWait == null ? "分からない" : waitCalendarDays(how.expectedWait, today);
      };
      const load = (items: ReadonlyArray<ActionItem>, today: string) => {
        const waits = items.map((item) => waitOf(item, today));
        return {
          手間: items.reduce((sum, item) => sum + effortOf(item), 0),
          待ち: waits.includes("分からない") ? ("分からない" as const) : waits.reduce<number>((sum, wait) => sum + (wait as number), 0),
        };
      };

      /**
       * 期日ごとの余裕の材料（priority.value.ts の判断表「どの期日で決まるか」）。Task の期日にはまだの Action Item すべてを、
       * Action Item の期日にはそれまでに並ぶまだの Action Item を数える
       */
      const deadlinesOf = (task: Task, today: string) => {
        const remaining = task.plan === null ? [] : itemsOf(task.plan, { activeOnly: true }).filter((item) => item.status === "まだ");
        const deadlines: Array<Deadline & { item: ActionItem | null }> = [];
        // 前の版が受け取ってしまった、日時の読めない期日は数えない（期日なしとみなす。priority.value）
        if (task.due !== null && isReadableDue(task.due)) deadlines.push({ 名前: TASK_DUE, 期日まで: dueDaysUntil(today, task.due, calendar.timeZone), ...load(remaining, today), item: null });
        remaining.forEach((item, index) => {
          const due = item.definition.due;
          if (due !== null && isReadableDue(due)) deadlines.push({ 名前: item.id, 期日まで: dueDaysUntil(today, due, calendar.timeZone), ...load(remaining.slice(0, index + 1), today), item });
        });
        return { deadlines, whole: load(remaining, today) };
      };

      const basisOf = (task: Task, facts: Facts, today: string) => {
        const { deadlines, whole } = deadlinesOf(task, today);
        const plan = task.plan === null ? [] : itemsOf(task.plan, { activeOnly: true }).map((item) => [item.id, item.status, item.definition.title]);
        return JSON.stringify({ deadlines: deadlines.map(({ item: _item, ...deadline }) => deadline), whole, blocksOthers: task.blocksOthers, blocksOthersFor: facts.judgedFor, facts: facts.key, plan, today });
      };

      /**
       * 事実が付いた・変わった（事実の指紋が、止めているかを前に判定したときと違う）ときだけ、止めているかを Decisions に聞いて Task に持たせる（task.spec の blocksOthers）。
       * 迷った・断られたら、止めているとみなす（止めていないとすると後回しになり、待っている人を放っておくことになるため。fail closed）。
       * AI 設定がまだ・AI に届かないなら、判定した指紋を進めずに今の値のまま置き、次に決め直すときに聞き直す
       */
      const judgeBlocksOthers = (task: Task, items: ReadonlyArray<SourceItem>, key: string, previous: Prioritization | null, mode: Mode) =>
        Effect.gen(function* () {
          const judgedFor = previous === null ? null : judgedForOf(previous.basisFingerprint);
          if (task.status !== "やること" || items.length === 0 || judgedFor === key) return { task, facts: { key, judgedFor } };
          const found = yield* ai.decisions;
          if (Option.isNone(found)) return { task, facts: { key, judgedFor } };
          const asked = yield* mode.ask(
            `${task.id}|blocks|${key}`,
            found.value.ask(blocksOthersQuestion, { task: { title: task.title, brief: task.brief ?? "" }, facts: items.map(factMaterialOf) }).pipe(
              Effect.option,
              Effect.map(Option.map((answered) => blocksOthersBand(answered.answers.blocksOthers) !== "低い")),
            ),
          );
          if (asked === later || Option.isNone(asked)) return { task, facts: { key, judgedFor } };
          const blocksOthers = asked.value;
          return { task: blocksOthers === task.blocksOthers ? task : { ...task, blocksOthers }, facts: { key, judgedFor: key } };
        });

      /** read は判定の前にストアから読んだもの。答えが返ったら読み直し、違っていれば答えを捨てる（spec の judge: 判定の間に材料が変わったら古い答えは捨てる） */
      const askDecisions = (p: Prioritization, read: Prioritization | null, rule: RuleResult, task: Task, items: ReadonlyArray<SourceItem>, today: string, mode: Mode) =>
        Effect.gen(function* () {
          // 呼ぶたびに取る（AI 設定を選び直したら、次の呼び出しから変わるように）。none なら AI 設定がまだ・使えない
          const found = yield* ai.decisions;
          if (Option.isNone(found)) return p;
          const askedBasis = p.basisFingerprint;
          const material = { task: taskMaterialOf(task, items), facts: items.map(factMaterialOf), today };
          const result = yield* mode.ask(`${task.id}|level|${askedBasis}|${rule}`, (
            rule === "今日中以上（今すぐかは判定）"
              ? Effect.map(found.value.ask(blockingNowQuestion, material), (answered): JudgeResult => interpretBlockingNow(answered.answers.now))
              : Effect.map(found.value.ask(priorityLevelQuestion, material), (answered): JudgeResult => {
                  const level = interpretPriorityLevel(answered.answers);
                  return level === "ラベル未定" ? "閾値の間・断られた・形に合わない" : level;
                })
          ).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed<JudgeResult>("答えが返らない"))));
          if (result === later) return p;
          const latest = Option.getOrNull(yield* store.find(task.id));
          if (!sameAs(read, latest)) return discarded;
          return yield* judge(p, decisionsActor, rule, result, askedBasis);
        });

      const decide = (p: Prioritization, read: Prioritization | null, task: Task, items: ReadonlyArray<SourceItem>, today: string, mode: Mode) =>
        Effect.gen(function* () {
          if (!canDecide(p)) return p;
          const { deadlines, whole } = deadlinesOf(task, today);
          const name = tightestDeadline(deadlines);
          const deadline = deadlines.find((d) => d.名前 === name);
          const rule = ruleLevel(deadline === undefined ? { 期日まで: "期日なし", ...whole, 他の人を止めている: task.blocksOthers } : { ...deadline, 他の人を止めている: task.blocksOthers });
          if (decidedByRule(rule) && deadline !== undefined) {
            const decided = yield* decideByRule(p, sync, rule, reasonOf(deadline));
            return { ...decided, drivenByItemId: deadline.item?.id ?? null };
          }
          return yield* askDecisions(p, read, rule, task, items, today, mode);
        });

      const recorded = (task: Task, before: Prioritization | null, after: Prioritization, mode: Mode) =>
        Effect.gen(function* () {
          // 先に聞いておくだけの回（dry）は、答えを覚えるだけで何も保存しない
          if (mode.dry) return task;
          yield* store.save(after);
          const was = shown(before);
          const now = shown(after);
          if (task.status !== "やること" || was === now) return task;
          return yield* Effect.orDie(notePriority(task, { kind: after.status === "ユーザーが決めた" ? "user" : "app" }, was, now));
        });

      // ensure に当たらないよう操作の前に状態を見ているので、ここで断られるのは実装の誤り
      const orDie = <A, E>(effect: Effect.Effect<A, E>) => Effect.orDie(effect);

      const factsOf = (task: Task) =>
        Effect.map(sourceItems.findMany(task.sourceItemIds), (items) => ({ items, key: items.map((item) => `${item.id}:${item.history.length}`).toSorted().join(",") }));

      const refreshWith = (given: Task, mode: Mode) =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const current = Option.getOrNull(yield* store.find(given.id));
          const { items, key } = yield* factsOf(given);
          const { task, facts } = yield* judgeBlocksOthers(given, items, key, current, mode);
          const basis = basisOf(task, facts, today);
          if (task.status !== "やること") {
            if (current === null || current.status === "決めるのをやめた" || current.status === "ユーザーが決めた") return task;
            return yield* recorded(task, current, yield* orDie(stop(current, sync)), mode);
          }
          let p = current ?? (yield* orDie(start({ taskId: task.id, basis }, sync)));
          if (p.status === "決めるのをやめた") p = yield* orDie(resume(p, sync, basis));
          else if (p.status !== "ユーザーが決めた" && p.basisFingerprint !== basis) p = yield* orDie(basisChanged(p, sync, basis));
          // ラベル未定・期日の確認待ちは、材料も日も変わらなければ決め直さない（同じ材料で Decisions を呼び直すと、答えは変わらないのに費用だけかかる）
          if (p.status !== "未判定" && current !== null && current.basisFingerprint === basis) return task;
          const decided = yield* orDie(decide(p, current, task, items, today, mode));
          return decided === discarded ? task : yield* recorded(task, current, decided, mode);
        });

      const userChange = (task: Task, change: (p: Prioritization) => Effect.Effect<Prioritization, { readonly _tag: "PrioritizationDenied"; readonly reason: string }>) =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const stored = Option.getOrNull(yield* store.find(task.id));
          const { items, key } = yield* factsOf(task);
          const basis = basisOf(task, { key, judgedFor: stored === null ? null : judgedForOf(stored.basisFingerprint) }, today);
          const current = stored ?? (yield* orDie(start({ taskId: task.id, basis }, sync)));
          const changed = yield* change(current);
          const decided = changed.status === "未判定" ? yield* orDie(decide({ ...changed, basisFingerprint: basis }, stored, task, items, today, modeOf(task.id))) : changed;
          return decided === discarded ? task : yield* recorded(task, current, decided, modeOf(task.id));
        });

      const answers = new Map<string, unknown>();
      const listeners: Array<(taskId: string) => void> = [];
      const inflight = new Set<string>();
      const again = new Set<string>();
      const fibers = new Set<Fiber.Fiber<void>>();
      const permits = Semaphore.makeUnsafe(LATER_CONCURRENCY);
      const forget = (taskId: string) => Effect.sync(() => [...answers.keys()].filter((slot) => slot.startsWith(`${taskId}|`)).forEach((slot) => answers.delete(slot)));

      const prefetch: Ask = (slot, live) => Effect.tap(live, (answer) => Effect.sync(() => void answers.set(slot, answer)));
      const fromAnswers =
        (taskId: string): Ask =>
        <A>(slot: string, _live: Effect.Effect<A, StoreCorrupted>) =>
          answers.has(slot) ? Effect.succeed(answers.get(slot) as A) : Effect.as(schedule(taskId), later);
      const modeOf = (taskId: string): Mode => (taskStore === null ? { ask: askNow, dry: false } : { ask: fromAnswers(taskId), dry: false });

      /**
       * 1 つの Task の優先度を後から決める。Task の lock の外で Decisions に聞いて答えを覚え、lock の中で今の Task に当て直す。
       * 当て直すときに材料が変わっていて答えを使えなければ、今の材料で聞き直す（MAX_LATER_ROUNDS まで）
       */
      const judgeLater = (store: TaskStore["Service"], taskId: string) =>
        Effect.gen(function* () {
          for (let round = 0; round < MAX_LATER_ROUNDS; round++) {
            again.delete(taskId);
            // 呼び出し元が lock の中で保存し終えるのを待ってから読む（保存の前の写しで聞くと、答えを使えずに聞き直すことになる）
            yield* store.update(taskId, Effect.succeed);
            const found = yield* store.find(taskId);
            if (Option.isNone(found)) return;
            yield* Semaphore.withPermits(permits, 1, refreshWith(found.value, { ask: prefetch, dry: true }));
            yield* store.update(taskId, (latest) => refreshWith(latest, modeOf(taskId)));
            yield* forget(taskId);
            listeners.forEach((listener) => listener(taskId));
            if (!again.has(taskId)) return;
          }
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("優先度を後から決められなかった").pipe(Effect.annotateLogs({ taskId, cause: String(cause) }))),
          Effect.ensuring(Effect.sync(() => inflight.delete(taskId))),
        );

      const schedule = (taskId: string): Effect.Effect<void> =>
        Effect.suspend(() => {
          if (taskStore === null) return Effect.void;
          // 同じ Task を決めている途中なら、終わったあとにもう一回だけ決め直す（同じ Task に何本も走らせない）
          if (inflight.has(taskId)) {
            again.add(taskId);
            return Effect.void;
          }
          inflight.add(taskId);
          const holder: { fiber?: Fiber.Fiber<void> } = {};
          return Effect.forkDetach(judgeLater(taskStore, taskId).pipe(Effect.ensuring(Effect.sync(() => void (holder.fiber && fibers.delete(holder.fiber)))))).pipe(
            Effect.tap((fiber) => Effect.sync(() => {
              holder.fiber = fiber;
              fibers.add(fiber);
            })),
            Effect.asVoid,
          );
        });

      const whenIdle: Effect.Effect<void> = Effect.gen(function* () {
        while (fibers.size > 0) yield* Fiber.awaitAll([...fibers]);
      });

      const refresh = (given: Task) => refreshWith(given, modeOf(given.id));

      return Prioritizer.of({
        onJudged: (listener) => Effect.sync(() => void listeners.push(listener)),
        whenIdle,
        refresh,
        setByUser: (task, level) => userChange(task, (p) => setByUser(p, { kind: "user" }, level)),
        clearByUser: (task) => userChange(task, (p) => clearByUser(p, { kind: "user" })),
        hurry: (task, level) => userChange(task, (p) => hurry(p, { kind: "user" }, level)),
      });
    });
