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
  processing: null,
  history: [],
  createdAt: "2026-11-28T09:00:00.000Z",
};

describe("TaskPanel の見出し", () => {
  it("Task の番号を出す", () => {
    render(<TaskPanel task={task} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);
    screen.getByText("#12");
  });
});

describe("TaskPanel の上部の印", () => {
  const badges = () => within(document.querySelector(".ui-detail-bar") as HTMLElement).queryAllByText(/AI 作業中|計画を考え中|振り分け中|下書きを作成中/).map((badge) => badge.textContent);
  const run = (status: TaskView["agentRuns"][number]["status"]) => ({ id: "r1", request: "調べる", status, trigger: "ユーザーが頼んだ" as const, actionItemId: null, result: null, stopReason: null, progress: [], createdAt: "2026-11-28T09:00:00.000Z" });

  it("アプリが考えていることを、上部に印で見せる", () => {
    render(<TaskPanel task={{ ...task, processing: "計画" }} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);
    assert.deepStrictEqual(badges(), ["計画を考え中"]);
  });

  it("AI が作業している（やっている・判断中）なら、AI 作業中を見せる（待ち行列はまだ始まっていないので見せない）", () => {
    const { rerender } = render(<TaskPanel task={{ ...task, processing: "計画", agentRuns: [run("判断中")] }} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);
    const working = badges();
    rerender(<TaskPanel task={{ ...task, agentRuns: [run("待ち行列")] }} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);
    assert.deepStrictEqual([working, badges()], [["AI 作業中"], []]);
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

describe("TaskPanel の Claude Code の答え", () => {
  const withAnswer = (result: string): TaskView => ({
    ...task,
    agentRuns: [{ id: "r1", request: "分岐を消して", status: "終わった", trigger: "ユーザーが頼んだ", actionItemId: null, result, stopReason: null, progress: [], createdAt: "2026-11-28T09:00:00.000Z" }],
  });

  it("答えを Markdown として、見出し・箇条書き・コードの形で表示する", () => {
    const { container } = render(<TaskPanel task={withAnswer("## わかったこと\n\n- `schoolbook_series.rb` を直す\n\n```ruby\nrevision = 2025\n```")} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);

    screen.getByRole("heading", { name: "わかったこと" });
    assert.strictEqual(container.querySelector("li code")?.textContent, "schoolbook_series.rb");
    assert.strictEqual(container.querySelector("pre code")?.textContent, "revision = 2025\n");
  });

  it("答えの中の HTML は要素にしない（PR の本文などから仕込まれた script を動かさない）", () => {
    const { container } = render(<TaskPanel task={withAnswer("<script>alert(1)</script><b>太字</b>")} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);

    assert.isNull(container.querySelector("script"));
    assert.isNull(container.querySelector("b"));
  });

  it("答えの中の画像は読み込まず、代わりの文字だけを出す（開いたことを外部に知られないため）", () => {
    const { container } = render(<TaskPanel task={withAnswer("![図](https://evil.example/track.png)")} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);

    assert.isNull(container.querySelector(".ui-markdown img"));
    assert.notInclude(container.innerHTML, "evil.example");
    screen.getByText("[画像: 図]");
  });

  it("答えの中のリンクは画面を移らず、新しいウィンドウとして開こうとする（開いてよいかは main が決める）", () => {
    render(<TaskPanel task={withAnswer("[PR](https://github.com/acme/app/pull/1)")} problem={null} others={[]} onClose={() => {}} onCommand={() => {}} />);

    const link = screen.getByRole("link", { name: "PR" });
    assert.strictEqual(link.getAttribute("target"), "_blank");
    assert.strictEqual(link.getAttribute("rel"), "noreferrer");
  });
});
