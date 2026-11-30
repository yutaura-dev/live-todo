import { DateTime } from "effect";
import { type DueDate, type Effort, MAX_WAIT_DAYS, type PriorityLevel, type WaitEstimate } from "./vocabulary.js";

/** priority.value.ts の「規則で決まる優先度」の結果 */
export type RuleResult = PriorityLevel | "今日中以上（今すぐかは判定）" | "規則では決めない";

/** priority.value.ts の手間の日数（まだの Action Item の難易度から見積もる） */
export function effortDays(effort: Effort): number {
  if (effort === "easy") return 0;
  if (effort === "normal") return 1;
  if (effort === "tedious") return 2;
  return 3;
}

/** priority.value.ts の ruleLevel と同じ規則（LLM を呼ばずに決められるもの） */
export function ruleLevel(input: { readonly untilDue: number | "期日なし"; readonly effort: number; readonly wait: number | "分からない"; readonly blocksOthers: boolean }): RuleResult {
  const withoutWait = input.untilDue === "期日なし" ? null : input.untilDue - input.effort;
  const slack = withoutWait === null || input.wait === "分からない" ? null : withoutWait - input.wait;
  if ((withoutWait !== null && withoutWait < 0) || (slack !== null && slack < 0)) return "今すぐ";
  if (input.blocksOthers) return "今日中以上（今すぐかは判定）";
  if (slack === null) return "規則では決めない";
  if (slack < 1) return "今日中";
  if (slack <= 3) return "3 日以内";
  if (slack <= 10) return "10 日以内";
  if (slack <= 30) return "30 日以内";
  return "それより先でよい";
}

const DAY_MILLIS = 24 * 60 * 60 * 1000;
const JST_HOURS = 9;

/** 日時の日本時間の日付（タイムゾーンの書かれていない日時は日本時間とみなす） */
function japanDate(iso: string): string {
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(iso)) return iso.slice(0, 10);
  return DateTime.formatIsoDateUtc(DateTime.add(DateTime.makeUnsafe(iso), { hours: JST_HOURS }));
}

const dayOf = (date: string) => DateTime.makeUnsafe(`${date.slice(0, 10)}T00:00:00Z`);

/** 今日（YYYY-MM-DD）から、日時の日付までの日数（日本時間の日付で数える。今日なら 0） */
export function calendarDaysBetween(today: string, iso: string): number {
  return Math.round((DateTime.toEpochMillis(dayOf(japanDate(iso))) - DateTime.toEpochMillis(dayOf(today))) / DAY_MILLIS);
}

const SATURDAY = 6;
const SUNDAY = 0;

const DAYS_PER_WEEK = 7;
const BUSINESS_DAYS_PER_WEEK = 5;

/** 待つ見込みの長いほうを、暦の日数にする（営業日なら今日の翌日から土日を飛ばして数える。祝日は数えていない） */
export function waitCalendarDays(wait: WaitEstimate, today: string): number {
  // 形を確かめたあとでも上限で打ち切る。保存した値や別の口から来た値で、数えきれない日数を回さないため
  const maxDays = Math.min(Math.max(Math.floor(Number.isFinite(wait.maxDays) ? wait.maxDays : MAX_WAIT_DAYS), 0), MAX_WAIT_DAYS);
  if (!wait.businessDays) return maxDays;
  if (maxDays === 0) return 0;
  // 7 日ごとに営業日はちょうど 5 日あるので、最後の 1〜5 営業日の手前までは週ごとに進める（1 日ずつ数えると日数に比例して回る）
  const weeks = Math.floor((maxDays - 1) / BUSINESS_DAYS_PER_WEEK);
  let elapsed = weeks * DAYS_PER_WEEK;
  let day = DateTime.add(dayOf(today), { days: elapsed });
  let counted = weeks * BUSINESS_DAYS_PER_WEEK;
  while (counted < maxDays) {
    day = DateTime.add(day, { days: 1 });
    elapsed += 1;
    const weekDay = DateTime.getPartUtc(day, "weekDay");
    if (weekDay !== SATURDAY && weekDay !== SUNDAY) counted += 1;
  }
  return elapsed;
}

/** priority.value.ts の判断表「期日とみなす日」（いちばん早い日・いちばん遅い日までの日数の真ん中。割り切れなければ早いほう） */
export const dueDayOf = (earliest: number, latest: number): number => Math.floor((earliest + latest) / 2);

export const daysUntil = (due: DueDate, today: string): number => dueDayOf(calendarDaysBetween(today, due.earliest), calendarDaysBetween(today, due.latest));
