import { Context, DateTime, Effect, Layer, Option } from "effect";
import { blockingNowQuestion, interpretBlockingNow, interpretPriorityLevel, priorityLevelQuestion } from "../../llm/decision/questions/index.js";
import type { PriorityLevel } from "../../llm/shared/vocabulary.js";
import {
  basisChanged,
  clearByUser,
  decideByRule,
  isConfirmingDue,
  judge,
  type JudgeResult,
  type Prioritization,
  resume,
  setByUser,
  start,
  stop,
} from "../../domain/priority/prioritization.js";
import { daysUntil, effortDays, ruleLevel, type RuleResult } from "../../domain/priority/rule.js";
import { itemsOf } from "../../domain/plan/plan.js";
import { notePriority, type Task } from "../../domain/task/task.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { AiServices } from "./ai/ai-services.js";
import { taskMaterialOf } from "./materials.js";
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
const decisionsActor = { kind: "decisions" } as const;

const canDecide = (p: Prioritization) => p.status === "未判定" || p.status === "ラベル未定" || isConfirmingDue(p);
const shown = (p: Prioritization | null): string | null => (p === null ? null : p.status === "ラベル未定" || isConfirmingDue(p) ? p.status : (p.priority?.level ?? null));
const decidedByRule = (rule: RuleResult): rule is Exclude<RuleResult, "規則では決めない" | "今日中以上（今すぐかは判定）"> => rule !== "規則では決めない" && rule !== "今日中以上（今すぐかは判定）";

const materialOf = (task: Task) => taskMaterialOf(task);
const sameAs = (a: Prioritization | null, b: Prioritization | null) => (a === null || b === null ? a === b : a.status === b.status && a.basisFingerprint === b.basisFingerprint);

/** 答えを待つ間に Prioritization が変わったので、答えを捨てた（変えた側の決め直しに任せる） */
const discarded = Symbol("discarded");

/**
 * Task の優先度を決める。規則で決まればそれで決め、決まらなければ Decisions に聞く（prioritization.spec）。
 * Decisions がない（AI 設定がまだ）ときは、未判定のまま置く（次の機会にやり直す）。届かなかったときは、低い優先度ではなくラベル未定に倒す（fail closed）。
 * 計画（Action Item の期日・手間・待つ見込み）はまだないので、Task の期日と止めているかだけで決める。
 */
export class Prioritizer extends Context.Service<
  Prioritizer,
  {
    refresh(task: Task): Effect.Effect<Task, StoreCorrupted>;
    setByUser(task: Task, level: PriorityLevel): Effect.Effect<Task, StoreCorrupted | { readonly _tag: "PrioritizationDenied"; readonly reason: string }>;
    clearByUser(task: Task): Effect.Effect<Task, StoreCorrupted | { readonly _tag: "PrioritizationDenied"; readonly reason: string }>;
  }
>()("live-todo/desktop/Prioritizer") {
  static readonly layer = Layer.effect(
    Prioritizer,
    Effect.gen(function* () {
      const store = yield* PrioritizationStore;
      const calendar = yield* Calendar;
      const ai = yield* AiServices;

      /** まだの Action Item の手間の合計と、期日のいちばん早いもの（Task の期日と Action Item の期日）。分かれ道と待つ条件は手間を数えない */
      const workOf = (task: Task) => {
        const remaining = task.plan === null ? [] : itemsOf(task.plan, { activeOnly: true }).filter((item) => item.status === "まだ");
        const effort = remaining.filter((item) => item.definition.how.type !== "decision" && item.definition.how.type !== "condition").reduce((sum, item) => sum + effortDays(item.definition.effort), 0);
        const dues = [task.due?.earliest, ...remaining.map((item) => item.definition.due?.earliest)].filter((due): due is string => due !== undefined);
        return { effort, earliest: dues.length === 0 ? null : dues.reduce((a, b) => (a < b ? a : b)) };
      };

      const basisOf = (task: Task, today: string) => JSON.stringify({ ...workOf(task), blocksOthers: task.blocksOthers, today });

      /** read は判定の前にストアから読んだもの。答えが返ったら読み直し、違っていれば答えを捨てる（spec の judge: 判定の間に材料が変わったら古い答えは捨てる） */
      const askDecisions = (p: Prioritization, read: Prioritization | null, rule: RuleResult, task: Task, today: string) =>
        Effect.gen(function* () {
          // 呼ぶたびに取る（AI 設定を選び直したら、次の呼び出しから変わるように）。none なら AI 設定がまだ・使えない
          const found = yield* ai.decisions;
          if (Option.isNone(found)) return p;
          const askedBasis = p.basisFingerprint;
          const material = { task: materialOf(task), facts: [], today };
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

      const decide = (p: Prioritization, read: Prioritization | null, task: Task, today: string) =>
        Effect.gen(function* () {
          if (!canDecide(p)) return p;
          const work = workOf(task);
          const days = work.earliest === null ? null : daysUntil(today, work.earliest, calendar.timeZone);
          const rule = ruleLevel({ 期日まで: days ?? "期日なし", 手間: work.effort, 待ち: 0, 他の人を止めている: task.blocksOthers });
          const reason = days !== null && days < 0 ? "期日を過ぎている" : work.effort > 0 ? `期日まで ${days} 日で、手間が ${work.effort} 日` : `期日まで ${days} 日`;
          if (decidedByRule(rule)) return yield* decideByRule(p, sync, rule, reason);
          return yield* askDecisions(p, read, rule, task, today);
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

      const refresh = (task: Task) =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const basis = basisOf(task, today);
          const current = Option.getOrNull(yield* store.find(task.id));
          if (task.status !== "やること") {
            if (current === null || current.status === "決めるのをやめた" || current.status === "ユーザーが決めた") return task;
            return yield* recorded(task, current, yield* orDie(stop(current, sync)));
          }
          let p = current ?? (yield* orDie(start({ taskId: task.id, basis }, sync)));
          if (p.status === "決めるのをやめた") p = yield* orDie(resume(p, sync, basis));
          else if (p.status !== "ユーザーが決めた" && p.basisFingerprint !== basis) p = yield* orDie(basisChanged(p, sync, basis));
          // ラベル未定・期日の確認待ちは、材料も日も変わらなければ決め直さない（同じ材料で Decisions を呼び直すと、答えは変わらないのに費用だけかかる）
          if (p.status !== "未判定" && current !== null && current.basisFingerprint === basis) return task;
          const decided = yield* orDie(decide(p, current, task, today));
          return decided === discarded ? task : yield* recorded(task, current, decided);
        });

      const userChange = (task: Task, change: (p: Prioritization) => Effect.Effect<Prioritization, { readonly _tag: "PrioritizationDenied"; readonly reason: string }>) =>
        Effect.gen(function* () {
          const today = yield* calendar.today;
          const stored = Option.getOrNull(yield* store.find(task.id));
          const current = stored ?? (yield* orDie(start({ taskId: task.id, basis: basisOf(task, today) }, sync)));
          const changed = yield* change(current);
          const decided = changed.status === "未判定" ? yield* orDie(decide({ ...changed, basisFingerprint: basisOf(task, today) }, stored, task, today)) : changed;
          return decided === discarded ? task : yield* recorded(task, current, decided);
        });

      return Prioritizer.of({
        refresh,
        setByUser: (task, level) => userChange(task, (p) => setByUser(p, { kind: "user" }, level)),
        clearByUser: (task) => userChange(task, (p) => clearByUser(p, { kind: "user" })),
      });
    }),
  );
}
