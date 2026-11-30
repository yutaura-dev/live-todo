// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach } from "vitest";
import type { AiCommand, AiSettingsView, BoardCard, Command, InboxCommand, InboxView, LiveTodoApi, RecurringCommand, RecurringScreen, Reply, TaskView } from "../shared/api.js";
import { App } from "./App.js";
import { dueOfDate } from "./PlanView.js";

afterEach(cleanup);

const agentRunsOfT1: TaskView["agentRuns"] = [
  { id: "r1", request: "なぜ CI が落ちている？", status: "終わった", tools: "読むだけ", trigger: "ユーザーが頼んだ", actionItemId: null, result: "型エラーで落ちている", stopReason: null, progress: ["CI のログを読んでいる"], createdAt: "2026-11-28T09:00:00.000Z" },
  { id: "r2", request: "どのファイル？", status: "やっている", tools: "読むだけ", trigger: "ユーザーが頼んだ", actionItemId: null, result: null, stopReason: null, progress: ["src を探している"], createdAt: "2026-11-28T09:05:00.000Z" },
];

const view = (card: BoardCard): TaskView => ({
  id: card.id,
  title: card.title,
  brief: null,
  status: card.status,
  completion: "未定",
  closure: card.status === "終わった" ? { outcome: "done", reason: "自分で完了にした" } : null,
  due: null,
  mark: card.mark,
  priority: card.priority,
  facts: card.id === "t1" ? [{ id: "s1", source: "github", title: "Fix login", url: "https://github.com/acme/app/pull/42", lines: ["状態: 開いている"], present: true }] : [],
  plan: card.id === "t1" ? planRows : null,
  effects: card.status === "完了待ち" ? [
        { id: "ce1", title: "PR を merge する", target: "github://me@github.com/acme/app/pull/42", operation: "github.merge", checked: true, delivery: "まだ" },
        { id: "ce2", title: "README を直す PR を merge する", target: "github://me@github.com/acme/app/pull/7", operation: "github.merge", checked: true, delivery: "書き込めなかった" },
      ] : [],
  agentRuns: card.id === "t1" ? agentRunsOfT1 : [],
  recurringDraft: null,
  history: [{ kind: "できた", by: "ユーザー", occurredAt: "2026-11-28T09:00:00.000Z", changes: [], cause: "手で足した" }],
  createdAt: "2026-11-28T09:00:00.000Z",
});

const AZURE_ENDPOINT = "https://my-resource.openai.azure.com";
const platforms: { [use in keyof AiSettingsView["uses"]]: AiSettingsView["uses"][use]["platforms"] } = {
  decisions: [
    { id: "openai-decisions", label: "OpenAI", model: { label: "モデル", candidates: ["gpt-6-luna"] }, credential: { label: "OpenAI", keyStored: false, endpoint: null } },
    { id: "azure-openai", label: "Azure OpenAI", model: { label: "デプロイメント名", candidates: ["gpt-6-luna"] }, credential: { label: "Azure", keyStored: false, endpoint: { value: null } } },
  ],
  generation: [
    { id: "anthropic", label: "Anthropic", model: { label: "モデル", candidates: ["claude-sonnet-5-5", "claude-haiku-5-5"] }, credential: { label: "Anthropic", keyStored: false, endpoint: null } },
    { id: "openai", label: "OpenAI", model: { label: "モデル", candidates: ["gpt-5-mini"] }, credential: { label: "OpenAI", keyStored: true, endpoint: null } },
    { id: "azure-openai", label: "Azure OpenAI", model: { label: "デプロイメント名", candidates: [] }, credential: { label: "Azure", keyStored: true, endpoint: { value: AZURE_ENDPOINT } } },
  ],
  agent: [{ id: "claude-code", label: "Claude Code", model: null, credential: null }],
};
const settingsWith = (status: AiSettingsView["status"], problem: AiSettingsView["problem"] = null): AiSettingsView => ({
  status,
  problem,
  uses: {
    decisions: { selected: status === "初期設定中" ? null : { platform: "openai-decisions", model: "gpt-6-luna" }, platforms: platforms.decisions },
    generation: { selected: status === "初期設定中" ? null : { platform: "anthropic", model: "claude-sonnet-5-5" }, platforms: platforms.generation },
    agent: { selected: status === "初期設定中" ? null : { platform: "claude-code", model: null }, platforms: platforms.agent },
  },
});

const planRows: NonNullable<TaskView["plan"]> = [
  { kind: "item", id: "a1", title: "PR を読む", depth: 0, turn: "番が来ている", completes: false, how: "human", options: [], chosen: null, added: false, decision: null, condition: null, due: null },
  {
    kind: "decision",
    id: "a2",
    title: "merge するか",
    depth: 0,
    turn: "番待ち",
    completes: false,
    how: "decision",
    options: ["merge する", "調べる"],
    chosen: null,
    added: true,
    due: null,
    condition: null,
    decision: {
      kind: "選ぶ",
      howToCheck: null,
      compared: true,
      recommendation: { label: "調べる", reason: "型エラーが本番に出ると取り返しがつかないため" },
      options: [
        { label: "merge する", gains: [{ aspect: "期日", detail: "今日中にリリースできる" }], costs: [{ aspect: "確実さ", detail: "型エラーが本番で問題になるかもしれない" }], unclear: ["お金"], then: "このあと: merge する" },
        { label: "調べる", gains: [{ aspect: "確実さ", detail: "影響が分かってから決められる" }], costs: [{ aspect: "期日", detail: "1 日ほど遅れる" }], unclear: [], then: "選んでから考える: 原因を調べる" },
      ],
    },
  },
  { kind: "item", id: "a3", title: "PR を merge する", depth: 0, turn: "番が来ている", completes: true, how: "write", options: [], chosen: null, added: false, decision: null, condition: null, due: null },
  { kind: "item", id: "a4", title: "CI のログを読む", depth: 0, turn: "番待ち", completes: false, how: "claude", options: [], chosen: null, added: false, decision: null, condition: null, due: null },
];

const emptyInbox: InboxView = { proposals: [], undecided: [], accounts: [], writes: [], autonomy: [] };
const emptyRecurring: RecurringScreen = { rules: [], previews: [], pending: null };
const invoiceRule: RecurringScreen["rules"][number] = {
  id: "rt1",
  status: "使っている",
  title: "請求書を送る",
  note: "",
  steps: ["請求書を作る"],
  schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: 5 },
  scheduleText: "毎月 1 日",
  lastOccurrence: "11 月分",
  next: { occurrence: "2026-12-01", label: "12 月分", createOn: "2026-12-01" },
};

function fakeApi(
  cards: BoardCard[],
  reply?: (command: Command) => Reply<TaskView> | undefined,
  ai: { settings?: AiSettingsView; configure?: (command: AiCommand) => Reply<AiSettingsView> } = {},
  inbox: InboxView = emptyInbox,
  recurring: RecurringScreen = emptyRecurring,
) {
  const sent: Command[] = [];
  const recurringSent: RecurringCommand[] = [];
  const aiSent: AiCommand[] = [];
  const inboxSent: InboxCommand[] = [];
  const api: LiveTodoApi = {
    command: async (command) => {
      sent.push(command);
      const custom = reply?.(command);
      if (custom) return custom;
      const card = cards.find((c) => "id" in command && c.id === command.id) ?? cards[0]!;
      return { ok: true, value: view(card) };
    },
    board: async () => ({ ok: true, value: cards }),
    task: async (id) => ({ ok: true, value: view(cards.find((card) => card.id === id)!) }),
    onChanged: () => () => {},
    aiSettings: async () => ({ ok: true, value: ai.settings ?? settingsWith("使える") }),
    inbox: async () => ({ ok: true, value: inbox }),
    inboxCommand: async (command) => {
      inboxSent.push(command);
      return { ok: true, value: inbox };
    },
    recurring: async (command) => {
      if (command !== null) recurringSent.push(command);
      if (command?._tag === "PendingRecurring") return { ok: true, value: { ...recurring, pending: { occurrence: "2026-11-01", label: "11 月分" } } };
      return { ok: true, value: recurring };
    },
    configureAi: async (command) => {
      aiSent.push(command);
      return ai.configure?.(command) ?? { ok: true, value: ai.settings ?? settingsWith("使える") };
    },
  };
  return { api, sent, aiSent, inboxSent, recurringSent };
}

const cards: BoardCard[] = [
  { id: "t1", title: "請求書を送る", status: "やること", mark: "新着", due: "金曜まで", blocksOthers: false, priority: { status: "アプリが決めた", level: "3 日以内", reason: "期日まで 3 日" }, sources: [] },
  { id: "t2", title: "週報を書く", status: "終わった", mark: "なし", due: null, blocksOthers: false, priority: { status: "決めるのをやめた", level: null, reason: null }, sources: [] },
];

const openKanban = async () => fireEvent.click(await screen.findByRole("button", { name: "カンバン" }));

describe("見通し", () => {
  it("最初に見通しを出し、Task を優先度の段に並べる", async () => {
    render(<App api={fakeApi(cards).api} />);
    const band = await screen.findByRole("region", { name: /3 日以内/ });
    assert.isNotNull(within(band).getByRole("button", { name: /請求書を送る/ }));
  });

  it("ラベル未定の Task は、その場で優先度を決められる", async () => {
    const undecided: BoardCard = { ...cards[0]!, priority: { status: "ラベル未定", level: null, reason: null } };
    const { api, sent } = fakeApi([undecided]);
    render(<App api={api} />);
    const group = await screen.findByRole("group", { name: "「請求書を送る」にいつまでに手を付けるか" });
    fireEvent.click(within(group).getByRole("button", { name: "今日中" }));
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "SetPriority", id: "t1", level: "今日中" }));
  });

  it("期日を過ぎた Task は、今すぐの段の上で見出しと理由を見せ、急いで着手する段を選べる", async () => {
    const overdue: BoardCard = { ...cards[0]!, priority: { status: "期日の確認待ち（過ぎた）", level: "今すぐ", reason: "期日を過ぎている" } };
    const { api, sent } = fakeApi([overdue]);
    render(<App api={api} />);
    const band = await screen.findByRole("region", { name: "期日" });
    assert.isNotNull(within(band).getByText(/期日を過ぎています/));
    const group = within(band).getByRole("group", { name: "「請求書を送る」をどうするか" });
    fireEvent.click(within(group).getByRole("button", { name: "今日中に着手" }));
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "Hurry", id: "t1", level: "今日中" }));
  });

  it("期日の確認待ちで「期日を直す」を押すと、Task を開く（期日は詳細で直す）", async () => {
    const atRisk: BoardCard = { ...cards[0]!, priority: { status: "期日の確認待ち（過ぎそう）", level: "今すぐ", reason: "期日まで 1 日で、手間が 2 日" } };
    const { api, sent } = fakeApi([atRisk]);
    render(<App api={api} />);
    const group = await screen.findByRole("group", { name: "「請求書を送る」をどうするか" });
    fireEvent.click(within(group).getByRole("button", { name: "期日を直す" }));
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "ViewTask", id: "t1" }));
  });
});

describe("カンバン", () => {
  it("Task を列（Todo・完了待ち・完了）に分けて並べ、まだ見ていない Task に新着の印を付ける", async () => {
    render(<App api={fakeApi(cards).api} />);
    await openKanban();
    const todo = await screen.findByRole("region", { name: /Todo/ });
    assert.include(within(todo).getByText("請求書を送る").closest("li")?.textContent ?? "", "新着");
    assert.isNotNull(within(screen.getByRole("region", { name: /^完了\s*\d+$/ })).queryByText("週報を書く"));
  });

  it("「Task を足す」で題を書いて足すと、手で足した Task として送る", async () => {
    const { api, sent } = fakeApi(cards);
    render(<App api={api} />);
    await openKanban();
    fireEvent.click(await screen.findByRole("button", { name: "Task を足す" }));
    fireEvent.change(screen.getByLabelText("何をするか"), { target: { value: "  歯医者を予約する " } });
    fireEvent.click(screen.getByRole("button", { name: "足す" }));
    await waitFor(() => assert.deepStrictEqual(sent, [{ _tag: "CreateTask", title: "歯医者を予約する", brief: null }]));
  });

  it("題が空のままでは足せない", async () => {
    const { api, sent } = fakeApi(cards);
    render(<App api={api} />);
    await openKanban();
    fireEvent.click(await screen.findByRole("button", { name: "Task を足す" }));
    assert.isTrue((screen.getByRole("button", { name: "足す" }) as HTMLButtonElement).disabled);
    assert.deepStrictEqual(sent, []);
  });
});

describe("Task の詳細", () => {
  it("カードを開くと、見たことを送り、右に詳細を出す", async () => {
    const { api, sent } = fakeApi(cards);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    const panel = await screen.findByRole("complementary", { name: "Task の詳細" });
    assert.isNotNull(within(panel).getByRole("heading", { name: "請求書を送る" }));
    assert.deepStrictEqual(sent[0], { _tag: "ViewTask", id: "t1" });
  });

  it("やることの Task は「完了にする」で終えられる", async () => {
    const { api, sent } = fakeApi(cards);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    fireEvent.click(await screen.findByRole("button", { name: "完了にする" }));
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "CompleteTask", id: "t1" }));
  });

  it("終わった Task には「やり直す」を出し、「完了にする」は出さない", async () => {
    render(<App api={fakeApi(cards).api} />);
    await openKanban();
    fireEvent.click(await screen.findByRole("button", { name: /週報を書く/ }));
    await screen.findByRole("button", { name: "やり直す" });
    assert.isNull(screen.queryByRole("button", { name: "完了にする" }));
  });

  it("断られたら、その理由を見せる", async () => {
    const { api } = fakeApi(cards, (command) => (command._tag === "CompleteTask" ? { ok: false, reason: "やること のときだけ" } : undefined));
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    fireEvent.click(await screen.findByRole("button", { name: "完了にする" }));
    assert.isNotNull(await screen.findByText("やること のときだけ"));
  });

  it("優先度を選ぶと、ユーザーが決めた優先度として送る", async () => {
    const { api, sent } = fakeApi(cards);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    const panel = await screen.findByRole("complementary", { name: "Task の詳細" });
    fireEvent.click(within(within(panel).getByRole("group", { name: "いつまでに手を付けるか" })).getByRole("button", { name: "今すぐ" }));
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "SetPriority", id: "t1", level: "今すぐ" }));
  });

  it("期日を入れると、その日の終わりまでを期日として送る", async () => {
    const { api, sent } = fakeApi(cards);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    fireEvent.change(await screen.findByLabelText("期日"), { target: { value: "2026-12-04" } });
    await waitFor(() => assert.strictEqual(sent.at(-1)?._tag, "SetDue"));
    const due = (sent.at(-1) as Extract<Command, { _tag: "SetDue" }>).due;
    assert.deepStrictEqual({ text: due?.text, precision: due?.precision }, { text: "12 月 4 日まで", precision: "日" });
  });
});
describe("AI 設定", () => {
  it("3 つとも設定するまでは、設定の画面だけを出し、ほかの画面には移れない", async () => {
    render(<App api={fakeApi(cards, undefined, { settings: settingsWith("初期設定中") }).api} />);
    assert.isNotNull(await screen.findByText("AI の 3 つの使い道をすべて設定して確かめるまで、アプリは使えません"));
    assert.isTrue((screen.getByRole("button", { name: "見通し" }) as HTMLButtonElement).disabled);
  });

  it("プラットフォームを選んで「確かめて使う」を押すと、その使い道を確かめるよう送る（Agent はモデルも認証情報も聞かない）", async () => {
    const { api, aiSent } = fakeApi(cards, undefined, { settings: settingsWith("初期設定中") });
    render(<App api={api} />);
    fireEvent.change(await screen.findByLabelText("Agent のプラットフォーム"), { target: { value: "claude-code" } });
    const agent = within(screen.getByRole("listitem", { name: "Agent" }));
    assert.isNull(agent.queryByRole("combobox", { name: /モデル/ }));
    assert.isNull(agent.queryByLabelText(/API キー/));
    fireEvent.click(agent.getByRole("button", { name: "確かめて使う" }));
    await waitFor(() => assert.deepStrictEqual(aiSent, [{ _tag: "ConfigureAi", use: "agent", platform: "claude-code" }]));
  });

  it("プラットフォームを選んだら、モデルの候補を出し、候補にない名前も入れられる", async () => {
    const { api, aiSent } = fakeApi(cards, undefined, { settings: settingsWith("初期設定中") });
    render(<App api={api} />);
    fireEvent.change(await screen.findByLabelText("Generation のプラットフォーム"), { target: { value: "anthropic" } });
    const model = screen.getByLabelText("Generation のモデル") as HTMLInputElement;
    assert.strictEqual(model.value, "claude-sonnet-5-5");
    const candidates = [...(model.list?.options ?? [])].map((option) => option.value);
    assert.deepStrictEqual(candidates, ["claude-sonnet-5-5", "claude-haiku-5-5"]);
    fireEvent.change(model, { target: { value: "claude-custom-1" } });
    fireEvent.change(screen.getByLabelText("Anthropic の API キー"), { target: { value: "sk-ant" } });
    fireEvent.click(within(screen.getByRole("listitem", { name: "Generation" })).getByRole("button", { name: "確かめて使う" }));
    await waitFor(() => assert.deepStrictEqual(aiSent, [{ _tag: "ConfigureAi", use: "generation", platform: "anthropic", model: "claude-custom-1", apiKey: "sk-ant" }]));
  });

  it("モデルを空にしたら、確かめられない", async () => {
    render(<App api={fakeApi(cards, undefined, { settings: settingsWith("初期設定中") }).api} />);
    fireEvent.change(await screen.findByLabelText("Generation のプラットフォーム"), { target: { value: "openai" } });
    fireEvent.change(screen.getByLabelText("Generation のモデル"), { target: { value: " " } });
    assert.isTrue((within(screen.getByRole("listitem", { name: "Generation" })).getByRole("button", { name: "確かめて使う" }) as HTMLButtonElement).disabled);
  });

  it("Azure を選んだら、デプロイメント名と、Azure のエンドポイントと API キーを入れてもらう", async () => {
    const { api, aiSent } = fakeApi(cards, undefined, { settings: settingsWith("初期設定中") });
    render(<App api={api} />);
    fireEvent.change(await screen.findByLabelText("Decisions のプラットフォーム"), { target: { value: "azure-openai" } });
    const decisions = within(screen.getByRole("listitem", { name: "Decisions" }));
    assert.strictEqual((decisions.getByLabelText("Decisions のデプロイメント名") as HTMLInputElement).value, "gpt-6-luna");
    const check = decisions.getByRole("button", { name: "確かめて使う" }) as HTMLButtonElement;
    fireEvent.change(decisions.getByLabelText("Azure の API キー"), { target: { value: "az-key" } });
    assert.isTrue(check.disabled);
    fireEvent.change(decisions.getByLabelText("Azure のエンドポイント"), { target: { value: AZURE_ENDPOINT } });
    fireEvent.click(check);
    await waitFor(() =>
      assert.deepStrictEqual(aiSent, [{ _tag: "ConfigureAi", use: "decisions", platform: "azure-openai", model: "gpt-6-luna", apiKey: "az-key", endpoint: AZURE_ENDPOINT }]),
    );
  });

  it("預かっている Azure のエンドポイントは見せ、変えなければ送らずに預かっているもので確かめる", async () => {
    const { api, aiSent } = fakeApi(cards, undefined, { settings: settingsWith("初期設定中") });
    render(<App api={api} />);
    fireEvent.change(await screen.findByLabelText("Generation のプラットフォーム"), { target: { value: "azure-openai" } });
    const generation = within(screen.getByRole("listitem", { name: "Generation" }));
    assert.strictEqual((generation.getByLabelText("Azure のエンドポイント") as HTMLInputElement).value, AZURE_ENDPOINT);
    fireEvent.change(generation.getByLabelText("Generation のデプロイメント名"), { target: { value: "my-gpt" } });
    fireEvent.click(generation.getByRole("button", { name: "確かめて使う" }));
    await waitFor(() => assert.deepStrictEqual(aiSent, [{ _tag: "ConfigureAi", use: "generation", platform: "azure-openai", model: "my-gpt" }]));
  });

  it("選んだプラットフォームのキーをまだ預かっていなければ、その場でキーを入れてもらい、入れたキーを添えて確かめる", async () => {
    const { api, aiSent } = fakeApi(cards, undefined, { settings: settingsWith("初期設定中") });
    render(<App api={api} />);
    fireEvent.change(await screen.findByLabelText("Decisions のプラットフォーム"), { target: { value: "openai-decisions" } });
    const input = screen.getByLabelText("OpenAI の API キー") as HTMLInputElement;
    assert.deepStrictEqual([input.type, input.autocomplete], ["password", "off"]);
    const check = within(screen.getByRole("listitem", { name: "Decisions" })).getByRole("button", { name: "確かめて使う" }) as HTMLButtonElement;
    assert.isTrue(check.disabled);
    fireEvent.change(input, { target: { value: "sk-entered" } });
    fireEvent.click(check);
    await waitFor(() => assert.deepStrictEqual(aiSent, [{ _tag: "ConfigureAi", use: "decisions", platform: "openai-decisions", model: "gpt-6-luna", apiKey: "sk-entered" }]));
    await waitFor(() => assert.strictEqual((screen.getByLabelText("OpenAI の API キー") as HTMLInputElement).value, ""));
  });

  it("同じつなぎ先のキーを預かっていれば聞き直さず、置き換えるときだけ入れてもらう", async () => {
    const { api, aiSent } = fakeApi(cards, undefined, { settings: settingsWith("初期設定中") });
    render(<App api={api} />);
    fireEvent.change(await screen.findByLabelText("Generation のプラットフォーム"), { target: { value: "openai" } });
    assert.isNotNull(screen.getByText(/OpenAI の API キーは預かっています/));
    fireEvent.click(within(screen.getByRole("listitem", { name: "Generation" })).getByRole("button", { name: "確かめて使う" }));
    await waitFor(() => assert.deepStrictEqual(aiSent, [{ _tag: "ConfigureAi", use: "generation", platform: "openai", model: "gpt-5-mini" }]));
  });

  it("API キーは .env.local に書かせず、キーチェーンで預かることを案内する", async () => {
    render(<App api={fakeApi(cards, undefined, { settings: settingsWith("初期設定中") }).api} />);
    assert.isNotNull(await screen.findByText(/キーチェーンで暗号化して預かります/));
    assert.isNull(screen.queryByText(/\.env\.local/));
    assert.isNull(screen.queryByText(/LIVE_TODO_SECRET_/));
  });

  it("確かめて通らなければ、何をすればよいかを見せる", async () => {
    const { api } = fakeApi(cards, undefined, {
      settings: settingsWith("初期設定中"),
      configure: () => ({ ok: false, reason: "認証が通りません。API キーを確かめてください" }),
    });
    render(<App api={api} />);
    fireEvent.change(await screen.findByLabelText("Decisions のプラットフォーム"), { target: { value: "openai-decisions" } });
    fireEvent.change(screen.getByLabelText("OpenAI の API キー"), { target: { value: "sk-wrong" } });
    fireEvent.click(within(screen.getByRole("listitem", { name: "Decisions" })).getByRole("button", { name: "確かめて使う" }));
    assert.isNotNull(await screen.findByText("認証が通りません。API キーを確かめてください"));
  });

  it("認証が通らなくなったら、どの使い道かを見せて、直すまでほかの画面には移れない", async () => {
    render(<App api={fakeApi(cards, undefined, { settings: settingsWith("使えない", { use: "Decisions", reason: "API キーが切れた" }) }).api} />);
    assert.isNotNull(await screen.findByText("Decisions の認証が通りません（API キーが切れた）"));
    assert.isTrue((screen.getByRole("button", { name: "カンバン" }) as HTMLButtonElement).disabled);
  });

  it("使っているあいだに認証が通らなくなったと知らされたら、再起動しなくても設定の画面だけにする", async () => {
    const fake = fakeApi(cards);
    let notify = () => {};
    let settings = settingsWith("使える");
    render(<App api={{ ...fake.api, onChanged: (listener) => ((notify = listener), () => {}), aiSettings: async () => ({ ok: true, value: settings }) }} />);
    assert.isFalse(((await screen.findByRole("button", { name: "カンバン" })) as HTMLButtonElement).disabled);
    settings = settingsWith("使えない", { use: "Decisions", reason: "API キーが切れた" });
    notify();
    assert.isNotNull(await screen.findByText("Decisions の認証が通りません（API キーが切れた）"));
    assert.isTrue((screen.getByRole("button", { name: "カンバン" }) as HTMLButtonElement).disabled);
  });
});
const fact = { id: "s1", source: "github", title: "Fix login", url: "https://github.com/acme/app/pull/42", lines: ["状態: 開いている"], present: true };
const inboxWith: InboxView = {
  proposals: [
    { id: "p1", status: "提案中", kind: "新しい Task", title: "PR #42 をレビューする", brief: "レビューを頼まれた", targetTaskId: null, targetTitle: null, facts: [fact], createdAt: "2026-11-28T00:00:00.000Z" },
    { id: "p2", status: "見送った", kind: "既存の Task に足す", title: "CI を直す", brief: "x", targetTaskId: "t1", targetTitle: "請求書を送る", facts: [fact], createdAt: "2026-11-28T00:00:00.000Z" },
  ],
  undecided: [{ ...fact, id: "s2", title: "週次の連絡" }],
  accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つないでいる", problem: null, secret: "預かっている" }],
  writes: [],
  autonomy: [],
};

describe("提案", () => {
  it("左のレールに、決めることの件数（提案中の提案と、決められなかった事実）を出す", async () => {
    render(<App api={fakeApi(cards, undefined, {}, inboxWith).api} />);
    assert.isNotNull(await screen.findByRole("button", { name: /提案\s*2 件/ }));
  });

  it("提案を受け入れる・見送るを送る", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inboxWith);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /提案/ }));
    const card = (await screen.findByRole("heading", { name: "PR #42 をレビューする" })).closest("article")!;
    fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "Task にする" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "AcceptProposal", id: "p1" }]));
    fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "見送る" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent.at(-1), { _tag: "DeclineProposal", id: "p1" }));
  });

  it("AI が決められなかった事実を、新しい Task にするか、対象外にするか選べる", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inboxWith);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /提案/ }));
    const item = (await screen.findByText("週次の連絡")).closest("li")!;
    fireEvent.click(within(item as HTMLElement).getByRole("button", { name: "対象外にする" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "RouteFact", id: "s2", to: { _tag: "Ignore" } }]));
  });
});

describe("アカウント", () => {
  it("GitHub のアカウントを足すときは、トークンを画面で入れてもらい、添えて足してつなぐを送る", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, emptyInbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    fireEvent.change(await screen.findByLabelText("名前（英小文字・数字・ハイフン）"), { target: { value: "work" } });
    fireEvent.change(screen.getByLabelText("画面に出す名前"), { target: { value: "会社の GitHub" } });
    const token = screen.getByLabelText("トークン（Personal access token）") as HTMLInputElement;
    assert.deepStrictEqual([token.type, token.autocomplete], ["password", "off"]);
    assert.isNull(screen.queryByText(/LIVE_TODO_SECRET_|\.env\.local/));
    assert.isTrue((screen.getByRole("button", { name: "足してつなぐ" }) as HTMLButtonElement).disabled);
    fireEvent.change(token, { target: { value: "ghp_entered" } });
    fireEvent.click(screen.getByRole("button", { name: "足してつなぐ" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "AddGitHubAccount", key: "work", label: "会社の GitHub", token: "ghp_entered" }]));
    await waitFor(() => assert.strictEqual((screen.getByLabelText("トークン（Personal access token）") as HTMLInputElement).value, ""));
  });

  it("つなぎ直しが要るアカウントは、新しいトークンを入れてつなぎ直せる", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つなぎ直しが要る", problem: "トークンが切れた", secret: "預かっている" }] };
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    const token = (await screen.findByLabelText("会社の GitHub の新しいトークン")) as HTMLInputElement;
    assert.deepStrictEqual([token.type, token.autocomplete], ["password", "off"]);
    fireEvent.change(token, { target: { value: "ghp_new" } });
    fireEvent.click(screen.getByRole("button", { name: "つなぎ直す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "github-work", token: "ghp_new" }]));
  });

  it("つなぎ直しが要るアカウントは、入れ直さなければ預かっているもので確かめてからつなぎ直せる", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つなぎ直しが要る", problem: "トークンが切れた", secret: "預かっている" }] };
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    fireEvent.click(await screen.findByRole("button", { name: "つなぎ直す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "github-work" }]));
  });

  it("つないでいるのに取り込みを止めているアカウントは、止めていることと、再開のしかたを出す", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "止めている" }] }] };
    const { api } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    assert.isNotNull(await screen.findByText(/取り込みを止めています。範囲や権限を直してから、つなぎ直すと続きから取り込みます/));
  });

  it("間違いとして取り込みを止めたアカウントは、つないでいるままつなぎ直せる", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "止めている" }] }] };
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    fireEvent.click(await screen.findByRole("button", { name: "つなぎ直す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "github-work" }]));
  });

  it("sync.spec の判断表「取り込めないことを知らせるか」で知らせるときは、どの画面でも左のレールに取り込めていない印を出す", async () => {
    const failing: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "待っている", failure: { reason: "ネットワーク", failures: 3 } }] }] };
    render(<App api={fakeApi(cards, undefined, {}, failing).api} />);
    assert.match((await screen.findByRole("alert")).textContent ?? "", /取り込めていません/);
  });

  it("左のレールの取り込めていない印には、どのアカウントが、なぜ取り込めていないかを出す（設定を開かなくても、どこを直せばよいか分かるように）", async () => {
    const failing: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "待っている", failure: { reason: "ネットワーク", failures: 3 } }] }] };
    render(<App api={fakeApi(cards, undefined, {}, failing).api} />);
    assert.match((await screen.findByRole("alert")).textContent ?? "", /会社の GitHub.*ネットワーク/);
  });

  it("つなぎ直しが要るアカウントがあるときも、左のレールに取り込めていない印を出す", async () => {
    const expired: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つなぎ直しが要る", problem: "トークンが切れた", secret: "預かっている" }] };
    render(<App api={fakeApi(cards, undefined, {}, expired).api} />);
    assert.match((await screen.findByRole("alert")).textContent ?? "", /取り込めていません/);
  });

  it("取り込めているあいだは、取り込めていない印を出さない", async () => {
    render(<App api={fakeApi(cards).api} />);
    await screen.findByText("請求書を送る");
    assert.isNull(screen.queryByRole("alert"));
  });

  it("続けて取り込めていないアカウントは、理由と続いた回数を出す", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "待っている", failure: { reason: "ネットワーク", failures: 3 } }] }] };
    const { api } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    assert.isNotNull(await screen.findByText(/3 回続けて取り込めていません（ネットワーク）/));
  });

  it("一度にたくさん消えたアカウントは、反映するか、間違いとして止めるかを選べる", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "ユーザー待ち" }] }] };
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    assert.isNotNull(await screen.findByText(/一度にたくさん消えました/));
    fireEvent.click(screen.getByRole("button", { name: "消えたことにする" }));
    fireEvent.click(screen.getByRole("button", { name: "間違いなので止める" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ConfirmRemoval", id: "github-work" }, { _tag: "RejectRemoval", id: "github-work" }]));
  });

  describe("種類が 2 つ以上ある Slack は、取り込みの記録が種類ごとなので、どの種類のことかを出す（sync.spec: アカウント×種類ごとに 1 つ）", () => {
    const slackWith = (inbox: Partial<{ status: string; failure: { reason: string; failures: number } }>, saved: Partial<{ status: string }> = {}): InboxView => ({
      ...emptyInbox,
      accounts: [
        {
          id: "slack-acme",
          label: "会社の Slack",
          origin: "slack://acme.slack.com",
          status: "つないでいる",
          problem: null,
          secret: "預かっている",
          syncs: [
            { id: "slack-acme", stream: "To-do・Saved", status: "待っている", ...saved },
            { id: "slack-acme/メンション・DM・返信", stream: "メンション・DM・返信", status: "待っている", ...inbox },
          ],
        },
      ],
    });

    it("続けて取り込めていない種類だけを、理由と回数つきで出す", async () => {
      render(<App api={fakeApi(cards, undefined, {}, slackWith({ failure: { reason: "回数の上限", failures: 3 } })).api} />);
      fireEvent.click(await screen.findByRole("button", { name: "設定" }));
      assert.isNotNull(await screen.findByText(/「メンション・DM・返信」を 3 回続けて取り込めていません（回数の上限）/));
      assert.isNull(screen.queryByText(/「To-do・Saved」を/));
    });

    it("To-do・Saved を取り込めていても、ほかの種類が知らせる状態なら、左のレールに取り込めていない印を出す", async () => {
      render(<App api={fakeApi(cards, undefined, {}, slackWith({ failure: { reason: "回数の上限", failures: 3 } })).api} />);
      assert.match((await screen.findByRole("alert")).textContent ?? "", /取り込めていません/);
    });

    it("一度にたくさん消えた種類は、その種類の取り込みを指して、反映するか止めるかを選べる", async () => {
      const { api, inboxSent } = fakeApi(cards, undefined, {}, slackWith({}, { status: "ユーザー待ち" }));
      render(<App api={api} />);
      fireEvent.click(await screen.findByRole("button", { name: "設定" }));
      assert.isNotNull(await screen.findByText(/「To-do・Saved」で一度にたくさん消えました/));
      fireEvent.click(screen.getByRole("button", { name: "消えたことにする" }));
      await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ConfirmRemoval", id: "slack-acme" }]));
    });

    it("止めている種類があれば、どの種類かを出して、つないでいるままつなぎ直せる", async () => {
      const { api, inboxSent } = fakeApi(cards, undefined, {}, slackWith({ status: "止めている" }));
      render(<App api={api} />);
      fireEvent.click(await screen.findByRole("button", { name: "設定" }));
      assert.isNotNull(await screen.findByText(/「メンション・DM・返信」の取り込みを止めています/));
      fireEvent.click(screen.getByRole("button", { name: "つなぎ直す" }));
      await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "slack-acme" }]));
    });
  });

  it("Gmail のアカウントは、gws でログインしておくよう案内して、足してつなぐを送る（トークンの名前は出さない）", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, emptyInbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    fireEvent.change(await screen.findByLabelText("種類"), { target: { value: "gmail" } });
    fireEvent.change(screen.getByLabelText("名前（英小文字・数字・ハイフン）"), { target: { value: "private" } });
    assert.isNotNull(screen.getByText(/gws auth login/));
    assert.isNull(screen.queryByText(/LIVE_TODO_SECRET_GITHUB_/));
    fireEvent.click(screen.getByRole("button", { name: "足してつなぐ" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "AddGmailAccount", key: "private", label: "private" }]));
  });

  it("Slack のアカウントは、セッションのトークンと Cookie を画面で入れてもらい、ワークスペースと User-Agent を添えて足してつなぐを送る", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, emptyInbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    fireEvent.change(await screen.findByLabelText("種類"), { target: { value: "slack" } });
    fireEvent.change(screen.getByLabelText("名前（英小文字・数字・ハイフン）"), { target: { value: "acme" } });
    fireEvent.change(screen.getByLabelText("ワークスペースのドメイン"), { target: { value: "acme.slack.com" } });
    fireEvent.change(screen.getByLabelText("セッションを取ったブラウザの User-Agent"), { target: { value: "Mozilla/5.0" } });
    const token = screen.getByLabelText("セッションのトークン（xoxc-）") as HTMLInputElement;
    const cookie = screen.getByLabelText("セッションの Cookie（d。xoxd-）") as HTMLInputElement;
    assert.deepStrictEqual([token.type, token.autocomplete, cookie.type, cookie.autocomplete], ["password", "off", "password", "off"]);
    assert.isNull(screen.queryByText(/LIVE_TODO_SECRET_|\.env\.local/));
    assert.isNotNull(screen.getByText(/会社のワークスペースなら、管理者に確かめてから使ってください/));
    fireEvent.change(token, { target: { value: "xoxc-1" } });
    fireEvent.change(cookie, { target: { value: "xoxd-1" } });
    fireEvent.click(screen.getByRole("button", { name: "足してつなぐ" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "AddSlackAccount", key: "acme", label: "acme", workspace: "acme.slack.com", userAgent: "Mozilla/5.0", token: "xoxc-1", cookie: "xoxd-1" }]));
  });

  it("Slack を足すときは、To-do・Saved に加えて、メンション・DM・自分が書いたスレッドへの返信も読むことを伝える", async () => {
    const { api } = fakeApi(cards, undefined, {}, emptyInbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    fireEvent.change(await screen.findByLabelText("種類"), { target: { value: "slack" } });
    assert.isNotNull(screen.getByText(/To-do・Saved.*メンション・DM・自分が書いたスレッドへの返信/));
  });

  it("Slack のセッションが切れたら、新しいセッションのトークンと Cookie を入れてつなぎ直すよう案内する", async () => {
    const expired = { id: "slack-acme", label: "会社の Slack", origin: "slack://acme.slack.com", status: "つなぎ直しが要る", problem: "セッションが切れた", secret: "預かっている" } as const;
    const { api, inboxSent } = fakeApi(cards, undefined, {}, { ...emptyInbox, accounts: [expired] });
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    assert.isNotNull(await screen.findByText(/セッションが切れた。ブラウザの新しいセッション（トークンと Cookie）を入れて、つなぎ直してください/));
    fireEvent.change(screen.getByLabelText("会社の Slack の新しいセッションのトークン（xoxc-）"), { target: { value: "xoxc-2" } });
    fireEvent.change(screen.getByLabelText("会社の Slack の新しいセッションの Cookie（d。xoxd-）"), { target: { value: "xoxd-2" } });
    fireEvent.click(screen.getByRole("button", { name: "つなぎ直す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "slack-acme", token: "xoxc-2", cookie: "xoxd-2" }]));
  });
});
describe("計画", () => {
  const openFirst = async (api: LiveTodoApi) => {
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    return screen.findByRole("region", { name: "計画" });
  };

  it("番が来ている Action Item だけに「済んだ」を出し、押すと済ませるよう送る", async () => {
    const { api, sent } = fakeApi(cards);
    const plan = await openFirst(api);
    const buttons = within(plan).getAllByRole("button", { name: "済んだ" });
    assert.strictEqual(buttons.length, 1);
    fireEvent.click(buttons[0]!);
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "PlanAction", id: "t1", action: { _tag: "CompleteItem", itemId: "a1" } }));
  });

  it("まだの Action Item の期日を計画の行で直すと、その日の終わりまでを期日として送る（期日の確認待ちから開いた詳細でも直せる）", async () => {
    const { api, sent } = fakeApi(cards);
    const plan = await openFirst(api);
    fireEvent.change(within(plan).getByLabelText("「PR を読む」の期日"), { target: { value: "2026-12-04" } });
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "PlanAction", id: "t1", action: { _tag: "SetItemDue", itemId: "a1", due: dueOfDate("2026-12-04") } }));
  });

  it("期日のある Action Item は、期日を消すと期日なしとして送る", async () => {
    const datedRows = planRows.map((row) => (row.id === "a1" ? { ...row, due: dueOfDate("2026-12-04") } : row));
    const fake = fakeApi(cards, (command) => (command._tag === "ViewTask" ? { ok: true, value: { ...view(cards[0]!), plan: datedRows } } : undefined));
    const plan = await openFirst(fake.api);
    const input = within(plan).getByLabelText("「PR を読む」の期日") as HTMLInputElement;
    assert.strictEqual(input.value, "2026-12-04");
    fireEvent.change(input, { target: { value: "" } });
    await waitFor(() => assert.deepStrictEqual(fake.sent.at(-1), { _tag: "PlanAction", id: "t1", action: { _tag: "SetItemDue", itemId: "a1", due: null } }));
  });

  it("済んだ Action Item には、期日を直す入力を出さない", async () => {
    const doneRows = planRows.map((row) => (row.id === "a1" ? { ...row, turn: "済んだ" as const } : row));
    const fake = fakeApi(cards, (command) => (command._tag === "ViewTask" ? { ok: true, value: { ...view(cards[0]!), plan: doneRows } } : undefined));
    const plan = await openFirst(fake.api);
    assert.isNull(within(plan).queryByLabelText("「PR を読む」の期日"));
  });

  it("選んだあとの分かれ道は、ほかの選択肢を押すと選び直すよう送る", async () => {
    const chosenRows = planRows.map((row) => (row.id === "a2" ? { ...row, turn: "済んだ" as const, chosen: 0 } : row));
    const fake = fakeApi(cards, (command) => (command._tag === "ViewTask" ? { ok: true, value: { ...view(cards[0]!), plan: chosenRows } } : undefined));
    const plan = await openFirst(fake.api);
    fireEvent.click(within(plan).getByRole("button", { name: "調べる" }));
    await waitFor(() => assert.isNotNull(within(plan).getByText(/選び直すと/)));
    fireEvent.click(within(plan).getByRole("button", { name: "「調べる」に選び直す" }));
    await waitFor(() => assert.deepStrictEqual(fake.sent.at(-1), { _tag: "PlanAction", id: "t1", action: { _tag: "RechooseOption", itemId: "a2", option: 1 } }));
  });

  it("番待ちの分かれ道は、選択肢を見せるが選べない", async () => {
    const plan = await openFirst(fakeApi(cards).api);
    assert.isTrue((within(plan).getByRole("button", { name: "merge する" }) as HTMLButtonElement).disabled);
  });

  it("選ぶ分かれ道は、選択肢ごとの得るもの・失うもの・判断できなかった観点と、AI のおすすめを見せる", async () => {
    const plan = await openFirst(fakeApi(cards).api);
    const merge = within(plan).getByRole("list", { name: "「merge する」を選ぶと" });
    assert.isNotNull(within(merge).getByText("今日中にリリースできる"));
    assert.isNotNull(within(merge).getByText("型エラーが本番で問題になるかもしれない"));
    assert.isNotNull(within(plan).getByText("判断できなかった観点: お金"));
    assert.isNotNull(within(plan).getByText("型エラーが本番に出ると取り返しがつかないため"));
    assert.isNotNull(within(plan).getByText("選んでから考える: 原因を調べる"));
  });

  it("確かめる分かれ道は、おすすめの代わりに確かめ方を見せる", async () => {
    const checkRows = planRows.map((row) =>
      row.kind === "decision" ? { ...row, decision: { kind: "確かめる" as const, howToCheck: "PR の CI の結果を見る", compared: true, recommendation: null, options: row.decision!.options.map((o) => ({ ...o, gains: [], costs: [], unclear: [] })) } } : row,
    );
    const plan = await openFirst(fakeApi(cards, (command) => (command._tag === "ViewTask" ? { ok: true, value: { ...view(cards[0]!), plan: checkRows } } : undefined)).api);
    assert.isNotNull(within(plan).getByText("PR の CI の結果を見る"));
    assert.isNull(within(plan).queryByText("AI のおすすめ"));
  });

  const withDecision = (change: (decision: NonNullable<NonNullable<TaskView["plan"]>[number]["decision"]>) => NonNullable<TaskView["plan"]>[number]["decision"]) =>
    fakeApi(cards, (command) =>
      command._tag === "ViewTask" ? { ok: true, value: { ...view(cards[0]!), plan: planRows.map((row) => (row.kind === "decision" ? { ...row, decision: change(row.decision!) } : row)) } } : undefined,
    ).api;

  it("名前が同じ選択肢があっても、おすすめの印は 1 つにだけ付ける", async () => {
    const plan = await openFirst(withDecision((decision) => ({ ...decision, options: decision.options.map((option) => ({ ...option, label: "調べる" })) })));
    assert.strictEqual(within(plan).getAllByText("おすすめ").length, 1);
  });

  it("比べる材料を作る前に保存した分かれ道には、おすすめを決めきれなかったとは出さない", async () => {
    const plan = await openFirst(withDecision((decision) => ({ ...decision, compared: false, recommendation: null })));
    assert.isNull(within(plan).queryByText("AI はおすすめを決めきれませんでした"));
  });

  it("比べたうえで勧めなかった分かれ道には、おすすめを決めきれなかったと出す", async () => {
    const plan = await openFirst(withDecision((decision) => ({ ...decision, recommendation: null })));
    assert.isNotNull(within(plan).queryByText("AI はおすすめを決めきれませんでした"));
  });

  it("待つ条件の Action Item は、何を待っているかと、確かめた結果を見せる（押して済ませるボタンは出さない）", async () => {
    const waitRows: NonNullable<TaskView["plan"]> = [
      { kind: "item", id: "w1", title: "merge を待つ", depth: 0, turn: "番が来ている", completes: true, how: "condition", options: [], chosen: null, added: false, decision: null, condition: { label: "PR #42 が merge される", observed: "まだ" }, due: null },
      { kind: "item", id: "w2", title: "deploy を待つ", depth: 0, turn: "番待ち", completes: false, how: "condition", options: [], chosen: null, added: false, decision: null, condition: { label: "PR #7 が merge される", observed: "達成できない" }, due: null },
    ];
    const plan = await openFirst(fakeApi(cards, (command) => (command._tag === "ViewTask" ? { ok: true, value: { ...view(cards[0]!), plan: waitRows } } : undefined)).api);
    assert.isNotNull(within(plan).getByText("「PR #42 が merge される」のを見張っています"));
    assert.isNotNull(within(plan).getByText("「PR #7 が merge される」は、もう成り立ちそうにありません。確かめてください"));
    assert.isNull(within(plan).queryByRole("button", { name: "済んだ" }));
  });

  it("事実から足した Action Item には印を付ける", async () => {
    const plan = await openFirst(fakeApi(cards).api);
    assert.isNotNull(within(plan).getByText("事実から足した"));
  });

  it("計画を立て直すよう頼める", async () => {
    const { api, sent } = fakeApi(cards);
    const plan = await openFirst(api);
    fireEvent.click(within(plan).getByRole("button", { name: "計画を立て直す" }));
    await waitFor(() => assert.deepStrictEqual(sent.at(-1), { _tag: "RevisePlan", id: "t1" }));
  });
});

describe("承認", () => {
  const writesInbox: InboxView = {
    ...emptyInbox,
    writes: [
      { id: "w1", taskId: "t1", taskTitle: "請求書を送る", summary: "「axios を上げる」（acme/app#42）を squash で merge する", detail: null, stage: "承認待ち", failure: null, nextStep: null, sharedWith: [] },
      { id: "w2", taskId: "t1", taskTitle: "請求書を送る", summary: "「README」（acme/app#7）を squash で merge する", detail: null, stage: "失敗", failure: "merge する権限がありません", nextStep: "直したら、Task の計画からもう一度頼んでください", sharedWith: [] },
    ],
  };

  it("計画の書き込みの Action Item から、書き込みを頼める（すぐには書き込まない）", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, emptyInbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    const plan = await screen.findByRole("region", { name: "計画" });
    fireEvent.click(within(plan).getByRole("button", { name: "書き込みを頼む" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "RequestWrite", taskId: "t1", itemId: "a3" }]));
  });

  it("左のレールに承認を待つ書き込みと書き込めなかったものの件数を出し、中身を見せて承認・やめるを送る", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, writesInbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /承認\s*2 件/ }));
    const request = (await screen.findByText("「axios を上げる」（acme/app#42）を squash で merge する")).closest("article")!;
    fireEvent.click(within(request as HTMLElement).getByRole("button", { name: "承認して書き込む" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ApproveWrite", id: "w1" }]));
    fireEvent.click(within(request as HTMLElement).getByRole("button", { name: "やめる" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent.at(-1), { _tag: "CancelWrite", id: "w1" }));
  });

  it("push のように説明だけでは中身が分からない書き込みは、承認する前に差分を読める", async () => {
    const pushInbox: InboxView = { ...emptyInbox, writes: [{ id: "w3", taskId: "t1", taskTitle: "請求書を送る", summary: "直した commit c0ffee1 を push する", detail: "diff --git a/src/a.ts b/src/a.ts\n+fixed", stage: "承認待ち", failure: null, nextStep: null, sharedWith: [] }] };
    render(<App api={fakeApi(cards, undefined, {}, pushInbox).api} />);
    fireEvent.click(await screen.findByRole("button", { name: /承認/ }));
    const request = (await screen.findByText("直した commit c0ffee1 を push する")).closest("article")!;
    assert.include(request.textContent, "diff --git a/src/a.ts b/src/a.ts");
  });

  it("書き込む対象の事実をほかの開いている Task も持っていれば、承認する前にその Task を知らせる", async () => {
    const sharedInbox: InboxView = {
      ...emptyInbox,
      writes: [{ id: "w4", taskId: "t1", taskTitle: "請求書を送る", summary: "メールをアーカイブする", detail: null, stage: "承認待ち", failure: null, nextStep: null, sharedWith: [{ id: "t2", title: "リリースノートを書く" }, { id: "t5", title: "経費を精算する" }] }],
    };
    render(<App api={fakeApi(cards, undefined, {}, sharedInbox).api} />);
    fireEvent.click(await screen.findByRole("button", { name: /承認/ }));
    const request = (await screen.findByText("メールをアーカイブする")).closest("article")!;
    assert.include(request.textContent, "この事実は「リリースノートを書く」「経費を精算する」にも付いています");
  });

  it("書き込めなかったものは、理由を見せる", async () => {
    render(<App api={fakeApi(cards, undefined, {}, writesInbox).api} />);
    fireEvent.click(await screen.findByRole("button", { name: /承認/ }));
    assert.isNotNull(await screen.findByText("merge する権限がありません"));
  });
});

describe("完了待ち", () => {
  const waitingCards: BoardCard[] = [{ id: "t3", title: "PR を仕上げる", status: "完了待ち", mark: "なし", due: null, blocksOthers: false, priority: { status: "決めるのをやめた", level: null, reason: null }, sources: [] }];
  const openWaiting = async (api: LiveTodoApi) => {
    render(<App api={api} />);
    await openKanban();
    fireEvent.click(await screen.findByRole("button", { name: /PR を仕上げる/ }));
    return screen.findByRole("region", { name: "完了したときにすること" });
  };

  it("題名だけでなく、実際に書き込む先と操作を見せる", async () => {
    const list = await openWaiting(fakeApi(waitingCards).api);
    assert.isNotNull(within(list).getByText("github.merge: github://me@github.com/acme/app/pull/42"));
  });

  it("チェックリストの ☑ を外すと、外す操作を送る", async () => {
    const { api, inboxSent } = fakeApi(waitingCards);
    const list = await openWaiting(api);
    fireEvent.click(within(list).getByRole("checkbox", { name: /^PR を merge する/ }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "EffectAction", taskId: "t3", effectId: "ce1", action: "uncheck" }]));
  });

  it("完了のボタンを押すと、☑ が付いているものの書き込みを頼む（押したことが承認）", async () => {
    const { api, inboxSent } = fakeApi(waitingCards);
    const list = await openWaiting(api);
    fireEvent.click(within(list).getByRole("button", { name: "確かめて完了にする" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [
        {
          _tag: "ConfirmCompletion",
          taskId: "t3",
          shown: [
            { id: "ce1", checked: true, target: "github://me@github.com/acme/app/pull/42", operation: "github.merge" },
            { id: "ce2", checked: true, target: "github://me@github.com/acme/app/pull/7", operation: "github.merge" },
          ],
        },
      ]));
  });

  it("書き込めなかったものは、もう一度頼める", async () => {
    const { api, inboxSent } = fakeApi(waitingCards);
    const list = await openWaiting(api);
    fireEvent.click(within(list).getByRole("button", { name: "もう一度頼む" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "EffectAction", taskId: "t3", effectId: "ce2", action: "retry" }]));
  });
});

describe("自動でやってよい範囲", () => {
  it("操作ごとに、どの段まで自動でやるかを選ぶと、上限を決める操作を送る", async () => {
    const inbox: InboxView = { ...emptyInbox, autonomy: [{ operation: "github.merge", label: "PR を merge する", level: "外への書き込み（本番）", limit: null }] };
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    const select = await screen.findByLabelText("PR を merge する");
    assert.strictEqual((select as HTMLSelectElement).value, "");
    fireEvent.change(select, { target: { value: "外への書き込み（本番）" } });
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "SetOperationLimit", operation: "github.merge", limit: "外への書き込み（本番）" }]));
  });
});

describe("Claude Code に頼む", () => {
  const openTask = async () => {
    const fake = fakeApi(cards, undefined, {}, emptyInbox);
    render(<App api={fake.api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    return { ...fake, section: await screen.findByRole("region", { name: "Claude Code" }) };
  };

  it("Task について質問を頼める（空のままでは頼めない）", async () => {
    const { inboxSent, section } = await openTask();
    const ask = within(section).getByRole("button", { name: "聞く" }) as HTMLButtonElement;
    assert.isTrue(ask.disabled);
    fireEvent.change(within(section).getByRole("textbox", { name: "Claude Code に聞くこと" }), { target: { value: "なぜ CI が落ちている？" } });
    fireEvent.click(ask);
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "AskAgent", taskId: "t1", request: "なぜ CI が落ちている？" }]));
  });

  it("Task の事実の PR を直すよう頼める（直してほしいことが空のままでは頼めない）", async () => {
    const { inboxSent, section } = await openTask();
    const fix = within(section).getByRole("button", { name: "直してもらう" }) as HTMLButtonElement;
    assert.isTrue(fix.disabled);
    fireEvent.change(within(section).getByRole("textbox", { name: "「Fix login」で直してほしいこと" }), { target: { value: "型エラーを直す" } });
    fireEvent.click(fix);
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "FixPullRequest", taskId: "t1", factId: "s1", request: "型エラーを直す" }]));
  });

  it("頼んだ作業の答えと途中経過を見せ、やっている作業は止められる", async () => {
    const { inboxSent, section } = await openTask();
    assert.isNotNull(within(section).getByText("型エラーで落ちている"));
    const running = within(section).getByText("どのファイル？").closest("li")!;
    assert.isNotNull(within(running as HTMLElement).getByText("src を探している"));
    fireEvent.click(within(running as HTMLElement).getByRole("button", { name: "止める" }));
    assert.deepStrictEqual(inboxSent, []);
    assert.isNotNull(within(running as HTMLElement).getByText(/途中で終わります/));
    fireEvent.click(within(running as HTMLElement).getByRole("button", { name: "止めることにする" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "StopAgent", id: "r2" }]));
  });

  it("答えがあとから届いたら、開いている Task を読み直す", async () => {
    const fake = fakeApi(cards, undefined, {}, emptyInbox);
    let notify = () => {};
    let answered = false;
    const api: LiveTodoApi = {
      ...fake.api,
      onChanged: (listener) => ((notify = listener), () => {}),
      task: async (id) => {
        const base = view(cards.find((card) => card.id === id)!);
        return { ok: true, value: answered ? { ...base, brief: "CI は型エラーで落ちている" } : base };
      },
    };
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    await screen.findByRole("region", { name: "Claude Code" });
    answered = true;
    notify();
    assert.isNotNull(await screen.findByText("CI は型エラーで落ちている"));
  });

  it("計画の Claude Code の Action Item は、番が来る前でも頼める", async () => {
    const { inboxSent } = await openTask();
    const plan = await screen.findByRole("region", { name: "計画" });
    fireEvent.click(within(plan).getByRole("button", { name: "Claude Code に頼む" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "RequestAgent", taskId: "t1", itemId: "a4" }]));
  });
});

describe("定期の Task", () => {
  const openRecurring = async () => fireEvent.click(await screen.findByRole("button", { name: "定期" }));

  it("決まりを、決まり方と次の回つきで並べる", async () => {
    render(<App api={fakeApi(cards, undefined, {}, emptyInbox, { ...emptyRecurring, rules: [invoiceRule] }).api} />);
    await openRecurring();
    const item = (await screen.findByText("請求書を送る")).closest("li")!;
    assert.include(item.textContent ?? "", "毎月 1 日");
    assert.include(item.textContent ?? "", "次は 12 月分（12/1 に作る）");
  });

  it("決まりを足すと、直近の回を作るか聞き、選ばなければ見送って登録する", async () => {
    const { api, recurringSent } = fakeApi(cards);
    render(<App api={api} />);
    await openRecurring();
    fireEvent.click(await screen.findByRole("button", { name: "決まりを足す" }));
    fireEvent.change(screen.getByLabelText("タイトル"), { target: { value: "請求書を送る" } });
    fireEvent.change(screen.getByLabelText("手順（1 行に 1 つ）"), { target: { value: "請求書を作る\nメールで送る\n" } });
    fireEvent.change(screen.getByLabelText("期日（予定日の何日後。空ならなし）"), { target: { value: "5" } });
    assert.isNotNull(await screen.findByLabelText("直近の回（11 月分）も今すぐ作る"));
    fireEvent.click(screen.getByRole("button", { name: "登録する" }));
    await waitFor(() =>
      assert.deepStrictEqual(recurringSent.at(-1), {
        _tag: "DefineRecurring",
        input: { title: "請求書を送る", note: "", steps: ["請求書を作る", "メールで送る"], schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: 5 } },
        latest: "見送る",
      }),
    );
  });

  it("直近の回も今すぐ作るを選ぶと、作るで登録する", async () => {
    const { api, recurringSent } = fakeApi(cards);
    render(<App api={api} />);
    await openRecurring();
    fireEvent.click(await screen.findByRole("button", { name: "決まりを足す" }));
    fireEvent.change(screen.getByLabelText("タイトル"), { target: { value: "週報" } });
    fireEvent.change(screen.getByLabelText("決まり方"), { target: { value: "毎週" } });
    fireEvent.change(screen.getByLabelText("曜日"), { target: { value: "金" } });
    fireEvent.click(await screen.findByLabelText("直近の回（11 月分）も今すぐ作る"));
    fireEvent.click(screen.getByRole("button", { name: "登録する" }));
    await waitFor(() => {
      const last = recurringSent.at(-1);
      assert.deepStrictEqual(last?._tag === "DefineRecurring" ? [last.input.schedule.rule, last.latest] : last, [{ type: "毎週", weekday: "金" }, "作る"]);
    });
  });

  it("止める・消すは、決まりの口に送る（消すときは確かめる）", async () => {
    const { api, recurringSent } = fakeApi(cards, undefined, {}, emptyInbox, { ...emptyRecurring, rules: [invoiceRule] });
    render(<App api={api} />);
    await openRecurring();
    fireEvent.click(await screen.findByRole("button", { name: "止める" }));
    await waitFor(() => assert.deepStrictEqual(recurringSent.at(-1), { _tag: "PauseRecurring", id: "rt1" }));
    fireEvent.click(screen.getByRole("button", { name: "消す" }));
    fireEvent.click(await screen.findByRole("button", { name: "消すことにする" }));
    await waitFor(() => assert.deepStrictEqual(recurringSent.at(-1), { _tag: "RemoveRecurring", id: "rt1" }));
  });

  it("止めている決まりを直すときは、直近の回を今すぐ作るかを聞かない（止めている間は作らないため）", async () => {
    const { api, recurringSent } = fakeApi(cards, undefined, {}, emptyInbox, { ...emptyRecurring, rules: [{ ...invoiceRule, status: "止めている" }] });
    render(<App api={api} />);
    await openRecurring();
    fireEvent.click(await screen.findByRole("button", { name: "直す" }));
    const form = await screen.findByRole("form", { name: "決まりを直す" });
    await waitFor(() => assert.isTrue(recurringSent.some((command) => command._tag === "PendingRecurring")));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.isNull(within(form).queryByLabelText(/も今すぐ作る/));
  });

  it("カンバンの Todo に予告を出し、今すぐ作るで次の回を作る（予告は開けない）", async () => {
    const preview = { recurringTaskId: "rt1", title: "請求書を送る（12 月分）", createOn: "2026-12-01" };
    const { api, recurringSent } = fakeApi(cards, undefined, {}, emptyInbox, { ...emptyRecurring, rules: [invoiceRule], previews: [preview] });
    render(<App api={api} />);
    await openKanban();
    const todo = await screen.findByRole("region", { name: /Todo/ });
    const ghost = (await within(todo).findByText("請求書を送る（12 月分）")).closest("li")!;
    assert.include(ghost.textContent ?? "", "12/1 に作る予定");
    assert.isNull(within(ghost).queryByRole("button", { name: "請求書を送る（12 月分）" }));
    fireEvent.click(within(ghost).getByRole("button", { name: "今すぐ作る" }));
    await waitFor(() => assert.deepStrictEqual(recurringSent.at(-1), { _tag: "CreateRecurringNow", id: "rt1" }));
  });
});

describe("Task から定期の Task にする", () => {
  const draft = { title: "請求書を送る", schedule: { rule: { type: "毎月", day: 1 } as const, advanceDays: 0, dueAfterDays: 5 }, steps: ["請求書を作って送る"] };
  const openTask = async (withDraft: boolean) => {
    const fake = fakeApi(cards, (command) => (command._tag === "ViewTask" && withDraft ? { ok: true, value: { ...view(cards[0]!), recurringDraft: draft } } : undefined));
    render(<App api={fake.api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    return { ...fake, section: await screen.findByRole("region", { name: "定期の Task" }) };
  };

  it("「定期の Task にする」で、AI に決まりの下書きを頼む", async () => {
    const { recurringSent, section } = await openTask(false);
    fireEvent.click(within(section).getByRole("button", { name: "定期の Task にする" }));
    await waitFor(() => assert.deepStrictEqual(recurringSent.at(-1), { _tag: "DraftRecurringFromTask", taskId: "t1" }));
  });

  it("下書きがあれば、AI が書いた中身をフォームに入れて見せ、直して承認できる", async () => {
    const { recurringSent, section } = await openTask(true);
    assert.include(section.textContent ?? "", "AI が書いた下書きです");
    assert.strictEqual((within(section).getByLabelText("タイトル") as HTMLInputElement).value, "請求書を送る");
    assert.strictEqual((within(section).getByLabelText("手順（1 行に 1 つ）") as HTMLTextAreaElement).value, "請求書を作って送る");
    fireEvent.change(within(section).getByLabelText("メモ（作った Task の状況に載せる）"), { target: { value: "先方の経理へ" } });
    fireEvent.click(within(section).getByRole("button", { name: "この決まりで作る" }));
    await waitFor(() =>
      assert.deepStrictEqual(recurringSent.at(-1), {
        _tag: "ApproveRecurringDraft",
        taskId: "t1",
        input: { title: "請求書を送る", note: "先方の経理へ", steps: ["請求書を作って送る"], schedule: draft.schedule },
        latest: "見送る",
      }),
    );
  });

  it("下書きを待っているあいだは「定期の Task にする」を押せず、何度押しても 1 回だけ頼む", async () => {
    const fake = fakeApi(cards);
    let answer: () => void = () => {};
    const api: LiveTodoApi = {
      ...fake.api,
      recurring: (command) =>
        command?._tag === "DraftRecurringFromTask" ? new Promise((resolve) => (answer = () => resolve({ ok: true, value: emptyRecurring }))).then((reply) => (fake.recurringSent.push(command), reply as Reply<RecurringScreen>)) : fake.api.recurring(command),
    };
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    const section = await screen.findByRole("region", { name: "定期の Task" });
    const button = within(section).getByRole("button", { name: "定期の Task にする" }) as HTMLButtonElement;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => assert.isTrue(button.disabled));
    answer();
    await waitFor(() => assert.strictEqual(fake.recurringSent.filter((command) => command._tag === "DraftRecurringFromTask").length, 1));
  });

  it("下書きを待っているあいだに別の Task を開いたら、答えが返っても元の Task に戻さず、見たことも送らない", async () => {
    const fake = fakeApi(cards);
    let answer: () => void = () => {};
    const api: LiveTodoApi = {
      ...fake.api,
      recurring: (command) =>
        command?._tag === "DraftRecurringFromTask" ? new Promise((resolve) => (answer = () => resolve({ ok: true, value: emptyRecurring }))) : fake.api.recurring(command),
    };
    render(<App api={api} />);
    await openKanban();
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    fireEvent.click(within(await screen.findByRole("region", { name: "定期の Task" })).getByRole("button", { name: "定期の Task にする" }));
    fireEvent.click(await screen.findByRole("button", { name: /週報を書く/ }));
    await waitFor(() => assert.deepStrictEqual(fake.sent.at(-1), { _tag: "ViewTask", id: "t2" }));
    answer();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepStrictEqual(fake.sent.filter((command) => command._tag === "ViewTask").map((command) => ("id" in command ? command.id : null)), ["t1", "t2"]);
  });

  it("下書きを見送ると、決まりは作らない", async () => {
    const { recurringSent, section } = await openTask(true);
    fireEvent.click(within(section).getByRole("button", { name: "見送る" }));
    await waitFor(() => assert.deepStrictEqual(recurringSent.at(-1), { _tag: "DismissRecurringDraft", taskId: "t1" }));
  });
});

describe("Task を切り出す・まとめる", () => {
  const withOther = [...cards, { id: "t3", title: "経理をまとめる", status: "やること", mark: "なし", due: null, blocksOthers: false, priority: { status: "決めるのをやめた", level: null, reason: null }, sources: [] } as BoardCard];
  const openSection = async () => {
    const fake = fakeApi(withOther);
    render(<App api={fake.api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    return { ...fake, section: await screen.findByRole("region", { name: "分ける・まとめる" }) };
  };

  it("まだの項目を選び、題を付けて新しい Task に切り出せる（選ぶまで・題がないうちは押せない）", async () => {
    const { sent, section } = await openSection();
    const split = within(section).getByRole("button", { name: "切り出す" }) as HTMLButtonElement;
    assert.isTrue(split.disabled);
    fireEvent.click(within(section).getByRole("checkbox", { name: "PR を読む" }));
    fireEvent.change(within(section).getByRole("textbox", { name: "切り出す Task の題" }), { target: { value: "PR のレビューを頼む" } });
    fireEvent.click(split);
    await waitFor(() => assert.deepInclude(sent, { _tag: "SplitOut", id: "t1", itemIds: ["a1"], title: "PR のレビューを頼む" }));
  });

  it("別の Task を開き直すと、前の Task で選んだ項目と題は消え、「切り出す」は押せない", async () => {
    const fake = fakeApi(withOther, (command) => (command._tag === "ViewTask" && command.id === "t3" ? { ok: true, value: { ...view(withOther[2]!), plan: planRows } } : undefined));
    render(<App api={fake.api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    const first = await screen.findByRole("region", { name: "分ける・まとめる" });
    fireEvent.click(within(first).getByRole("checkbox", { name: "PR を読む" }));
    fireEvent.change(within(first).getByRole("textbox", { name: "切り出す Task の題" }), { target: { value: "PR のレビューを頼む" } });
    fireEvent.click(screen.getByRole("button", { name: /経理をまとめる/ }));
    const panel = await screen.findByRole("complementary", { name: "Task の詳細" });
    await within(panel).findByRole("heading", { name: "経理をまとめる" });
    const section = within(panel).getByRole("region", { name: "分ける・まとめる" });
    assert.isFalse((within(section).getByRole("checkbox", { name: "PR を読む" }) as HTMLInputElement).checked);
    assert.isTrue((within(section).getByRole("button", { name: "切り出す" }) as HTMLButtonElement).disabled);
  });

  it("まとめ先の履歴から、まとめた Task を開ける", async () => {
    const mergedNote = { kind: "変わった", by: "ユーザー", occurredAt: "2026-11-28T10:00:00.000Z", changes: [{ field: "計画", before: null, after: "「古い請求書」をまとめた", target: "t9" }], cause: null } as unknown as TaskView["history"][number];
    const fake = fakeApi(withOther, (command) => (command._tag === "ViewTask" && command.id === "t1" ? { ok: true, value: { ...view(withOther[0]!), history: [...view(withOther[0]!).history, mergedNote] } } : undefined));
    render(<App api={fake.api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    const panel = await screen.findByRole("complementary", { name: "Task の詳細" });
    fireEvent.click(await within(panel).findByRole("button", { name: "まとめた Task を開く" }));
    await waitFor(() => assert.deepStrictEqual(fake.sent.at(-1), { _tag: "ViewTask", id: "t9" }));
  });

  it("ほかのやることの Task を選んで、まとめられる", async () => {
    const { sent, section } = await openSection();
    fireEvent.change(within(section).getByRole("combobox", { name: "まとめ先" }), { target: { value: "t3" } });
    fireEvent.click(within(section).getByRole("button", { name: "まとめる" }));
    await waitFor(() => assert.deepInclude(sent, { _tag: "MergeInto", id: "t1", into: "t3" }));
  });
});
