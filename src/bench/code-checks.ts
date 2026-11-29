import { DateTime, Option } from "effect";

const FIELDS = String.raw`(?:(?:works|template)(?:のうち 1 件)? の )?([A-Za-z_]+(?:\.[A-Za-z_]+)?(?: (?:か|または) [A-Za-z_]+(?:\.[A-Za-z_]+)?)*)`;
const WORDS = String.raw`((?:[『「][^』」]+[』」](?:か|または|や|、|・)?)+)`;
const NOTE = String.raw`(?:（[^）]*）)?`;
const CONTAINS = new RegExp(`^${FIELDS}(?: のどれかに| に)${WORDS}(?:という語)?が入っている${NOTE}$`);
const NOT_CONTAINS = new RegExp(`^${FIELDS}(?: のどれかに| に)${WORDS}(?:という語)?(?:が|は)?入っていない${NOTE}$`);
const DUE_DATE = new RegExp(`^(?:works の )?(?:due の latest|due\\.latest) (?:が|の日付が) (\\d{4}-\\d{2}-\\d{2})(?: の日付)? ?である${NOTE}$`);
const DUE_NULL = new RegExp(`^(?:works の )?due が null である${NOTE}$`);
const COUNT = new RegExp(`^([A-Za-z_]+) がちょうど (\\d+) 件ある${NOTE}$`);
const EMPTY = new RegExp(`^([A-Za-z_]+) が空配列である${NOTE}$`);
const FIELD = String.raw`([A-Za-z_]+(?:\.[A-Za-z_]+)?)`;
const NUM = String.raw`(\d+)`;
const LITERALS = new RegExp(`^${FIELD} が((?:「[^」]+」(?: ?または ?)?)+)である${NOTE}$`);
const IS_NULL = new RegExp(`^${FIELD} が null (である|でない)${NOTE}$`);
/** 数の条件: N である・N または M である・N〜M のどれかである・N 以上でない・N 以下である・N 以上である・N でない */
const NUMBER_CONDITION = String.raw`が (?:${NUM}(?: または ${NUM})? である|${NUM}〜${NUM} 日?のどれかである|${NUM} (以上でない|以下である|以上である|でない))`;
const NUMBER = new RegExp(`^${FIELD} ${NUMBER_CONDITION}${NOTE}$`);
const DAY_PLUS_DUE = new RegExp(`^rule\\.day に dueAfterDays(（null なら 0）)? ?を足した日${NOTE} ?${NUMBER_CONDITION}${NOTE}$`);
const DAY_MINUS_ADVANCE = new RegExp(`^rule\\.day から advanceDays を引いた日${NOTE} ?${NUMBER_CONDITION}${NOTE}$`);

/**
 * 決まった書き方の合否の条件だけをコードで判定する。一致しなければ null（採点役に回す）。
 * 採点役（Decisions）は「語が入っているか」「日付が同じか」を確率でしか答えられず、正しい出力を落としていたため。
 * 書き方を広く読み取ると条件の意味を取り違えるので、完全に一致するものだけを扱う。
 */
export function codeCheck(assertion: string, output: unknown): boolean | null {
  const contains = assertion.match(CONTAINS) ?? assertion.match(NOT_CONTAINS);
  if (contains) {
    const negated = !CONTAINS.test(assertion);
    const texts = contains[1]!.split(/ (?:か|または) /).flatMap((path) => valuesAt(output, path.split("."))).filter((v): v is string => typeof v === "string");
    const words = [...contains[2]!.matchAll(/[『「]([^』」]+)[』」]/g)].map((m) => m[1]!.toLowerCase());
    const found = texts.some((text) => words.some((word) => text.toLowerCase().includes(word)));
    return negated ? !found : found;
  }
  const dueDate = assertion.match(DUE_DATE);
  if (dueDate) {
    const dues = valuesAt(output, ["due"]);
    return dues.length > 0 && dues.every((due) => isRecord(due) && typeof due["latest"] === "string" && japanDate(due["latest"]) === dueDate[1]);
  }
  if (DUE_NULL.test(assertion)) {
    const dues = valuesAt(output, ["due"]);
    return dues.length > 0 && dues.every((due) => due === null);
  }
  const count = assertion.match(COUNT) ?? assertion.match(EMPTY);
  if (count) {
    const arrays = valuesAt(output, [count[1]!]);
    const expected = count[2] === undefined ? 0 : Number(count[2]);
    return arrays.length === 1 && Array.isArray(arrays[0]) && arrays[0].length === expected;
  }
  const literals = assertion.match(LITERALS);
  if (literals) {
    const allowed = [...literals[2]!.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
    const value = fieldAt(output, literals[1]!);
    return typeof value === "string" && allowed.includes(value);
  }
  const isNull = assertion.match(IS_NULL);
  if (isNull) {
    const value = fieldAt(output, isNull[1]!);
    return isNull[2] === "である" ? value === null : value !== null && value !== undefined;
  }
  const number = assertion.match(NUMBER);
  if (number) return satisfies(fieldAt(output, number[1]!), number.slice(2));
  const plusDue = assertion.match(DAY_PLUS_DUE);
  if (plusDue) {
    const day = fieldAt(output, "rule.day");
    const due = fieldAt(output, "dueAfterDays");
    const days = due === null && plusDue[1] !== undefined ? 0 : due;
    return typeof day === "number" && typeof days === "number" && satisfies(day + days, plusDue.slice(2));
  }
  const minusAdvance = assertion.match(DAY_MINUS_ADVANCE);
  if (minusAdvance) {
    const day = fieldAt(output, "rule.day");
    const advance = fieldAt(output, "advanceDays");
    return typeof day === "number" && typeof advance === "number" && satisfies(day - advance, minusAdvance.slice(1));
  }
  return null;
}

/** 最上位からたどった欄の値（valuesAt と違い、入れ子の同じ名前の欄は拾わない。ない欄は undefined） */
function fieldAt(output: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), output);
}

/** NUMBER_CONDITION の捕まえた組（N・M・範囲の N・範囲の M・比べる N・比べ方）で数を判定する */
function satisfies(value: unknown, groups: ReadonlyArray<string | undefined>): boolean {
  if (typeof value !== "number") return false;
  const [one, orOther, from, to, bound, comparison] = groups;
  if (one !== undefined) return value === Number(one) || (orOther !== undefined && value === Number(orOther));
  if (from !== undefined && to !== undefined) return value >= Number(from) && value <= Number(to);
  const limit = Number(bound);
  if (comparison === "以上でない") return value < limit;
  if (comparison === "以下である") return value <= limit;
  if (comparison === "以上である") return value >= limit;
  return value !== limit;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** 出力のどの深さにあっても、path の欄の値を集める（works の中の title も、計画の木の中の title も拾う） */
function valuesAt(value: unknown, path: ReadonlyArray<string>): unknown[] {
  if (Array.isArray(value)) return value.flatMap((v) => valuesAt(v, path));
  if (!isRecord(value)) return [];
  const [head, ...rest] = path;
  const here = head !== undefined && head in value ? (rest.length === 0 ? [value[head]] : valuesAt(value[head], rest)) : [];
  return [...here, ...Object.values(value).flatMap((v) => valuesAt(v, path))];
}

const JST_HOURS = 9;

/** タイムゾーンの書かれていない日時は日本時間とみなす（書き物は日本時間で期日を書くため） */
function japanDate(iso: string): string | null {
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(iso)) return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null;
  return Option.match(DateTime.make(iso), { onNone: () => null, onSome: (dt) => DateTime.formatIsoDateUtc(DateTime.add(dt, { hours: JST_HOURS })) });
}
