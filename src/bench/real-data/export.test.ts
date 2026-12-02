import { assert, describe, it } from "@effect/vitest";
import { makeAnonymizer } from "./anonymize.js";
import { callIndexOf, caseFromDecisionInput, factCaseFrom } from "./export.js";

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

  it("同じ入力の形の別の問いを指したら、その問いのケースにする（アプリが出した答えは、元の問いの答えなので残さない）", () => {
    const made = caseFromDecisionInput(kept, { call: 0, id: "x-real-01", expected: "x", split: "dev", rationale: "x", benchmark: "routing.other-question" }, makeAnonymizer({ replace: [["#ops-room", "#ops"]], people: ["hanako-s"], self: [] }));
    assert.strictEqual(made.ok, true);
    if (!made.ok) return;
    assert.deepStrictEqual([made.value.benchmark, made.value.appAnswers], ["routing.other-question", null]);
  });

  it("置き換え漏れの固有名が残るなら、ケースにしない", () => {
    const made = caseFromDecisionInput(kept, { call: 0, id: "bel-real-91", expected: "紐づけない", split: "dev", rationale: "x" }, makeAnonymizer({ replace: [], people: [], self: [], sensitive: ["ops-room"] }));
    assert.deepStrictEqual(made, { ok: false, leaks: ["ops-room"] });
  });
});

describe("factCaseFrom（呼び出しに残った事実の材料から、事実だけを聞く問いのケースを作る）", () => {
  const extract = {
    ...kept,
    calls: [{ role: "Generation", purpose: "routing.extract-work", version: 4, fields: { fact: "f" }, answers: { output: { _tag: "Answered", probabilities: {} } }, output: null }],
  };

  it("事実の材料（識別子は落とす）に、あなたの名前の行を足して、指した問いのケースにする。足した行の名前も匿名化する", () => {
    const made = factCaseFrom(extract, { call: 0, as: "routing.fact-requests-work", youLines: ["あなたの Slack での名前: @hanako-s"], id: "req-real-01", expected: "事実として持つだけ", split: "dev", rationale: "cc" }, makeAnonymizer({ replace: [["#ops-room", "#ops"]], people: ["hanako-s"], self: [] }));
    assert.strictEqual(made.ok, true);
    if (!made.ok) return;
    assert.strictEqual(made.value.benchmark, "routing.fact-requests-work");
    assert.deepStrictEqual(made.value.case.input, { fact: { source: "slack", kind: "Slack の会話", title: "#ops: member-a", appLines: ["あなたの Slack での名前: @member-a"], external: [] } });
  });

  it("事実の材料を持たない呼び出しからは作らない", () => {
    const made = factCaseFrom({ ...kept, calls: [{ ...extract.calls[0]!, fields: {} }] }, { call: 0, as: "routing.fact-requests-work", youLines: [], id: "x", expected: "x", split: "dev", rationale: "x" }, makeAnonymizer({ replace: [], people: [], self: [] }));
    assert.deepStrictEqual(made, { ok: false, leaks: [] });
  });
});

describe("callIndexOf（どの呼び出しをケースにするか）", () => {
  it("Task の ID と問いで、その Task への呼び出しを探す", () => {
    assert.strictEqual(callIndexOf(kept, { purpose: "routing.fact-belongs-to-task", taskId: "t1" }), 0);
    assert.strictEqual(callIndexOf(kept, { purpose: "routing.fact-belongs-to-task", taskId: "t9" }), null);
  });
});
