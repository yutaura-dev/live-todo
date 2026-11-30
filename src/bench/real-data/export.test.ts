import { assert, describe, it } from "@effect/vitest";
import { makeAnonymizer } from "./anonymize.js";
import { callIndexOf, caseFromDecisionInput } from "./export.js";

const kept = {
  id: "s1",
  sourceItemId: "s1",
  at: "2026-11-30T00:00:00.000Z",
  pool: { f: JSON.stringify({ id: "s1", source: "slack", kind: "Slack の会話", title: "#ops-room: hanako-s", url: null, appLines: [], external: [] }), t1: JSON.stringify({ id: "t1", title: "PR 123456 をレビューする" }) },
  calls: [{ role: "Decisions", purpose: "routing.fact-belongs-to-task", version: 2, fields: { fact: "f", task: "t1" }, answers: { belongs: { _tag: "Answered", probabilities: { true: 0.55 } } }, output: null }],
};

describe("caseFromDecisionInput（手元に残した判定の材料から、ベンチマークのケースを作る）", () => {
  it("指した呼び出しの材料を匿名化して、その問いのケースにする（アプリが出した確率も残す）", () => {
    const made = caseFromDecisionInput(kept, { call: 0, id: "bel-real-90", expected: "紐づけない", split: "dev", rationale: "別の件" }, makeAnonymizer({ replace: [["#ops-room", "#ops"]], people: ["hanako-s"], self: [] }));
    assert.strictEqual(made.ok, true);
    if (!made.ok) return;
    assert.strictEqual(made.value.benchmark, "routing.fact-belongs-to-task");
    assert.deepStrictEqual(made.value.case.input, { fact: { id: "id-1", source: "slack", kind: "Slack の会話", title: "#ops: member-a", url: null, appLines: [], external: [] }, task: { id: "id-2", title: (made.value.case.input as { task: { title: string } }).task.title } });
    assert.notInclude(JSON.stringify(made.value.case.input), "123456");
    assert.deepStrictEqual([made.value.case.origin, made.value.case.expected, made.value.case.acceptable, made.value.appAnswers], ["実データ", "紐づけない", ["紐づけない"], { belongs: { _tag: "Answered", probabilities: { true: 0.55 } } }]);
  });

  it("置き換え漏れの固有名が残るなら、ケースにしない", () => {
    const made = caseFromDecisionInput(kept, { call: 0, id: "bel-real-91", expected: "紐づけない", split: "dev", rationale: "x" }, makeAnonymizer({ replace: [], people: [], self: [], sensitive: ["ops-room"] }));
    assert.deepStrictEqual(made, { ok: false, leaks: ["ops-room"] });
  });
});

describe("callIndexOf（どの呼び出しをケースにするか）", () => {
  it("Task の ID と問いで、その Task への呼び出しを探す", () => {
    assert.strictEqual(callIndexOf(kept, { purpose: "routing.fact-belongs-to-task", taskId: "t1" }), 0);
    assert.strictEqual(callIndexOf(kept, { purpose: "routing.fact-belongs-to-task", taskId: "t9" }), null);
  });
});
