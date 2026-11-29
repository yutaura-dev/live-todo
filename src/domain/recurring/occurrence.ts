import { Schema } from "effect";

// specs/recurring-task.spec.ts の決まり方と、判断表「今、作るか」「予告を出すか」。日付は "YYYY-MM-DD"（PC のタイムゾーンでの暦の日）

const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"] as const;

export const Schedule = Schema.Union([
  Schema.Struct({ type: Schema.Literal("毎日") }),
  Schema.Struct({ type: Schema.Literal("毎週"), weekday: Schema.Literals(WEEKDAYS) }),
  Schema.Struct({ type: Schema.Literal("毎月"), day: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("毎年"), month: Schema.Number, day: Schema.Number }),
]);
export type Schedule = typeof Schedule.Type;

/** 前倒しの上限（回と回の間より短くしないと、どれが直近の回か決まらない） */
export const MAX_ADVANCE: Record<Schedule["type"], number> = { 毎日: 0, 毎週: 6, 毎月: 27, 毎年: 364 };

type Civil = { year: number; month: number; day: number };

// Date を使わず暦の日を通し番号にする（タイムゾーンや夏時間で日がずれないように。H. Hinnant の days_from_civil）
const toDays = ({ year, month, day }: Civil) => {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
};
const fromDays = (days: number): Civil => {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
};
const parse = (date: string): Civil => {
  const [year, month, day] = date.split("-").map(Number);
  return { year: year!, month: month!, day: day! };
};
const pad = (n: number) => String(n).padStart(2, "0");
const format = ({ year, month, day }: Civil) => `${year}-${pad(month)}-${pad(day)}`;
const daysOf = (date: string) => toDays(parse(date));
export const addDays = (date: string, n: number) => format(fromDays(daysOf(date) + n));
export const daysBetween = (from: string, to: string) => daysOf(to) - daysOf(from);

const monthLength = (year: number, month: number) => fromDays(toDays({ year: month === 12 ? year + 1 : year, month: month === 12 ? 1 : month + 1, day: 1 }) - 1).day;
/** その月にない日は月末 */
const clamped = (year: number, month: number, day: number) => format({ year, month, day: Math.min(day, monthLength(year, month)) });
const weekdayIndex = (date: string) => (((daysOf(date) + 3) % 7) + 7) % 7;

/** date 以前でいちばん新しい予定日 */
function onOrBefore(rule: Schedule, date: string): string {
  const { year, month } = parse(date);
  switch (rule.type) {
    case "毎日":
      return date;
    case "毎週":
      return addDays(date, -((weekdayIndex(date) - WEEKDAYS.indexOf(rule.weekday) + 7) % 7));
    case "毎月": {
      const here = clamped(year, month, rule.day);
      return here <= date ? here : month === 1 ? clamped(year - 1, 12, rule.day) : clamped(year, month - 1, rule.day);
    }
    case "毎年": {
      const here = clamped(year, rule.month, rule.day);
      return here <= date ? here : clamped(year - 1, rule.month, rule.day);
    }
  }
}

/** date より後でいちばん早い予定日 */
function after(rule: Schedule, date: string): string {
  const { year, month } = parse(date);
  switch (rule.type) {
    case "毎日":
      return addDays(date, 1);
    case "毎週":
      return addDays(onOrBefore(rule, date), 7);
    case "毎月": {
      const here = clamped(year, month, rule.day);
      return here > date ? here : month === 12 ? clamped(year + 1, 1, rule.day) : clamped(year, month + 1, rule.day);
    }
    case "毎年": {
      const here = clamped(year, rule.month, rule.day);
      return here > date ? here : clamped(year + 1, rule.month, rule.day);
    }
  }
}

/** 直近の回: 作る日（予定日から前倒しの日数だけ早めた日）を過ぎた回のうち、いちばん新しい回 */
export const latestOccurrence = (rule: Schedule, advanceDays: number, today: string) => onOrBefore(rule, addDays(today, advanceDays));

/** 次の回（直近の回の次）と、その作る日までの日数 */
export function nextOccurrence(rule: Schedule, advanceDays: number, today: string) {
  const occurrence = after(rule, addDays(today, advanceDays));
  return { occurrence, daysUntilCreate: daysBetween(today, addDays(occurrence, -advanceDays)) };
}

export type Latest = "作る回はない" | "作る回がある";

/** 判断表「今、作るか」 */
export function shouldCreate(input: { last: string | null; latest: string | null }): Latest {
  if (input.latest === null) return "作る回はない";
  if (input.last !== null && input.last >= input.latest) return "作る回はない";
  return "作る回がある";
}

/** 判断表「予告を出すか」。毎週は前日だけ（7 日前からだと、いつも次の週の分が見える）、毎日は出さない（出っぱなしになる） */
export function previewOf(input: { type: Schedule["type"]; daysUntilCreate: number; alreadyCreated: boolean }): "出す" | "出さない" {
  if (input.type === "毎日" || input.alreadyCreated) return "出さない";
  const window = input.type === "毎週" ? 1 : 7;
  return input.daysUntilCreate >= 1 && input.daysUntilCreate <= window ? "出す" : "出さない";
}

/** 回の見せ方（作る Task のタイトルに付ける） */
export function occurrenceLabel(rule: Schedule, occurrence: string): string {
  const { year, month, day } = parse(occurrence);
  switch (rule.type) {
    case "毎日":
      return `${month}/${day}`;
    case "毎週":
      return `${month}/${day} の週`;
    case "毎月":
      return `${month} 月分`;
    case "毎年":
      return `${year} 年分`;
  }
}

export function scheduleLabel(rule: Schedule): string {
  switch (rule.type) {
    case "毎日":
      return "毎日";
    case "毎週":
      return `毎週${rule.weekday}曜`;
    case "毎月":
      return `毎月 ${rule.day} 日`;
    case "毎年":
      return `毎年 ${rule.month}/${rule.day}`;
  }
}

/** 決まり方の日付が正しく、前倒しは 0 日以上で回と回の間より短いか（spec の不変条件） */
export const validSchedule = (rule: Schedule, advanceDays: number, dueAfterDays: number | null) =>
  (rule.type === "毎日" ||
    rule.type === "毎週" ||
    (rule.type === "毎月" ? Number.isInteger(rule.day) && rule.day >= 1 && rule.day <= 31 : Number.isInteger(rule.month) && Number.isInteger(rule.day) && rule.month >= 1 && rule.month <= 12 && rule.day >= 1 && rule.day <= 31)) &&
  Number.isInteger(advanceDays) &&
  advanceDays >= 0 &&
  advanceDays <= MAX_ADVANCE[rule.type] &&
  (dueAfterDays === null || (Number.isInteger(dueAfterDays) && dueAfterDays >= 0));
