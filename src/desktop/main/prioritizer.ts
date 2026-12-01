import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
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
import type { StoreCorrupted } from "../../store/task-store.js";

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
  }
>()("live-todo/desktop/Prioritizer") {
  static readonly layer = Layer.effect(
    Prioritizer,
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
      const judgeBlocksOthers = (task: Task, items: ReadonlyArray<SourceItem>, key: string, previous: Prioritization | null) =>
        Effect.gen(function* () {
          const judgedFor = previous === null ? null : judgedForOf(previous.basisFingerprint);
          if (task.status !== "やること" || items.length === 0 || judgedFor === key) return { task, facts: { key, judgedFor } };
          const found = yield* ai.decisions;
          if (Option.isNone(found)) return { task, facts: { key, judgedFor } };
          const asked = yield* found.value.ask(blocksOthersQuestion, { task: { title: task.title, brief: task.brief ?? "" }, facts: items.map(factMaterialOf) }).pipe(Effect.option);
          if (Option.isNone(asked)) return { task, facts: { key, judgedFor } };
          const blocksOthers = blocksOthersBand(asked.value.answers.blocksOthers) !== "低い";
          return { task: blocksOthers === task.blocksOthers ? task : { ...task, blocksOthers }, facts: { key, judgedFor: key } };
        });

      /** read は判定の前にストアから読んだもの。答えが返ったら読み直し、違っていれば答えを捨てる（spec の judge: 判定の間に材料が変わったら古い答えは捨てる） */
      const askDecisions = (p: Prioritization, read: Prioritization | null, rule: RuleResult, task: Task, items: ReadonlyArray<SourceItem>, today: string) =>
        Effect.gen(function* () {
          // 呼ぶたびに取る（AI 設定を選び直したら、次の呼び出しから変わるように）。none なら AI 設定がまだ・使えない
          const found = yield* ai.decisions;
          if (Option.isNone(found)) return p;
          const askedBasis = p.basisFingerprint;
          const material = { task: taskMaterialOf(task, items), facts: items.map(factMaterialOf), today };
          const result: JudgeResult = yield* (
            rule === "今日中以上（今すぐかは判定）"
              ? Effect.map(found.value.ask(blockingNowQuestion, material), (answered): JudgeResult => interpretBlockingNow(answered.answers.now))
              : Effect.map(found.value.ask(priorityLevelQuestion, material), (answered): JudgeResult => {
                  const level = interpretPriorityLevel(answered.answers);
                  return level === "ラベル未定" ? "閾値の間・断られた・形に合わない" : level;
                })
          ).pipe(Effect.catchTag("AiUnreachableError", () => Effect.succeed<JudgeResult>("答えが返らない")));
          const latest = Option.getOrNull(yield* store.find(task.id));
          if (!sameAs(read, latest)) return discarded;
          return yield* judge(p, decisionsActor, rule, result, askedBasis);
        });

      const decide = (p: Prioritization, read: Prioritization | null, task: Task, items: ReadonlyArray<SourceItem>, today: string) =>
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
          return yield* askDecisions(p, read, rule, task, items, today);
        });

      const recorded = (task: Task, before: Prioritization | null, after: Prioritization) =>
        Effect.gen(function* () {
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

      const refresh = (given: Task) =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const current = Option.getOrNull(yield* store.find(given.id));
          const { items, key } = yield* factsOf(given);
          const { task, facts } = yield* judgeBlocksOthers(given, items, key, current);
          const basis = basisOf(task, facts, today);
          if (task.status !== "やること") {
            if (current === null || current.status === "決めるのをやめた" || current.status === "ユーザーが決めた") return task;
            return yield* recorded(task, current, yield* orDie(stop(current, sync)));
          }
          let p = current ?? (yield* orDie(start({ taskId: task.id, basis }, sync)));
          if (p.status === "決めるのをやめた") p = yield* orDie(resume(p, sync, basis));
          else if (p.status !== "ユーザーが決めた" && p.basisFingerprint !== basis) p = yield* orDie(basisChanged(p, sync, basis));
          // ラベル未定・期日の確認待ちは、材料も日も変わらなければ決め直さない（同じ材料で Decisions を呼び直すと、答えは変わらないのに費用だけかかる）
          if (p.status !== "未判定" && current !== null && current.basisFingerprint === basis) return task;
          const decided = yield* orDie(decide(p, current, task, items, today));
          return decided === discarded ? task : yield* recorded(task, current, decided);
        });

      const userChange = (task: Task, change: (p: Prioritization) => Effect.Effect<Prioritization, { readonly _tag: "PrioritizationDenied"; readonly reason: string }>) =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const stored = Option.getOrNull(yield* store.find(task.id));
          const { items, key } = yield* factsOf(task);
          const basis = basisOf(task, { key, judgedFor: stored === null ? null : judgedForOf(stored.basisFingerprint) }, today);
          const current = stored ?? (yield* orDie(start({ taskId: task.id, basis }, sync)));
          const changed = yield* change(current);
          const decided = changed.status === "未判定" ? yield* orDie(decide({ ...changed, basisFingerprint: basis }, stored, task, items, today)) : changed;
          return decided === discarded ? task : yield* recorded(task, current, decided);
        });

      return Prioritizer.of({
        refresh,
        setByUser: (task, level) => userChange(task, (p) => setByUser(p, { kind: "user" }, level)),
        clearByUser: (task) => userChange(task, (p) => clearByUser(p, { kind: "user" })),
        hurry: (task, level) => userChange(task, (p) => hurry(p, { kind: "user" }, level)),
      });
    }),
  );
}
