import { assert, describe, it } from "@effect/vitest";
import { calendarDaysBetween, effortDays, ruleLevel, waitCalendarDays } from "./priority-rule.js";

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

  it("営業日の待ちは、土日を飛ばして暦の日数にする", () => {
    assert.strictEqual(waitCalendarDays({ text: "7 営業日", minDays: 5, maxDays: 7, businessDays: true }, "2026-11-29"), 9);
    assert.strictEqual(waitCalendarDays({ text: "1 週間ほど", minDays: 5, maxDays: 7, businessDays: false }, "2026-11-29"), 7);
  });
});
