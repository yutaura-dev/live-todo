// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach } from "vitest";
import type { AiCommand, AiSettingsView, BoardCard, Command, InboxCommand, InboxView, LiveTodoApi, RecurringCommand, RecurringScreen, Reply, SyncRunView, SyncStatusView, SyncStreamView, TaskView } from "../shared/api.js";
import { App } from "./App.js";
import { dueOfDate } from "./PlanView.js";

afterEach(cleanup);

const agentRunsOfT1: TaskView["agentRuns"] = [
  { id: "r1", request: "なぜ CI が落ちている？", status: "終わった", trigger: "ユーザーが頼んだ", actionItemId: null, result: "型エラーで落ちている", stopReason: null, progress: ["CI のログを読んでいる"], createdAt: "2026-11-28T09:00:00.000Z" },
  { id: "r2", request: "どのファイル？", status: "やっている", trigger: "ユーザーが頼んだ", actionItemId: null, result: null, stopReason: null, progress: ["src を探している"], createdAt: "2026-11-28T09:05:00.000Z" },
];

const view = (card: BoardCard): TaskView => ({
  id: card.id,
  number: card.number,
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
  processing: card.processing,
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
  profile: "",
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

const emptySync: SyncStatusView = { now: new Date().toISOString(), routingPending: 0, routingTrend: { "6 時間": [], "1 時間": [], "15 分": [], "5 分": [] }, intervals: [], streams: [] };
const emptyInbox: InboxView = { proposals: [], undecided: [], accounts: [], writes: [], autonomy: [], sync: emptySync };
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const syncStream = (over: Partial<SyncStreamView> = {}): SyncStreamView => ({
  id: "github-work",
  accountLabel: "会社の GitHub",
  source: "github",
  stream: "通知",
  status: "待っている",
  lastSucceededAt: minutesFromNow(-1),
  nextRunAt: minutesFromNow(1),
  failures: 0,
  lastError: null,
  intervalMinutes: 1,
  accountProblem: null,
  pendingRemoved: null,
  ...over,
});
const withSync = (streams: SyncStreamView[], over: Partial<SyncStatusView> = {}): InboxView => ({ ...emptyInbox, sync: { ...emptySync, intervals: [{ source: "github", minutes: 1 }], streams, ...over } });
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
  runs: SyncRunView[] = [],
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
    syncRuns: async () => ({ ok: true, value: runs }),
    aiCosts: async () => ({ ok: false, reason: "テストでは費用を読まない" }),
    inboxCommand: async (command) => {
      inboxSent.push(command);
      return { ok: true, value: inbox };
    },
    recurring: async (command) => {
      if (command !== null) recurringSent.push(command);
      if (command?._tag === "PendingRecurring") return { ok: true, value: { ...recurring, pending: { occurrence: "2026-11-01", label: "11 月分" } } };
      return { ok: true, value: recurring };
    },
    account: async () => ({ ok: false, reason: "テストではつながない" }),
    configureAi: async (command) => {
      aiSent.push(command);
      return ai.configure?.(command) ?? { ok: true, value: ai.settings ?? settingsWith("使える") };
    },
  };
  return { api, sent, aiSent, inboxSent, recurringSent };
}

const cards: BoardCard[] = [
  { id: "t1", number: 1, title: "請求書を送る", status: "やること", mark: "新着", due: "金曜まで", blocksOthers: false, priority: { status: "アプリが決めた", level: "3 日以内", reason: "期日まで 3 日" }, sources: [], working: false, processing: null },
  { id: "t2", number: 2, title: "週報を書く", status: "終わった", mark: "なし", due: null, blocksOthers: false, priority: { status: "決めるのをやめた", level: null, reason: null }, sources: [], working: false, processing: null },
];

const openKanban = async () => fireEvent.click(await screen.findByRole("button", { name: "カンバン" }));

describe("見通し", () => {
  it("最初に見通しを出し、Task を優先度の段に並べる", async () => {
    render(<App api={fakeApi(cards).api} />);
    const band = await screen.findByRole("region", { name: /3 日以内/ });
    assert.isNotNull(within(band).getByRole("button", { name: /請求書を送る/ }));
  });

  it("アプリや AI が考えている Task の行に、何をしているかの印を付ける（AI の作業中なら、そちらを見せる）", async () => {
    const busy = [
      { ...cards[0]!, id: "a", title: "計画づくり", processing: "計画" as const },
      { ...cards[0]!, id: "b", title: "振り分け", processing: "振り分け" as const },
      { ...cards[0]!, id: "c", title: "両方", working: true, processing: "計画" as const },
      { ...cards[0]!, id: "d", title: "何もしていない" },
    ];
    render(<App api={fakeApi(busy).api} />);
    const band = await screen.findByRole("region", { name: /3 日以内/ });
    const badgeOf = (title: string) => within(within(band).getByText(title).closest("li")!).queryAllByText(/AI 作業中|計画を考え中|振り分け中/).map((badge) => badge.textContent);
    assert.deepStrictEqual([badgeOf("計画づくり"), badgeOf("振り分け"), badgeOf("両方"), badgeOf("何もしていない")], [["計画を考え中"], ["振り分け中"], ["AI 作業中"], []]);
  });

  it("カードに Task の番号を出す", async () => {
    render(<App api={fakeApi(cards).api} />);
    const band = await screen.findByRole("region", { name: /3 日以内/ });
    assert.include(within(band).getByRole("button", { name: /請求書を送る/ }).closest("li")?.textContent ?? "", "#1");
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

  it("カードに Task の番号を出す", async () => {
    render(<App api={fakeApi(cards).api} />);
    await openKanban();
    const todo = await screen.findByRole("region", { name: /Todo/ });
    assert.include(within(todo).getByText("請求書を送る").closest("li")?.textContent ?? "", "#1");
  });

  it("列の中は、見通しと同じ優先度の順に並べる（期日の確認待ち・ラベル未定・今すぐ … それより先でよい・まだ決めていないもの）", async () => {
    const card = (id: string, title: string, priority: BoardCard["priority"]): BoardCard => ({ ...cards[0]!, id, title, mark: "なし", priority });
    const shuffled = [
      card("a", "それより先でよい", { status: "アプリが決めた", level: "それより先でよい", reason: null }),
      card("b", "まだ決めていない", { status: "未判定", level: null, reason: null }),
      card("c", "今日中", { status: "アプリが決めた", level: "今日中", reason: null }),
      card("d", "ラベル未定", { status: "ラベル未定", level: null, reason: null }),
      card("e", "期日を過ぎた", { status: "期日の確認待ち（過ぎた）", level: "今すぐ", reason: null }),
      card("f", "今すぐ", { status: "ユーザーが決めた", level: "今すぐ", reason: null }),
    ];
    render(<App api={fakeApi(shuffled).api} />);
    await openKanban();
    const todo = await screen.findByRole("region", { name: /Todo/ });
    assert.deepStrictEqual(
      within(todo).getAllByRole("button").map((button) => button.textContent?.replace(/#\d+\s*/, "").trim()),
      ["期日を過ぎた", "ラベル未定", "今すぐ", "今日中", "それより先でよい", "まだ決めていない"],
    );
  });

  it("AI が作業している Task のカードに「AI 作業中」の印を付ける（していない Task には付けない）", async () => {
    render(<App api={fakeApi([{ ...cards[0]!, working: true }, { ...cards[0]!, id: "t3", title: "週報を書く", status: "やること", working: false }]).api} />);
    await openKanban();
    const todo = await screen.findByRole("region", { name: /Todo/ });
    assert.deepStrictEqual(
      ["請求書を送る", "週報を書く"].map((title) => (within(todo).getByText(title).closest("li")?.textContent ?? "").includes("AI 作業中")),
      [true, false],
    );
  });

  it("アプリが振り分け・計画づくりをしている Task のカードに、何をしているかの印を付ける（AI の作業中なら、そちらを見せる）", async () => {
    const busy = [
      { ...cards[0]!, id: "a", title: "計画づくり", processing: "計画" as const },
      { ...cards[0]!, id: "b", title: "振り分け", processing: "振り分け" as const },
      { ...cards[0]!, id: "c", title: "両方", working: true, processing: "計画" as const },
    ];
    render(<App api={fakeApi(busy).api} />);
    await openKanban();
    const todo = await screen.findByRole("region", { name: /Todo/ });
    const badgeOf = (title: string) => within(within(todo).getByText(title).closest("li")!).getAllByText(/AI 作業中|計画を考え中|振り分け中/).map((badge) => badge.textContent);
    assert.deepStrictEqual([badgeOf("計画づくり"), badgeOf("振り分け"), badgeOf("両方")], [["計画を考え中"], ["振り分け中"], ["AI 作業中"]]);
  });

  it("処理中の印は、動きのある点（pulse）を付けて見せる", async () => {
    render(<App api={fakeApi([{ ...cards[0]!, processing: "振り分け" as const }]).api} />);
    await openKanban();
    const todo = await screen.findByRole("region", { name: /Todo/ });
    const card = within(todo).getByText("請求書を送る").closest("li")!;
    assert.deepStrictEqual([card.querySelector(".ui-pill-pulse") !== null, card.classList.contains("ui-kcard--working")], [true, true]);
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
    assert.isNotNull(await screen.findByText("AI の 3 つの使い道をそろえると、アプリを使えます"));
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
    fireEvent.click(within(screen.getByRole("listitem", { name: "Generation" })).getByRole("button", { name: "確かめて保存する" }));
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
    const check = decisions.getByRole("button", { name: "確かめて保存する" }) as HTMLButtonElement;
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
    const check = within(screen.getByRole("listitem", { name: "Decisions" })).getByRole("button", { name: "確かめて保存する" }) as HTMLButtonElement;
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
    assert.isNotNull(screen.getByText("OpenAI の API キーは保存済み"));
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
    fireEvent.click(within(screen.getByRole("listitem", { name: "Decisions" })).getByRole("button", { name: "確かめて保存する" }));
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
  sync: emptySync,
  proposals: [
    { id: "p1", status: "提案中", kind: "新しい Task", title: "PR #42 をレビューする", brief: "レビューを頼まれた", work: null, targetTaskId: null, targetTitle: null, targetNumber: null, targetPlan: [], items: [], facts: [fact], createdAt: "2026-11-28T00:00:00.000Z" },
    { id: "p2", status: "見送った", kind: "既存の Task に足す", title: "CI を直す", brief: "x", work: null, targetTaskId: "t1", targetTitle: "請求書を送る", targetNumber: 1, targetPlan: [], items: [{ id: "p2", title: "CI を直す", detail: "" }], facts: [fact], createdAt: "2026-11-28T00:00:00.000Z" },
    {
      id: "p3",
      status: "提案中",
      kind: "既存の Task に足す",
      title: "PR #7 を approve する",
      brief: "approve を頼まれた",
      work: { title: "PR #7 を approve する", detail: "https://github.com/acme/admin/pull/7 を確かめて approve する" },
      targetTaskId: "t1",
      targetTitle: "請求書を送る",
      targetNumber: 12,
      targetPlan: [{ title: "金額を確かめる", status: "まだ", completes: false }, { title: "請求書を送る", status: "まだ", completes: true }],
      items: [
        { id: "p3", title: "PR #7 を approve する", detail: "https://github.com/acme/admin/pull/7 を確かめて approve する" },
        { id: "i2", title: "送り先を確かめ直す", detail: "" },
      ],
      facts: [fact],
      createdAt: "2026-11-28T00:00:00.000Z",
    },
  ],
  undecided: [{ ...fact, id: "s2", title: "週次の連絡" }],
  accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", who: "me@github.com", scopeText: "", repositories: null, canvas: null, status: "つないでいる", problem: null, secret: "預かっている" }],
  writes: [],
  autonomy: [],
};

describe("提案", () => {
  it("左のレールに、決めることの件数（提案中の提案と、決められなかった事実）を出す", async () => {
    render(<App api={fakeApi(cards, undefined, {}, inboxWith).api} />);
    assert.isNotNull(await screen.findByRole("button", { name: /提案\s*3 件/ }));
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

  it("提案を送っている間は、その提案のボタンを押せず「送っています」と見せ、何度押しても 1 回だけ送る", async () => {
    const fake = fakeApi(cards, undefined, {}, inboxWith);
    let answer: () => void = () => {};
    const api: LiveTodoApi = {
      ...fake.api,
      inboxCommand: (command) => (command._tag === "AcceptProposal" ? new Promise((resolve) => (answer = () => resolve({ ok: true, value: inboxWith }))).then((reply) => (fake.inboxSent.push(command), reply as Reply<InboxView>)) : fake.api.inboxCommand(command)),
    };
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /提案/ }));
    const card = (await screen.findByRole("heading", { name: "PR #42 をレビューする" })).closest("article") as HTMLElement;
    const accept = within(card).getByRole("button", { name: "Task にする" }) as HTMLButtonElement;
    fireEvent.click(accept);
    await waitFor(() => assert.isTrue(accept.disabled));
    fireEvent.click(accept);
    assert.isTrue((within(card).getByRole("button", { name: "見送る" }) as HTMLButtonElement).disabled);
    assert.isNotNull(within(card).getByText("送っています"));
    answer();
    await waitFor(() => assert.strictEqual(fake.inboxSent.filter((command) => command._tag === "AcceptProposal").length, 1));
    await waitFor(() => assert.isFalse(accept.disabled));
  });

  it("提案の作業の中身を見せ、中にあるリンクは押せる（開けるかは main が決める）", async () => {
    render(<App api={fakeApi(cards, undefined, {}, inboxWith).api} />);
    fireEvent.click(await screen.findByRole("button", { name: /提案/ }));
    const card = (await screen.findByRole("heading", { name: "「#12 請求書を送る」の計画に足す 2 項目" })).closest("article") as HTMLElement;
    assert.isNotNull(within(card).getByText(/を確かめて approve する/));
    assert.strictEqual(within(card).getByRole("link", { name: "https://github.com/acme/admin/pull/7" }).getAttribute("href"), "https://github.com/acme/admin/pull/7");
  });

  it("足す提案は、寄せ先の Task を開けて、その今の計画（まだの手順と完了条件）を見られる", async () => {
    render(<App api={fakeApi(cards, undefined, {}, inboxWith).api} />);
    fireEvent.click(await screen.findByRole("button", { name: /提案/ }));
    const card = (await screen.findByRole("heading", { name: "「#12 請求書を送る」の計画に足す 2 項目" })).closest("article") as HTMLElement;
    const plan = within(card).getByRole("list", { name: "「請求書を送る」の今の計画" });
    assert.deepStrictEqual(within(plan).getAllByRole("listitem").map((item) => item.textContent), ["金額を確かめる", "請求書を送る完了条件"]);
    fireEvent.click(within(card).getByRole("button", { name: "#12 請求書を送る を開く" }));
    assert.isNotNull(await screen.findByRole("heading", { level: 2, name: /請求書を送る/ }));
  });

  it("足す提案は、寄せ先ごとに 1 枚で見直し案の項目を並べ、項目ごとに外せる（ADR-0028）", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, inboxWith);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /提案/ }));
    const card = (await screen.findByRole("heading", { name: "「#12 請求書を送る」の計画に足す 2 項目" })).closest("article") as HTMLElement;
    const items = within(card).getByRole("list", { name: "計画に足す項目" });
    assert.deepStrictEqual(within(items).getAllByRole("listitem").map((item) => item.querySelector("strong")?.textContent), ["PR #7 を approve する", "送り先を確かめ直す"]);
    fireEvent.click(within(items).getByRole("button", { name: "「送り先を確かめ直す」を外す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "RemoveProposalItem", id: "p3", itemId: "i2" }]));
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
  it("つないでいるのに取り込みを止めているアカウントは、止めていることと、再開のしかたを出す", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", who: "me@github.com", scopeText: "", repositories: null, canvas: null, status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "止めている" }] }] };
    const { api } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    assert.isNotNull(await screen.findByText(/取り込みを止めています。範囲や権限を直してから、つなぎ直すと続きから取り込みます/));
  });

  it("sync.spec の判断表「取り込めないことを知らせるか」で知らせるときは、どの画面でも左のレールに取り込めていない印を出す", async () => {
    const failing = withSync([syncStream({ failures: 3, lastError: "ネットワーク" })]);
    render(<App api={fakeApi(cards, undefined, {}, failing).api} />);
    assert.match((await screen.findByRole("alert")).textContent ?? "", /取り込めていません/);
  });

  it("左のレールの取り込めていない印には、どのアカウントが、なぜ取り込めていないかを出す（設定を開かなくても、どこを直せばよいか分かるように）", async () => {
    const failing = withSync([syncStream({ failures: 3, lastError: "ネットワーク" })]);
    render(<App api={fakeApi(cards, undefined, {}, failing).api} />);
    assert.match((await screen.findByRole("alert")).textContent ?? "", /会社の GitHub.*ネットワーク/);
  });

  it("つなぎ直しが要るアカウントがあるときも、左のレールに取り込めていない印を出す", async () => {
    const expired = withSync([syncStream({ status: "止めている", accountProblem: "トークンが切れた", lastError: "トークンが通らない" })]);
    render(<App api={fakeApi(cards, undefined, {}, expired).api} />);
    assert.match((await screen.findByRole("alert")).textContent ?? "", /取り込めていません/);
  });

  it("取り込めているあいだは、取り込めていない印を出さない", async () => {
    render(<App api={fakeApi(cards).api} />);
    await screen.findByText("請求書を送る");
    assert.isNull(screen.queryByRole("alert"));
  });

  it("続けて取り込めていないアカウントは、理由と続いた回数を出す", async () => {
    const inbox: InboxView = { ...emptyInbox, accounts: [{ id: "github-work", label: "会社の GitHub", origin: "github://me@github.com", who: "me@github.com", scopeText: "", repositories: null, canvas: null, status: "つないでいる", problem: null, secret: "預かっている", syncs: [{ id: "github-work", stream: "通知", status: "待っている", failure: { reason: "ネットワーク", failures: 3, code: null, recovers: "待てば直る" } }] }] };
    const { api } = fakeApi(cards, undefined, {}, inbox);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "設定" }));
    assert.isNotNull(await screen.findByText(/3 回続けて取り込めていません（ネットワーク）/));
  });

  describe("種類が 2 つ以上ある Slack は、取り込みの記録が種類ごとなので、どの種類のことかを出す（sync.spec: アカウント×種類ごとに 1 つ）", () => {
    const slackWith = (inbox: Partial<{ status: string; failure: { reason: string; failures: number; code: string | null; recovers: "待てば直る" | "直らないかもしれない" } }>, saved: Partial<{ status: string }> = {}): InboxView => ({
      ...emptyInbox,
      accounts: [
        {
          id: "slack-acme",
          label: "会社の Slack",
          origin: "slack://acme.slack.com",
          who: "acme.slack.com",
          scopeText: "To-do・Saved と、メンション・DM・返信",
          repositories: null,
          canvas: null,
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
      render(<App api={fakeApi(cards, undefined, {}, slackWith({ failure: { reason: "回数の上限", failures: 3, code: null, recovers: "待てば直る" } })).api} />);
      fireEvent.click(await screen.findByRole("button", { name: "設定" }));
      assert.isNotNull(await screen.findByText(/「メンション・DM・返信」を 3 回続けて取り込めていません（回数の上限）/));
      assert.isNull(screen.queryByText(/「To-do・Saved」を/));
    });

    it("To-do・Saved を取り込めていても、ほかの種類が知らせる状態なら、左のレールに取り込めていない印を、どの種類か付けて出す", async () => {
      const slack = (stream: string, over: Partial<SyncStreamView> = {}) => syncStream({ id: stream, accountLabel: "会社の Slack", source: "slack", stream, ...over });
      render(<App api={fakeApi(cards, undefined, {}, withSync([slack("To-do・Saved"), slack("メンション・DM・返信", { failures: 3, lastError: "回数の上限" })])).api} />);
      assert.match((await screen.findByRole("alert")).textContent ?? "", /会社の Slack の「メンション・DM・返信」を取り込めていません（回数の上限）/);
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
      fireEvent.click(within(screen.getByRole("dialog", { name: "会社の Slack をつなぎ直す" })).getByRole("button", { name: "確かめ直す" }));
      await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "slack-acme" }]));
    });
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

  it("番が来ている Claude Code の Action Item は、「Claude Code に任せる」「自分でやった」「やらない」の順に出し、期日の入力はそのあとに置く", async () => {
    const claudeRows = planRows.map((row) => (row.id === "a1" ? { ...row, how: "claude" as const } : row));
    const fake = fakeApi(cards, (command) => (command._tag === "ViewTask" ? { ok: true, value: { ...view(cards[0]!), plan: claudeRows } } : undefined));
    const plan = await openFirst(fake.api);
    const row = within(plan).getByText("PR を読む").closest("li")! as HTMLElement;
    const names = within(row).getAllByRole("button").map((button) => button.textContent?.trim());
    assert.deepStrictEqual(names, ["Claude Code に任せる", "自分でやった", "やらない"]);
    const due = within(row).getByLabelText("「PR を読む」の期日");
    assert.isTrue(Boolean(within(row).getByRole("button", { name: "やらない" }).compareDocumentPosition(due) & Node.DOCUMENT_POSITION_FOLLOWING));
    fireEvent.click(within(row).getByRole("button", { name: "自分でやった" }));
    await waitFor(() => assert.deepStrictEqual(fake.sent.at(-1), { _tag: "PlanAction", id: "t1", action: { _tag: "CompleteItem", itemId: "a1" } }));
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

  it("AI が計画を考えている間は、「計画を立て直す」を押せず、考えていると見せる（もう一度頼んで AI を二度呼ばないように）", async () => {
    const thinking = cards.map((card) => (card.id === "t1" ? { ...card, processing: "計画" as const } : card));
    const plan = await openFirst(fakeApi(thinking).api);
    assert.isTrue((within(plan).getByRole("button", { name: "計画を立て直す" }) as HTMLButtonElement).disabled);
    assert.isNotNull(within(plan).getByRole("status"));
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
  const waitingCards: BoardCard[] = [{ id: "t3", number: 3, title: "PR を仕上げる", status: "完了待ち", mark: "なし", due: null, blocksOthers: false, priority: { status: "決めるのをやめた", level: null, reason: null }, sources: [], working: false, processing: null }];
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

describe("Claude Code に頼む", () => {
  const openTask = async () => {
    const fake = fakeApi(cards, undefined, {}, emptyInbox);
    render(<App api={fake.api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    return { ...fake, section: await screen.findByRole("region", { name: "Claude Code" }) };
  };

  it("頼む入力は 1 つだけで、事実の PR の数だけ増えない", async () => {
    const { section } = await openTask();
    assert.strictEqual(within(section).getAllByRole("textbox").length, 1);
  });

  it("依頼は 1 つの欄から送り、やってよいことは選ばせない（調べる・直す・PR にするのどれでも同じ。ADR-0027）。空のままでは送れない", async () => {
    const { inboxSent, section } = await openTask();
    const send = within(section).getByRole("button", { name: "依頼する" }) as HTMLButtonElement;
    assert.isTrue(send.disabled);
    assert.deepStrictEqual(within(section).queryAllByRole("radio"), []);
    fireEvent.change(within(section).getByRole("textbox", { name: "Claude Code に依頼すること" }), { target: { value: "分岐を消して PR にして" } });
    fireEvent.click(send);
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "AskAgent", taskId: "t1", request: "分岐を消して PR にして" }]));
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
    fireEvent.click(within(plan).getByRole("button", { name: "Claude Code に任せる" }));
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

  it("AI が下書きを作っている Task では、「定期の Task にする」を押せず、書いていると見せる（後から作るので、応答が返ったあとも）", async () => {
    const drafting = cards.map((card) => (card.id === "t1" ? { ...card, processing: "下書き" as const } : card));
    render(<App api={fakeApi(drafting).api} />);
    fireEvent.click(await screen.findByRole("button", { name: /請求書を送る/ }));
    const section = await screen.findByRole("region", { name: "定期の Task" });
    assert.isTrue((within(section).getByRole("button", { name: "定期の Task にする" }) as HTMLButtonElement).disabled);
    assert.isNotNull(within(section).getByRole("status"));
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
  const withOther = [...cards, { id: "t3", number: 3, title: "経理をまとめる", status: "やること", mark: "なし", due: null, blocksOthers: false, priority: { status: "決めるのをやめた", level: null, reason: null }, sources: [], working: false, processing: null } as BoardCard];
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

describe("取り込みの様子（sync.spec）", () => {
  it("取り込めているときも、左のレールにすべて取り込めた時刻を出し、押すと取り込みの様子の画面を開く", async () => {
    render(<App api={fakeApi(cards, undefined, {}, withSync([syncStream()])).api} />);
    const rail = await screen.findByRole("button", { name: /^\d{1,2}:\d{2} に取り込みました$/ });
    fireEvent.click(rail);
    assert.isNotNull(await screen.findByRole("heading", { level: 1, name: "取り込みの様子" }));
  });

  it("振り分けを待っている事実があれば、左のレールに数を出す", async () => {
    render(<App api={fakeApi(cards, undefined, {}, withSync([syncStream()], { routingPending: 12 })).api} />);
    assert.isNotNull(await screen.findByText("振り分け待ち 12 件"));
  });

  it("予定を 10 分過ぎても取り込みが始まらなければ、左のレールに止まっているかもしれないと出す（判断表「止まっていないか」）", async () => {
    render(<App api={fakeApi(cards, undefined, {}, withSync([syncStream({ nextRunAt: minutesFromNow(-15) })])).api} />);
    assert.match((await screen.findByRole("alert")).textContent ?? "", /取り込みが止まっているかもしれません/);
  });

  it("一度に大量に消えて確かめているあいだも、左のレールで知らせ、取り込みの様子の画面で反映するか選べる", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, withSync([syncStream({ status: "ユーザー待ち", pendingRemoved: 182 })]));
    render(<App api={api} />);
    const alert = await screen.findByRole("alert");
    assert.match(alert.textContent ?? "", /一度に大量に消えました/);
    fireEvent.click(alert);
    fireEvent.click(await screen.findByRole("button", { name: "消えたことにする" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent.at(-1), { _tag: "ConfirmRemoval", id: "github-work" }));
  });

  it("取り込みの様子の画面で、Source ごとに取りに行く間隔を選べる", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, withSync([syncStream()]));
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /に取り込みました$/ }));
    fireEvent.change(await screen.findByLabelText("GitHub を取りに行く間隔"), { target: { value: "3" } });
    await waitFor(() => assert.deepStrictEqual(inboxSent.at(-1), { _tag: "SetSyncInterval", source: "github", minutes: 3 }));
  });

  it("取り込みの様子の画面は、取り込みの回の記録を時間の軸に並べる", async () => {
    const runs: SyncRunView[] = [{ at: minutesFromNow(-1), syncId: "github-work", result: "取り込めた", reason: null, added: 0, changed: 2, removed: 0 }];
    render(<App api={fakeApi(cards, undefined, {}, withSync([syncStream()]), emptyRecurring, runs).api} />);
    fireEvent.click(await screen.findByRole("button", { name: /に取り込みました$/ }));
    assert.isNotNull(await screen.findByText("取り込めた・2 件変わった"));
  });

  it("取り込みの様子の画面から、予定を待たずに取り込める", async () => {
    const { api, inboxSent } = fakeApi(cards, undefined, {}, withSync([syncStream()]));
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: /に取り込みました$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "今すぐ取り込む" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent.at(-1), { _tag: "SyncNow" }));
  });
});
