// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach } from "vitest";
import { SyncStatusBody, syncCases } from "./SyncStatus.js";

afterEach(cleanup);

const flat = (n: number, value: number | null) => Array.from({ length: n }, () => value);
const trend = { "6 時間": flat(72, 3200), "1 時間": [...flat(30, null), ...flat(30, 3150)], "15 分": flat(60, 3130), "5 分": flat(60, 3120) };
const backlog = { ...syncCases["振り分けが溜まっている"], routingPending: 3120, routingTrend: trend };

describe("取り込みの様子の振り分け待ちの推移（sync.spec）", () => {
  it("振り分け待ちの右に推移の線を出し、初めは 1 時間の窓にする", () => {
    const view = render(<SyncStatusBody data={backlog} timeZone="Asia/Tokyo" />);
    const selected = view.getAllByRole("tab").filter((tab) => tab.getAttribute("aria-selected") === "true");
    assert.deepStrictEqual(
      [view.getAllByRole("tab").map((tab) => tab.textContent), selected.map((tab) => tab.textContent)],
      [["6 時間", "1 時間", "15 分", "5 分"], ["1 時間"]],
    );
    // 数えていない区間（null）は線を引かない
    assert.strictEqual(view.container.querySelector("polyline")?.getAttribute("points")?.split(" ").length, 30);
  });

  it("窓を押すと、その窓の線に替える", () => {
    const view = render(<SyncStatusBody data={backlog} timeZone="Asia/Tokyo" />);
    fireEvent.click(view.getByRole("tab", { name: "6 時間" }));
    assert.strictEqual(view.getByRole("tab", { name: "6 時間" }).getAttribute("aria-selected"), "true");
    assert.strictEqual(view.container.querySelector("polyline")?.getAttribute("points")?.split(" ").length, 72);
  });

  it("線の上下の数だけを書き、時刻や説明の文は書かない", () => {
    const view = render(<SyncStatusBody data={{ ...backlog, routingTrend: { ...trend, "1 時間": [3490, 3300, 3120] } }} timeZone="Asia/Tokyo" />);
    const figure = view.getByRole("img", { name: /振り分け待ちの推移/ }).closest("figure");
    assert.deepStrictEqual(figure?.textContent, "3,4903,120");
    assert.isNull(view.queryByText(/AI に届かないあいだは進みません/));
  });

  it("窓の中に振り分け待ちがなければ、推移を出さない", () => {
    const view = render(<SyncStatusBody data={{ ...syncCases["ふだん"], routingTrend: { "6 時間": flat(72, 0), "1 時間": flat(60, 0), "15 分": flat(60, 0), "5 分": flat(60, 0) } }} timeZone="Asia/Tokyo" />);
    assert.lengthOf(view.queryAllByRole("tab"), 0);
  });
});
