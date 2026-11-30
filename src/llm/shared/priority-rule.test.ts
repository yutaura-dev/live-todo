import { assert, describe, it } from "@effect/vitest";
import { Option, Schema } from "effect";
import { WaitEstimate } from "./vocabulary.js";
import { calendarDaysBetween, daysUntil, dueDayOf, effortDays, ruleLevel, waitCalendarDays } from "./priority-rule.js";

describe("規則で決まる優先度（priority.value.ts の判断表）", () => {
  it("判断表の例のとおりに決まる", () => {
    const cases: Array<[Parameters<typeof ruleLevel>[0], ReturnType<typeof ruleLevel>]> = [
      [{ untilDue: 1, effort: 2, wait: 0, blocksOthers: false }, "今すぐ"],
      [{ untilDue: 0, effort: 0, wait: 0, blocksOthers: false }, "今日中"],
      [{ untilDue: 5, effort: 3, wait: 0, blocksOthers: false }, "3 日以内"],
      [{ untilDue: 10, effort: 1, wait: 0, blocksOthers: false }, "10 日以内"],
      [{ untilDue: 20, effort: 1, wait: 0, blocksOthers: false }, "30 日以内"],
      [{ untilDue: 40, effort: 1, wait: 0, blocksOthers: false }, "それより先でよい"],
      [{ untilDue: 20, effort: 0, wait: 0, blocksOthers: true }, "今日中以上（今すぐかは判定）"],
      [{ untilDue: 2, effort: 1, wait: 5, blocksOthers: true }, "今すぐ"],
      [{ untilDue: "期日なし", effort: 0, wait: 0, blocksOthers: true }, "今日中以上（今すぐかは判定）"],
      [{ untilDue: "期日なし", effort: 1, wait: 0, blocksOthers: false }, "規則では決めない"],
      [{ untilDue: 5, effort: 1, wait: 5, blocksOthers: false }, "今すぐ"],
      [{ untilDue: 20, effort: 1, wait: 7, blocksOthers: false }, "30 日以内"],
      [{ untilDue: 20, effort: 1, wait: "分からない", blocksOthers: false }, "規則では決めない"],
      [{ untilDue: 1, effort: 2, wait: "分からない", blocksOthers: false }, "今すぐ"],
    ];
    for (const [input, expected] of cases) assert.strictEqual(ruleLevel(input), expected, JSON.stringify(input));
  });

  it("手間の日数は easy 0・normal 1・tedious 2・hard 3", () => {
    assert.deepStrictEqual((["easy", "normal", "tedious", "hard"] as const).map(effortDays), [0, 1, 2, 3]);
  });

  it("期日までの日数は、日本時間の日付で数える（今日なら 0）", () => {
    assert.strictEqual(calendarDaysBetween("2026-11-29", "2026-11-29T23:59:59+09:00"), 0);
    assert.strictEqual(calendarDaysBetween("2026-11-29", "2026-12-01T00:00:00+09:00"), 2);
    assert.strictEqual(calendarDaysBetween("2026-11-29", "2026-11-30T16:00:00Z"), 2);
  });

  it("期日とみなす日は、いちばん早い日といちばん遅い日の真ん中で、割り切れなければ早いほう（判断表「期日とみなす日」）", () => {
    const cases: Array<[number, number, number]> = [[16, 16, 16], [8, 14, 11], [12, 21, 16], [2, 32, 17], [-2, -1, -2]];
    for (const [earliest, latest, expected] of cases) assert.strictEqual(dueDayOf(earliest, latest), expected, `${earliest}〜${latest}`);
  });

  it("幅のある期日までの日数は、真ん中の日で数える", () => {
    const range = (text: string, from: string, to: string, precision: "日" | "旬" | "月") => ({ text, earliest: `${from}T00:00:00+09:00`, latest: `${to}T23:59:59+09:00`, precision });
    assert.strictEqual(daysUntil(range("12 月 15 日まで", "2026-12-15", "2026-12-15", "日"), "2026-11-29"), 16);
    assert.strictEqual(daysUntil(range("12 月中旬", "2026-12-11", "2026-12-20", "旬"), "2026-11-29"), 16);
    assert.strictEqual(daysUntil(range("12 月中", "2026-12-01", "2026-12-31", "月"), "2026-11-29"), 17);
  });

  it("営業日の待ちは、土日を飛ばして暦の日数にする", () => {
    assert.strictEqual(waitCalendarDays({ text: "7 営業日", minDays: 5, maxDays: 7, businessDays: true }, "2026-11-29"), 9);
    assert.strictEqual(waitCalendarDays({ text: "1 週間ほど", minDays: 5, maxDays: 7, businessDays: false }, "2026-11-29"), 7);
  });

  it("土曜から 5 営業日なら次の金曜まで、月曜から 10 営業日なら 2 週あとの月曜まで（週をまとめて数えても、1 日ずつ数えたときと同じ日数）", () => {
    assert.strictEqual(waitCalendarDays({ text: "5 営業日", minDays: 5, maxDays: 5, businessDays: true }, "2026-11-28"), 6);
    assert.strictEqual(waitCalendarDays({ text: "10 営業日", minDays: 10, maxDays: 10, businessDays: true }, "2026-11-30"), 14);
  });

  it("巨大な日数でもすぐに返り、待ちの上限（365 日）で打ち切る", () => {
    const huge = { text: "ずっと", minDays: 0, maxDays: 1e12, businessDays: true };
    assert.strictEqual(waitCalendarDays(huge, "2026-11-29"), waitCalendarDays({ ...huge, maxDays: 365 }, "2026-11-29"));
    assert.strictEqual(waitCalendarDays({ ...huge, businessDays: false }, "2026-11-29"), 365);
  });

describe("待つ見込みの形（Generation の答えを、このまま数えてよい形に絞る）", () => {
  const decode = Schema.decodeUnknownOption(WaitEstimate);
  const wait = { text: "2〜3 営業日", minDays: 2, maxDays: 3, businessDays: true };
  it("0 日以上 365 日以下の整数で、短いほうが長いほうを超えないものだけを受け取る", () => {
    assert.isTrue(Option.isSome(decode(wait)));
    for (const bad of [{ maxDays: 1e9 }, { maxDays: 366 }, { minDays: -1 }, { maxDays: 2.5 }, { maxDays: Number.POSITIVE_INFINITY }, { maxDays: Number.NaN }, { minDays: 3, maxDays: 2 }]) {
      assert.isTrue(Option.isNone(decode({ ...wait, ...bad })), JSON.stringify(bad));
    }
  });
});
});
