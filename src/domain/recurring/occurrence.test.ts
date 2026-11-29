import { assert, describe, it } from "@effect/vitest";
import { latestOccurrence, nextOccurrence, occurrenceLabel, previewOf, shouldCreate } from "./occurrence.js";

describe("直近の回（作る日を過ぎた回のうち、いちばん新しい回）", () => {
  it("毎月 1 日は、今日が 12/1 ならその日の回、11/30 なら 11/1 の回", () => {
    const rule = { type: "毎月", day: 1 } as const;
    assert.strictEqual(latestOccurrence(rule, 0, "2026-12-01"), "2026-12-01");
    assert.strictEqual(latestOccurrence(rule, 0, "2026-11-30"), "2026-11-01");
  });

  it("前倒しの日数だけ早く、直近の回になる（毎月 1 日を 3 日前倒しなら、11/28 に 12/1 の回）", () => {
    assert.strictEqual(latestOccurrence({ type: "毎月", day: 1 }, 3, "2026-11-28"), "2026-12-01");
    assert.strictEqual(latestOccurrence({ type: "毎月", day: 1 }, 3, "2026-11-27"), "2026-11-01");
  });

  it("その月にない日は月末にする（毎月 31 日は、2 月なら 2/28、閏年なら 2/29）", () => {
    assert.strictEqual(latestOccurrence({ type: "毎月", day: 31 }, 0, "2027-03-01"), "2027-02-28");
    assert.strictEqual(latestOccurrence({ type: "毎月", day: 31 }, 0, "2028-03-01"), "2028-02-29");
    assert.strictEqual(latestOccurrence({ type: "毎月", day: 31 }, 0, "2026-12-31"), "2026-12-31");
  });

  it("毎週は、その曜日の回（2026-11-29 は日曜）", () => {
    assert.strictEqual(latestOccurrence({ type: "毎週", weekday: "月" }, 0, "2026-11-29"), "2026-11-23");
    assert.strictEqual(latestOccurrence({ type: "毎週", weekday: "日" }, 0, "2026-11-29"), "2026-11-29");
  });

  it("毎日は今日の回、毎年はその月日の回（年をまたぐ）", () => {
    assert.strictEqual(latestOccurrence({ type: "毎日" }, 0, "2026-11-29"), "2026-11-29");
    assert.strictEqual(latestOccurrence({ type: "毎年", month: 12, day: 25 }, 0, "2026-11-29"), "2025-12-25");
    assert.strictEqual(latestOccurrence({ type: "毎年", month: 2, day: 29 }, 0, "2027-03-01"), "2027-02-28");
  });
});

describe("次の回（直近の回の次）", () => {
  it("毎月 1 日は、11/29 なら 12/1。作る日まで 2 日", () => {
    assert.deepStrictEqual(nextOccurrence({ type: "毎月", day: 1 }, 0, "2026-11-29"), { occurrence: "2026-12-01", daysUntilCreate: 2 });
  });

  it("前倒しがあれば、作る日までの日数も前倒しで数える", () => {
    assert.deepStrictEqual(nextOccurrence({ type: "毎月", day: 1 }, 3, "2026-11-27"), { occurrence: "2026-12-01", daysUntilCreate: 1 });
    assert.deepStrictEqual(nextOccurrence({ type: "毎月", day: 1 }, 3, "2026-11-28"), { occurrence: "2027-01-01", daysUntilCreate: 31 });
  });

  it("毎週は次のその曜日、年をまたいでも数える", () => {
    assert.deepStrictEqual(nextOccurrence({ type: "毎週", weekday: "月" }, 0, "2026-11-29"), { occurrence: "2026-11-30", daysUntilCreate: 1 });
    assert.deepStrictEqual(nextOccurrence({ type: "毎月", day: 15 }, 0, "2026-12-20"), { occurrence: "2027-01-15", daysUntilCreate: 26 });
  });
});

describe("今、作るか（判断表）", () => {
  it("最後に作った回が直近の回より前なら作る回がある。同じか後なら・まだ回が来ていなければ作る回はない", () => {
    assert.strictEqual(shouldCreate({ last: "2026-11-01", latest: "2026-12-01" }), "作る回がある");
    assert.strictEqual(shouldCreate({ last: null, latest: "2026-12-07" }), "作る回がある");
    assert.strictEqual(shouldCreate({ last: "2026-12-01", latest: "2026-12-01" }), "作る回はない");
    assert.strictEqual(shouldCreate({ last: "2027-01-01", latest: "2026-12-01" }), "作る回はない");
    assert.strictEqual(shouldCreate({ last: null, latest: null }), "作る回はない");
  });
});

describe("予告を出すか（判断表）", () => {
  it("毎月・毎年は作る日の 7 日前から、毎週は前日だけ、毎日は出さない。次の回をもう作っていたら出さない", () => {
    assert.strictEqual(previewOf({ type: "毎月", daysUntilCreate: 5, alreadyCreated: false }), "出す");
    assert.strictEqual(previewOf({ type: "毎月", daysUntilCreate: 10, alreadyCreated: false }), "出さない");
    assert.strictEqual(previewOf({ type: "毎月", daysUntilCreate: 5, alreadyCreated: true }), "出さない");
    assert.strictEqual(previewOf({ type: "毎週", daysUntilCreate: 1, alreadyCreated: false }), "出す");
    assert.strictEqual(previewOf({ type: "毎週", daysUntilCreate: 3, alreadyCreated: false }), "出さない");
    assert.strictEqual(previewOf({ type: "毎日", daysUntilCreate: 1, alreadyCreated: false }), "出さない");
    assert.strictEqual(previewOf({ type: "毎年", daysUntilCreate: 7, alreadyCreated: false }), "出す");
  });
});

describe("回の見せ方", () => {
  it("毎月は「12 月分」、毎週は「12/7 の週」、毎日は「12/7」、毎年は「2026 年分」", () => {
    assert.strictEqual(occurrenceLabel({ type: "毎月", day: 1 }, "2026-12-01"), "12 月分");
    assert.strictEqual(occurrenceLabel({ type: "毎週", weekday: "月" }, "2026-12-07"), "12/7 の週");
    assert.strictEqual(occurrenceLabel({ type: "毎日" }, "2026-12-07"), "12/7");
    assert.strictEqual(occurrenceLabel({ type: "毎年", month: 12, day: 25 }, "2026-12-25"), "2026 年分");
  });
});
