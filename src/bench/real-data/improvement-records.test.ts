import { describe, expect, it } from "vitest";
import { correctionsIn, latestDecisionInput, readImprovementLines } from "./improvement-records.js";

const input = (at: string, sourceItemId: string, tag: string) => JSON.stringify({ at, type: "decision-input", sourceItemId, pool: { k: JSON.stringify(tag) }, calls: [] });
const correction = (at: string) => JSON.stringify({ at, type: "correction", action: "事実を外した", sourceItemIds: ["s1"], taskId: "t1" });

describe("改善の記録を読む（ADR-0026）", () => {
  it("同じ事実の材料が何度もあれば、いちばん新しいものを使う", () => {
    const { entries } = readImprovementLines([[input("2026-11-29T00:00:00.000Z", "s1", "古い"), input("2026-11-29T00:00:00.000Z", "s2", "別")].join("\n"), input("2026-11-30T00:00:00.000Z", "s1", "新しい")]);
    expect(latestDecisionInput(entries, "s1")?.pool["k"]).toBe(JSON.stringify("新しい"));
    expect(latestDecisionInput(entries, "none")).toBeNull();
  });

  it("読めない行は飛ばし、その数を返す（空行は数えない）", () => {
    const { entries, unreadable } = readImprovementLines([`${correction("2026-11-30T00:00:00.000Z")}\n{壊れた\n\n{"type":"unknown"}\n`]);
    expect(entries.length).toBe(1);
    expect(unreadable).toBe(2);
  });

  it("ユーザーが直した記録を、古い順に返す", () => {
    const { entries } = readImprovementLines([correction("2026-11-30T00:00:00.000Z"), `${input("2026-11-29T00:00:00.000Z", "s1", "x")}\n${correction("2026-11-29T00:00:00.000Z")}`]);
    expect(correctionsIn(entries).map((c) => c.at)).toEqual(["2026-11-29T00:00:00.000Z", "2026-11-30T00:00:00.000Z"]);
  });
});
