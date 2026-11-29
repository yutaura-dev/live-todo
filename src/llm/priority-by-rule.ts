import { DateTime, Effect, Option } from "effect";
import { Decisions } from "./decision/decisions.js";
import { interpretPriorityLevel, priorityLevelQuestion } from "./decision/questions/priority.js";
import { Generation } from "./generation/generation.js";
import { deadlineWriting } from "./generation/writings/priority.js";
import type { FactMaterial, TaskMaterial } from "./shared/materials.js";
import { type DuePoint, daysUntil, effortDays, type RuleResult, ruleLevel, waitCalendarDays } from "./shared/priority-rule.js";
import type { PriorityLevel } from "./shared/vocabulary.js";

type Input = { readonly task: TaskMaterial; readonly facts: ReadonlyArray<FactMaterial>; readonly today: string };
type Deadline = typeof deadlineWriting.output.Type;

/** 計画のまだの Action Item の手間を足す。手間の書かれた Action Item がなければ、読み取った残りの手間（それもなければ 0 日） */
function remainingEffort(task: TaskMaterial, read: Deadline): number {
  const planned = task.plan.filter((line) => line.status === "まだ" && line.effort !== null);
  if (planned.length > 0) return planned.reduce((sum, line) => sum + effortDays(line.effort!), 0);
  return read.effort === null ? 0 : effortDays(read.effort);
}

const readable = (iso: string) => Option.isSome(DateTime.make(iso)) && /^\d{4}-\d{2}-\d{2}/.test(iso);

function ruleFrom(input: Input, read: Deadline, point: DuePoint): RuleResult | "手間で間に合わない" {
  if (read.due !== null && !(readable(read.due.earliest) && readable(read.due.latest))) return "規則では決めない";
  const untilDue = read.due === null ? "期日なし" : daysUntil(read.due, input.today, point);
  const rule = ruleLevel({
    untilDue,
    effort: remainingEffort(input.task, read),
    wait: read.waitUnknown ? "分からない" : read.wait === null ? 0 : waitCalendarDays(read.wait, input.today),
    blocksOthers: input.task.blocksOthers,
  });
  // 期日を過ぎていないのに今すぐになるのは、手間を日で数えたため（半日の作業も 1 日になる）。今日のうちに間に合うかもしれないので問いに聞く
  return rule === "今すぐ" && untilDue !== "期日なし" && untilDue >= 0 ? "手間で間に合わない" : rule;
}

/**
 * 期日を Generation が読み取り、priority.value.ts の規則で決める。規則で決まらないものは Decisions の問いで決め、
 * 規則が今日中（または今日中以上）なら、今すぐかもしれないので問いに聞く（今すぐと判定できなければ今日中）。
 */
export const priorityLevelByRule = Effect.fnUntraced(function* (input: Input, point: DuePoint) {
  const read = yield* (yield* Generation).write(deadlineWriting, input);
  const rule = read.answer._tag === "Answered" ? ruleFrom(input, read.answer.value, point) : "規則では決めない";
  if (rule !== "今日中" && rule !== "今日中以上（今すぐかは判定）" && rule !== "手間で間に合わない" && rule !== "規則では決めない") return rule as PriorityLevel | "ラベル未定";
  const judged = interpretPriorityLevel((yield* (yield* Decisions).ask(priorityLevelQuestion, input)).answers);
  if (rule === "規則では決めない") return judged;
  return judged === "今すぐ" ? "今すぐ" : "今日中";
});
