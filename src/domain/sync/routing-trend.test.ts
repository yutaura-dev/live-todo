import { assert, describe, it } from "@effect/vitest";
import { shouldRecord, TREND_WINDOWS, trendPoints } from "./routing-trend.js";

const NOW = Date.UTC(2026, 11, 1, 9, 2, 0);
const sec = (n: number) => n * 1000;
const min = (n: number) => sec(n * 60);
const at = (msAgo: number, pending: number) => ({ at: NOW - msAgo, pending });

describe("振り分け待ちの数を記録するか（routing-backlog.value）", () => {
  it("まだ記録がなければ記録する", () => {
    assert.isTrue(shouldRecord(undefined, 10, NOW));
  });
  it("数が変わっても、前の記録から 5 秒たっていなければ記録しない（いちばん短い窓の点の間隔より細かくしない）", () => {
    assert.deepStrictEqual([shouldRecord(at(sec(4), 10), 9, NOW), shouldRecord(at(sec(5), 10), 9, NOW)], [false, true]);
  });
  it("数が変わらなければ、1 分に 1 回だけ記録する（横ばいのあいだも線を途切れさせない）", () => {
    assert.deepStrictEqual([shouldRecord(at(sec(59), 10), 10, NOW), shouldRecord(at(min(1), 10), 10, NOW)], [false, true]);
  });
});

describe("推移の点（sync.spec の判断表「推移の点の間隔」「推移の点の値」）", () => {
  it("点の数は 6 時間で 72、ほかの窓で 60（点の間隔は 5 分・1 分・15 秒・5 秒）", () => {
    assert.deepStrictEqual(
      TREND_WINDOWS.map((window) => trendPoints([], window, NOW).length),
      [72, 60, 60, 60],
    );
  });

  it("区間の中で数えていれば、区間の最後に数えた数にする", () => {
    const points = trendPoints([at(sec(40), 30), at(sec(20), 20), at(sec(10), 12)], "1 時間", NOW);
    assert.strictEqual(points.at(-1), 12);
  });

  it("数えていない区間は前の点と同じにする", () => {
    const points = trendPoints([at(sec(90), 30)], "15 分", NOW);
    assert.deepStrictEqual(points.slice(-3), [30, 30, 30]);
  });

  it("窓の中で一度も数える前の区間は点を出さない（0 件と取り違えないため）", () => {
    const points = trendPoints([at(min(10), 5), at(min(5), 5), at(sec(30), 5)], "1 時間", NOW);
    assert.deepStrictEqual([points[0], points.at(-11), points.at(-1)], [null, 5, 5]);
  });

  it("アプリを閉じていたあいだ（2 分より長く数えていない）は、閉じる前の数を引き延ばさない", () => {
    const points = trendPoints([at(min(50), 40), at(min(2), 20)], "1 時間", NOW);
    assert.deepStrictEqual([points.at(-50), points.at(-46), points.at(-30), points.at(-1)], [40, null, null, 20]);
  });
});
