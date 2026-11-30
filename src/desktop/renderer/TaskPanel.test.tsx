// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach } from "vitest";
import type { TaskView } from "../shared/api.js";
import { type PanelCommand, TaskPanel } from "./TaskPanel.js";

afterEach(cleanup);

const task: TaskView = {
  id: "t1",
  number: 12,
  title: "ログインを直す",
  brief: null,
  status: "やること",
  completion: "未定",
  closure: null,
  due: null,
  mark: "なし",
  priority: { status: "未判定", level: null, reason: null },
  facts: [
    { id: "s0", source: "github", title: "ログインできない", url: null, lines: ["種類: Issue"], present: true },
    { id: "s1", source: "github", title: "Fix login", url: null, lines: ["種類: PullRequest"], present: true },
  ],
  plan: null,
  effects: [],
  agentRuns: [],
  recurringDraft: null,
  history: [],
  createdAt: "2026-11-28T09:00:00.000Z",
};

describe("TaskPanel の見出し", () => {
  it("Task の番号を出す", () => {
    render(<TaskPanel task={task} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);
    screen.getByText("#12");
  });
});

describe("TaskPanel の事実", () => {
  it("事実ごとに、この Task から外せる（task.spec の detachFact）", () => {
    const sent: PanelCommand[] = [];
    render(<TaskPanel task={task} problem={null} others={[]} onClose={() => {}} onCommand={(command) => sent.push(command)} />);
    const fact = screen.getByText("Fix login").closest("li")!;
    fireEvent.click(within(fact as HTMLElement).getByRole("button", { name: "この Task から外す" }));
    assert.deepStrictEqual(sent, [{ _tag: "DetachFact", sourceItemId: "s1" }]);
  });

  it("事実の題から、元の項目を開ける", () => {
    const linked = { ...task, facts: [{ id: "s1", source: "github", title: "Fix login", url: "https://github.com/acme/app/pull/42", lines: [], present: true }] };
    render(<TaskPanel task={linked} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);
    assert.strictEqual(screen.getByRole("link", { name: "Fix login" }).getAttribute("href"), "https://github.com/acme/app/pull/42");
  });
});

describe("TaskPanel の履歴", () => {
  it("1 件ずつ、時刻・誰が・何が起きたかの 3 つに分けて並べる（何が起きたかを広い列に入れる）", () => {
    const withHistory: TaskView = { ...task, history: [{ kind: "変わった", by: "AI", occurredAt: "2026-11-28T10:00:00.000Z", changes: [{ field: "優先度", before: "10 日以内", after: "今日中", target: null }], cause: null }] };
    render(<TaskPanel task={withHistory} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);
    const entry = screen.getByText("優先度: 10 日以内 → 今日中").closest("li")!;
    const cells = [...entry.children].map((cell) => cell.textContent?.trim());
    assert.deepStrictEqual(cells.slice(1), ["AI", "優先度: 10 日以内 → 今日中"]);
    assert.match(cells[0] ?? "", /11\/28/);
  });
});
