// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, assert, describe, it } from "vitest";
import type { AccountCommand, AccountReply, AccountView, AiCommand, AiCostView, AiSettingsView, AutonomyView, InboxCommand, Reply } from "../shared/api.js";
import { Settings } from "./Settings.js";

afterEach(cleanup);

const platforms: { [use in keyof AiSettingsView["uses"]]: AiSettingsView["uses"][use]["platforms"] } = {
  decisions: [{ id: "openai-decisions", label: "OpenAI", model: { label: "モデル", candidates: ["gpt-6-luna"] }, credential: { label: "OpenAI", keyStored: true, endpoint: null } }],
  generation: [
    { id: "anthropic", label: "Anthropic", model: { label: "モデル", candidates: ["claude-sonnet-5-5"] }, credential: { label: "Anthropic", keyStored: false, endpoint: null } },
    { id: "openai", label: "OpenAI", model: { label: "モデル", candidates: ["gpt-5-mini"] }, credential: { label: "OpenAI", keyStored: true, endpoint: null } },
  ],
  agent: [{ id: "claude-code", label: "Claude Code", model: null, credential: null }],
};

const ai = (status: AiSettingsView["status"], overrides: Partial<{ [use in keyof AiSettingsView["uses"]]: AiSettingsView["uses"][use]["selected"] }> = {}, problem: AiSettingsView["problem"] = null): AiSettingsView => ({
  status,
  problem,
  profile: "",
  uses: {
    decisions: { selected: "decisions" in overrides ? overrides.decisions! : status === "初期設定中" ? null : { platform: "openai-decisions", model: "gpt-6-luna" }, platforms: platforms.decisions },
    generation: { selected: "generation" in overrides ? overrides.generation! : status === "初期設定中" ? null : { platform: "anthropic", model: "claude-sonnet-5-5" }, platforms: platforms.generation },
    agent: { selected: "agent" in overrides ? overrides.agent! : status === "初期設定中" ? null : { platform: "claude-code", model: null }, platforms: platforms.agent },
  },
});

const account = (overrides: Partial<AccountView> = {}): AccountView => ({
  id: "github-work",
  label: "会社の GitHub",
  origin: "github://yutaura@github.com",
  who: "yutaura@github.com",
  scopeText: "acme/* だけ",
  repositories: ["acme/*"],
  canvas: null,
  status: "つないでいる",
  problem: null,
  secret: "預かっている",
  ...overrides,
});

const connection = (overrides: Partial<Extract<AccountReply, { _tag: "Connection" }>> = {}): Reply<AccountReply> => ({
  ok: true,
  value: { _tag: "Connection", pendingId: "pending-1", source: "github", who: "yutaura@github.com", suggestedLabel: "GitHub（yutaura）", same: null, ...overrides },
});

function setup(options: {
  settings?: AiSettingsView;
  accounts?: ReadonlyArray<AccountView>;
  autonomy?: ReadonlyArray<AutonomyView>;
  configure?: (command: AiCommand) => Promise<string | null>;
  account?: (command: AccountCommand) => Promise<Reply<AccountReply>>;
} = {}) {
  const aiSent: AiCommand[] = [];
  const inboxSent: InboxCommand[] = [];
  const accountSent: AccountCommand[] = [];
  render(
    <Settings
      settings={options.settings ?? ai("使える")}
      onConfigure={(command) => {
        aiSent.push(command);
        return options.configure?.(command) ?? Promise.resolve(null);
      }}
      accounts={options.accounts ?? []}
      autonomy={options.autonomy ?? []}
      onInbox={async (command) => {
        inboxSent.push(command);
        return null;
      }}
      onAccount={(command) => {
        accountSent.push(command);
        return options.account?.(command) ?? Promise.resolve(connection());
      }}
    />,
  );
  return { aiSent, inboxSent, accountSent };
}

const card = (name: string) => within(screen.getByRole("listitem", { name }));

describe("設定の画面の作り", () => {
  it("AI がそろうまでは、そろえる案内と、3 つのうちいくつ確かめたかを出し、ほかの項目は開けない", () => {
    setup({ settings: ai("初期設定中", { decisions: { platform: "openai-decisions", model: "gpt-6-luna" } }) });
    assert.isNotNull(screen.getByText("AI の 3 つの使い道をそろえると、アプリを使えます"));
    assert.isNotNull(screen.getByLabelText("3 つのうち 1 つを確かめた"));
    const nav = within(screen.getByRole("navigation", { name: "設定の項目" }));
    assert.strictEqual(nav.getByText("自動でやってよい範囲").getAttribute("aria-disabled"), "true");
    assert.isNull(screen.queryByRole("heading", { name: "アカウント" }));
  });

  it("使えるときは、左の目次から AI・自動でやってよい範囲・アカウントに飛べ、直すアカウントの数を出す", () => {
    setup({ accounts: [account({ status: "つなぎ直しが要る", problem: "トークンが切れた" })] });
    const nav = within(screen.getByRole("navigation", { name: "設定の項目" }));
    assert.strictEqual(nav.getByRole("link", { name: /アカウント/ }).getAttribute("href"), "#settings-アカウント");
    assert.isNotNull(nav.getByLabelText("直すものが 1 件"));
  });

  it("認証が通らない使い道があれば、上にそのことと「直す」を出し、押すとその使い道の API キーの欄に移る", () => {
    setup({ settings: ai("使えない", {}, { use: "Decisions", reason: "API キーが切れた" }) });
    assert.isNotNull(screen.getByText("Decisions の認証が通りません（API キーが切れた）"));
    fireEvent.click(screen.getByRole("button", { name: "Decisions を直す" }));
    assert.strictEqual(document.activeElement, card("Decisions").getByLabelText("OpenAI の API キー"));
  });
});

describe("AI の使い道のカード", () => {
  it("API キーを預かっていれば、欄を出さずに保存済みと出し、「置き換える」で入れ直せる", () => {
    setup();
    const decisions = card("Decisions");
    assert.isNotNull(decisions.getByText("OpenAI の API キーは保存済み"));
    assert.isNull(decisions.queryByLabelText("OpenAI の API キー"));
    fireEvent.click(decisions.getByRole("button", { name: "置き換える" }));
    fireEvent.change(decisions.getByLabelText("OpenAI の API キー"), { target: { value: "sk-new" } });
    assert.isNotNull(decisions.getByRole("button", { name: "確かめて保存する" }));
  });

  it("ほかの使い道と同じキーを使うなら、そのことを出し、ここでは置き換えさせない", () => {
    setup({ settings: ai("使える", { generation: { platform: "openai", model: "gpt-5-mini" } }) });
    const generation = card("Generation");
    assert.isNotNull(generation.getByText("OpenAI の API キーは保存済み（Decisions と同じキー）"));
    assert.isNull(generation.queryByRole("button", { name: "置き換える" }));
  });

  it("Agent は、キーではなく手元のログインで使うことを出す", () => {
    setup();
    assert.isNotNull(card("Agent").getByText("ターミナルで claude にログインしておく"));
  });

  it("確かめているあいだは、確かめていると出して、押せなくする", async () => {
    let finish: (value: string | null) => void = () => {};
    setup({ settings: ai("初期設定中"), configure: () => new Promise((resolve) => (finish = resolve)) });
    const agent = card("Agent");
    fireEvent.change(agent.getByLabelText("Agent のプラットフォーム"), { target: { value: "claude-code" } });
    fireEvent.click(agent.getByRole("button", { name: "確かめて使う" }));
    const checking = (await agent.findByRole("button", { name: "確かめています…" })) as HTMLButtonElement;
    assert.isTrue(checking.disabled);
    finish(null);
    await waitFor(() => assert.isNull(agent.queryByRole("button", { name: "確かめています…" })));
  });

  it("確かめて通らなければ、通らなかったと出し、理由と、もう一度確かめるボタンを出す", async () => {
    setup({ settings: ai("初期設定中"), configure: async () => "AI がリクエストを受け付けませんでした（Unsupported parameter）" });
    const agent = card("Agent");
    fireEvent.change(agent.getByLabelText("Agent のプラットフォーム"), { target: { value: "claude-code" } });
    fireEvent.click(agent.getByRole("button", { name: "確かめて使う" }));
    assert.isNotNull(await agent.findByText("AI がリクエストを受け付けませんでした（Unsupported parameter）"));
    assert.isNotNull(agent.getByText("通らなかった"));
    assert.isNotNull(agent.getByRole("button", { name: "もう一度確かめる" }));
  });

  it("認証が通らなくなった使い道は、キーの欄を出し、置き換えて確かめるよう案内する", () => {
    setup({ settings: ai("使えない", {}, { use: "Decisions", reason: "API キーが切れた" }) });
    const decisions = card("Decisions");
    assert.isNotNull(decisions.getByText("新しいキーを貼り付けると、前のキーと置き換えます"));
    assert.isNotNull(decisions.getByRole("button", { name: "置き換えて確かめる" }));
  });
});

describe("自動でやってよい範囲", () => {
  const work = { id: "github-work", label: "会社の GitHub", origin: "github://work@github.com", status: "つないでいる" as const };
  const mine = { id: "github-me", label: "私用の GitHub", origin: "github://me@github.com", status: "つなぎ直しが要る" as const };
  const mail = { id: "gmail-me", label: "私用の Gmail", origin: "gmail://me@gmail.com", status: "つないでいる" as const };
  const merge = { operation: "github.merge", label: "PR を merge する", level: "外への書き込み（本番）" as const, limit: null };
  const groups: AutonomyView[] = [
    { account: work, rows: [merge, { operation: "github.push", label: "直した内容を push する", level: "外への書き込み（本番）", limit: "外への書き込み（本番）" }] },
    { account: mine, rows: [merge] },
    { account: mail, rows: [] },
    { account: null, rows: [{ operation: "claude-code.read", label: "Claude Code に調べさせる", level: "調べる", limit: null }] },
  ];
  const choiceOf = (name: string) => screen.getByRole("radiogroup", { name: `${name}を承認なしでやるか` });

  it("つないでいるアカウントごとに、アカウントの名前を見出しにして、その Source の操作を並べる（アカウントに属さない操作は Claude Code にまとめる）", () => {
    setup({ autonomy: groups });
    const table = within(screen.getByRole("table"));
    const headings = table.getAllByRole("rowheader").filter((th) => th.getAttribute("scope") === "rowgroup");
    assert.deepStrictEqual(
      headings.map((th) => th.textContent),
      ["会社の GitHub", "私用の GitHubつなぎ直すまで自動ではしません", "私用の Gmail", "Claude Code"],
    );
    assert.isNotNull(choiceOf("会社の GitHub：PR を merge する"));
    assert.isNotNull(choiceOf("私用の GitHub：PR を merge する"));
    assert.isNotNull(screen.getByText("いつも自動（読むだけなので）"));
  });

  it("書き込みを持たない Source のアカウントは、並ぶ操作がないと分かるように出す", () => {
    setup({ autonomy: groups });
    assert.isNotNull(screen.getByText("このアカウントで自動にできる操作は、まだありません"));
  });

  it("つなぎ直しが要るアカウントは、つなぎ直すまで自動ではしないことを見出しに出す", () => {
    setup({ autonomy: groups });
    const heading = screen.getByRole("rowheader", { name: /私用の GitHub/ });
    assert.isNotNull(within(heading).getByText("つなぎ直すまで自動ではしません"));
  });

  it("決めていなければ既定（外へは承認してから）を選んだ形で出す", () => {
    setup({ autonomy: groups });
    const choice = choiceOf("会社の GitHub：PR を merge する");
    assert.isTrue((within(choice).getByLabelText("承認してから") as HTMLInputElement).checked);
    assert.isNotNull(within(choice.closest("tr")!).getByText("既定"));
  });

  it("選ぶと、そのアカウントのその操作の上限を決める（自動でやる＝その段まで、承認してから＝ひとつ下の段まで）", async () => {
    const { inboxSent } = setup({ autonomy: groups });
    fireEvent.click(within(choiceOf("会社の GitHub：PR を merge する")).getByLabelText("自動でやる"));
    fireEvent.click(within(choiceOf("会社の GitHub：直した内容を push する")).getByLabelText("承認してから"));
    await waitFor(() =>
      assert.deepStrictEqual(inboxSent, [
        { _tag: "SetOperationLimit", account: "github-work", operation: "github.merge", limit: "外への書き込み（本番）" },
        { _tag: "SetOperationLimit", account: "github-work", operation: "github.push", limit: "外への書き込み（下書き）" },
      ]),
    );
  });

  it("一度選んだ操作は「既定に戻す」で、そのアカウントのその操作だけ決めていないに戻せる（決めていない操作には出さない）", async () => {
    const { inboxSent } = setup({ autonomy: groups });
    assert.isNull(within(choiceOf("会社の GitHub：PR を merge する").closest("tr")!).queryByRole("button", { name: "既定に戻す" }));
    fireEvent.click(within(choiceOf("会社の GitHub：直した内容を push する").closest("tr")!).getByRole("button", { name: "既定に戻す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "SetOperationLimit", account: "github-work", operation: "github.push", limit: null }]));
  });
});

describe("アカウントの一覧", () => {
  it("アカウントごとに、誰としてつないだかと、何を取り込んでいるかを出す", () => {
    setup({ accounts: [account()] });
    assert.isNotNull(screen.getByText("yutaura@github.com"));
    assert.isNotNull(screen.getByText("acme/* だけ"));
  });

  it("あなたについてを書いて保存できる（500 字まで。今の字数を見せる）", async () => {
    const { aiSent } = setup({ settings: { ...ai("使える"), profile: "前に書いたこと" } });
    const field = screen.getByLabelText("役割・担当・所属など（500 字まで）") as HTMLTextAreaElement;
    assert.strictEqual(field.value, "前に書いたこと");
    fireEvent.change(field, { target: { value: "移行チームのリードではない" } });
    assert.isNotNull(screen.getByText(`${"移行チームのリードではない".length} / 500 字`));
    fireEvent.click(screen.getByRole("button", { name: "あなたについてを保存する" }));
    await waitFor(() => assert.deepStrictEqual(aiSent, [{ _tag: "DescribeYourself", text: "移行チームのリードではない" }]));
  });

  it("続けて取り込めていないアカウントは、取り込めていないことと理由を出し、今すぐ取り込める", async () => {
    const { inboxSent } = setup({ accounts: [account({ syncs: [{ id: "github-work", stream: "通知", status: "待っている", failure: { reason: "ネットワーク", failures: 3, code: null, recovers: "待てば直る" } }] })] });
    assert.isNotNull(screen.getByText(/3 回続けて取り込めていません（ネットワーク）。しばらくすると、もう一度取りに行きます/));
    fireEvent.click(screen.getByRole("button", { name: "今すぐ取り込む" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "SyncNow" }]));
  });

  it("待っても直らないかもしれない失敗は、Source が言ったコードを出し、しばらくすると取りに行くとは言わない", () => {
    setup({ accounts: [account({ syncs: [{ id: "slack-acme/canvas", stream: "canvas", status: "待っている", failure: { reason: "Source のエラー", failures: 22, code: "missing_argument", recovers: "直らないかもしれない" } }] })] });
    const message = screen.getByText(/22 回続けて取り込めていません/);
    assert.include(message.textContent, "Source のエラー: missing_argument");
    assert.include(message.textContent, "待っても直らないかもしれません");
    assert.notInclude(message.textContent, "しばらくすると");
  });

  it("一度に大量に消えたアカウントは、消えたことにするか、反映しないかを選べる", async () => {
    const { inboxSent } = setup({ accounts: [account({ syncs: [{ id: "github-work", stream: "通知", status: "ユーザー待ち" }] })] });
    fireEvent.click(screen.getByRole("button", { name: "消えたことにする" }));
    fireEvent.click(screen.getByRole("button", { name: "反映しない" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ConfirmRemoval", id: "github-work" }, { _tag: "RejectRemoval", id: "github-work" }]));
  });

  it("取り込みを止めているアカウントは、止めていることと、つなぎ直すと続きから取り込むことを出す", () => {
    setup({ accounts: [account({ syncs: [{ id: "github-work", stream: "通知", status: "止めている" }] })] });
    assert.isNotNull(screen.getByText(/取り込みを止めています。範囲や権限を直してから、つなぎ直すと続きから取り込みます/));
    assert.isNotNull(screen.getByRole("button", { name: "つなぎ直す" }));
  });
});

describe("アカウントを足す（種類を選ぶ → つなぐ → 範囲と名前）", () => {
  const openAdd = () => {
    fireEvent.click(screen.getByRole("button", { name: "アカウントを足す" }));
    return within(screen.getByRole("dialog", { name: "アカウントを足す" }));
  };

  it("種類を選ぶ前に、つなぎ方を見せる。選ぶまで次へは押せず、会社の Slack への注意は Slack を選んだときだけ出す", () => {
    setup();
    const dialog = openAdd();
    assert.isNotNull(dialog.getByText("GitHub で作ったトークンを貼り付ける"));
    assert.isTrue((dialog.getByRole("button", { name: "次へ" }) as HTMLButtonElement).disabled);
    assert.isNull(dialog.queryByText(/会社のワークスペースなら/));
    fireEvent.click(dialog.getByRole("radio", { name: /^Slack/ }));
    assert.isNotNull(dialog.getByText("会社のワークスペースなら、管理者に確かめてから使ってください"));
    assert.isNotNull(dialog.getByText(/To-do・Saved.*メンション・DM・自分が書いたスレッドへの返信/));
    assert.isFalse((dialog.getByRole("button", { name: "次へ" }) as HTMLButtonElement).disabled);
  });

  it("Outlook・Teams と Notion は、まだつなげないので準備中として見せ、選べないようにする", () => {
    setup();
    const dialog = openAdd();
    const outlook = dialog.getByRole("radio", { name: /^Outlook・Teams/ }) as HTMLInputElement;
    const notion = dialog.getByRole("radio", { name: /^Notion/ }) as HTMLInputElement;
    assert.isTrue(outlook.disabled);
    assert.isTrue(notion.disabled);
    assert.lengthOf(dialog.getAllByText("準備中（まだつなげません）"), 2);
  });

  it("GitHub は、トークンで相手を確かめてから、名前の案と範囲を決めて足す（英小文字の名前は聞かない）", async () => {
    let listed: (reply: Reply<AccountReply>) => void = () => {};
    const { accountSent, inboxSent } = setup({
      account: (command) => (command._tag === "PendingRepositories" ? new Promise((resolve) => (listed = resolve)) : Promise.resolve(connection())),
    });
    fireEvent.click(openAdd().getByRole("radio", { name: /^GitHub/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    const connect = within(screen.getByRole("dialog", { name: "GitHub をつなぐ" }));
    const token = connect.getByLabelText("トークン（Personal access token）") as HTMLInputElement;
    assert.deepStrictEqual([token.type, token.autocomplete], ["password", "off"]);
    fireEvent.click(connect.getByRole("button", { name: "表示する" }));
    assert.strictEqual(token.type, "text");
    fireEvent.change(token, { target: { value: "ghp_entered" } });
    fireEvent.click(connect.getByRole("button", { name: "確かめて次へ" }));
    const scope = within(await screen.findByRole("dialog", { name: "範囲と名前を決める" }));
    assert.deepStrictEqual(accountSent, [{ _tag: "ConnectGitHub", token: "ghp_entered" }]);
    assert.isNull(scope.queryByText(/当てはまるリポジトリ/));
    assert.isNotNull(scope.getByText("yutaura@github.com としてつながりました"));
    assert.isNull(screen.queryByLabelText(/英小文字/));
    assert.strictEqual((scope.getByLabelText("画面に出す名前") as HTMLInputElement).value, "GitHub（yutaura）");
    fireEvent.change(scope.getByLabelText("画面に出す名前"), { target: { value: "会社の GitHub" } });
    fireEvent.click(scope.getByLabelText("選んだ組織・リポジトリだけ"));
    assert.deepStrictEqual(accountSent.at(-1), { _tag: "PendingRepositories", pendingId: "pending-1" });
    fireEvent.change(scope.getByLabelText("リポジトリの形（1 行に 1 つ）"), { target: { value: "acme/*" } });
    assert.isNotNull(scope.getByText("当てはまるリポジトリを数えています"));
    listed({ ok: true, value: { _tag: "Repositories", names: ["acme/api", "acme/web", "acme/infra", "me/dotfiles"] } });
    assert.isNotNull(await scope.findByText("当てはまるリポジトリ 3（acme/api・acme/web・acme/infra）"));
    fireEvent.click(scope.getByRole("button", { name: "足して取り込み始める" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "FinishAddAccount", pendingId: "pending-1", label: "会社の GitHub", repositories: ["acme/*"] }]));
    await waitFor(() => assert.isNull(screen.queryByRole("dialog")));
  });

  it("トークンが通らなければ、つなぐ段のまま理由を出し、もう一度確かめられる", async () => {
    setup({ account: async () => ({ ok: false, reason: "トークンが通りません。GitHub でトークンを確かめて、入れ直してください（入れたトークンは預かっていません）" }) });
    fireEvent.click(openAdd().getByRole("radio", { name: /^GitHub/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    const connect = within(screen.getByRole("dialog", { name: "GitHub をつなぐ" }));
    fireEvent.change(connect.getByLabelText("トークン（Personal access token）"), { target: { value: "ghp_wrong" } });
    fireEvent.click(connect.getByRole("button", { name: "確かめて次へ" }));
    assert.isNotNull(await connect.findByText(/トークンが通りません/));
    assert.isNotNull(connect.getByRole("button", { name: "もう一度確かめる" }));
  });

  it("前に外したアカウントにつないだら、そのことを出し、戻して取り込み始められる", async () => {
    const { inboxSent } = setup({ account: async () => connection({ same: { id: "github-work", label: "会社の GitHub", status: "外した" }, suggestedLabel: "会社の GitHub" }) });
    fireEvent.click(openAdd().getByRole("radio", { name: /^GitHub/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    fireEvent.change(screen.getByLabelText("トークン（Personal access token）"), { target: { value: "ghp" } });
    fireEvent.click(screen.getByRole("button", { name: "確かめて次へ" }));
    const same = within(await screen.findByRole("dialog", { name: "前に外したアカウントです" }));
    assert.isNotNull(same.getByText("会社の GitHub"));
    fireEvent.click(same.getByRole("button", { name: "戻して取り込み始める" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "FinishAddAccount", pendingId: "pending-1", label: "会社の GitHub", repositories: null }]));
  });

  it("もう足しているアカウントにつないだら、足せないことと、そのアカウントの範囲を変える道を出す", async () => {
    setup({ accounts: [account()], account: async (command) => (command._tag === "ScopePreview" ? { ok: true, value: { _tag: "ScopePreview", before: 3, after: 3, sample: [], removedFacts: 0 } } : connection({ same: { id: "github-work", label: "会社の GitHub", status: "つないでいる" } })) });
    fireEvent.click(openAdd().getByRole("radio", { name: /^GitHub/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    fireEvent.change(screen.getByLabelText("トークン（Personal access token）"), { target: { value: "ghp" } });
    fireEvent.click(screen.getByRole("button", { name: "確かめて次へ" }));
    const same = within(await screen.findByRole("dialog", { name: "もう足しているアカウントです" }));
    fireEvent.click(same.getByRole("button", { name: "会社の GitHub の範囲を変える" }));
    assert.isNotNull(await screen.findByRole("dialog", { name: "会社の GitHub の取り込む範囲" }));
  });

  it("範囲と名前の段から戻ったら、つないだときの情報を忘れるよう伝え、つなぐ段に戻る", async () => {
    const { inboxSent } = setup();
    fireEvent.click(openAdd().getByRole("radio", { name: /^GitHub/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    fireEvent.change(screen.getByLabelText("トークン（Personal access token）"), { target: { value: "ghp" } });
    fireEvent.click(screen.getByRole("button", { name: "確かめて次へ" }));
    const scope = within(await screen.findByRole("dialog", { name: "範囲と名前を決める" }));
    fireEvent.click(scope.getByRole("button", { name: "戻る" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "CancelAddAccount", pendingId: "pending-1" }]));
    assert.isNotNull(screen.getByRole("dialog", { name: "GitHub をつなぐ" }));
  });

  it("Slack は、アプリが開くログイン画面を待ち、済んだら名前を決めて足す", async () => {
    let finish: (reply: Reply<AccountReply>) => void = () => {};
    const { accountSent } = setup({ account: () => new Promise((resolve) => (finish = resolve)) });
    fireEvent.click(openAdd().getByRole("radio", { name: /^Slack/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    const login = within(screen.getByRole("dialog", { name: "Slack にログインする" }));
    assert.isNotNull(login.getByText("ログインを待っています"));
    assert.deepStrictEqual(accountSent, [{ _tag: "ConnectSlack", workspace: "" }]);
    finish(connection({ source: "slack", who: "acme.slack.com", suggestedLabel: "Slack（Acme）" }));
    const scope = within(await screen.findByRole("dialog", { name: "範囲と名前を決める" }));
    assert.strictEqual((scope.getByLabelText("画面に出す名前") as HTMLInputElement).value, "Slack（Acme）");
    assert.isNull(scope.queryByText("取り込む範囲"));
  });

  it("Slack を足すときに、canvas を取り込むかを選べる（初めは取り込む）", async () => {
    let finish: (reply: Reply<AccountReply>) => void = () => {};
    const { inboxSent } = setup({ account: () => new Promise((resolve) => (finish = resolve)) });
    fireEvent.click(openAdd().getByRole("radio", { name: /^Slack/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    finish(connection({ source: "slack", who: "acme.slack.com", suggestedLabel: "Slack（Acme）" }));
    const scope = within(await screen.findByRole("dialog", { name: "範囲と名前を決める" }));
    const canvas = scope.getByRole("checkbox", { name: /canvas/ }) as HTMLInputElement;
    assert.isTrue(canvas.checked);
    fireEvent.click(canvas);
    fireEvent.click(scope.getByRole("button", { name: "足して取り込み始める" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "FinishAddAccount", pendingId: "pending-1", label: "Slack（Acme）", repositories: null, canvas: false }]));
  });

  it("Slack のログイン画面が使えないときは、セッションを手で入れてつなげる", async () => {
    const { accountSent } = setup({ account: async () => ({ ok: false, reason: "Slack のログインが終わりませんでした。ログイン画面をもう一度開いてください" }) });
    fireEvent.click(openAdd().getByRole("radio", { name: /^Slack/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    const login = within(screen.getByRole("dialog", { name: "Slack にログインする" }));
    assert.isNotNull(await login.findByText(/ログインが終わりませんでした/));
    fireEvent.click(login.getByRole("button", { name: "セッションを手で入れる" }));
    fireEvent.change(login.getByLabelText("ワークスペースのドメイン"), { target: { value: "acme.slack.com" } });
    fireEvent.change(login.getByLabelText("セッションを取ったブラウザの User-Agent"), { target: { value: "Mozilla/5.0" } });
    fireEvent.change(login.getByLabelText("セッションのトークン（xoxc-）"), { target: { value: "xoxc-1" } });
    fireEvent.change(login.getByLabelText("セッションの Cookie（d。xoxd-）"), { target: { value: "xoxd-1" } });
    fireEvent.click(login.getByRole("button", { name: "確かめて次へ" }));
    await waitFor(() => assert.deepStrictEqual(accountSent.at(-1), { _tag: "ConnectSlackManually", workspace: "acme.slack.com", userAgent: "Mozilla/5.0", token: "xoxc-1", cookie: "xoxd-1" }));
  });

  it("Gmail は、ブラウザで Google にサインインしてから、サインインしたアカウントでつなぐ", async () => {
    const { accountSent } = setup({ account: async () => connection({ source: "gmail", who: "me@gmail.com", suggestedLabel: "Gmail（me@gmail.com）" }) });
    fireEvent.click(openAdd().getByRole("radio", { name: /^Gmail/ }));
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    const connect = within(screen.getByRole("dialog", { name: "Google にサインインする" }));
    fireEvent.click(connect.getByRole("button", { name: "Google にサインインする" }));
    await screen.findByRole("dialog", { name: "範囲と名前を決める" });
    assert.deepStrictEqual(accountSent, [{ _tag: "ConnectGmail", signIn: true }]);
  });

  it("外したアカウントの「戻す」は、その種類のつなぐ段から始める", () => {
    setup({ accounts: [account({ status: "外した", secret: "まだ" })] });
    fireEvent.click(screen.getByRole("button", { name: "戻す" }));
    assert.isNotNull(screen.getByRole("dialog", { name: "GitHub をつなぐ" }));
  });
});

describe("アカウントをつなぎ直す・範囲を変える・外す", () => {
  it("つなぎ直しは、なぜ通らなくなったかを先に見せ、新しいトークンを貼るだけで済ませる", async () => {
    const { inboxSent } = setup({ accounts: [account({ status: "つなぎ直しが要る", problem: "トークンが切れた" })] });
    fireEvent.click(screen.getByRole("button", { name: "つなぎ直す" }));
    const dialog = within(screen.getByRole("dialog", { name: "会社の GitHub をつなぎ直す" }));
    assert.isNotNull(dialog.getByText("保存していたトークンが通らなくなりました（トークンが切れた）"));
    fireEvent.change(dialog.getByLabelText("トークン（Personal access token）"), { target: { value: "ghp_new" } });
    fireEvent.click(dialog.getByRole("button", { name: "確かめて置き換える" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "github-work", token: "ghp_new" }]));
  });

  it("入れ直さなければ、預かっているトークンで確かめ直す", async () => {
    const { inboxSent } = setup({ accounts: [account({ syncs: [{ id: "github-work", stream: "通知", status: "止めている" }] })] });
    fireEvent.click(screen.getByRole("button", { name: "つなぎ直す" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "会社の GitHub をつなぎ直す" })).getByRole("button", { name: "確かめ直す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectAccount", id: "github-work" }]));
  });

  it("Slack は、ログイン画面でログインし直してつなぎ直す", async () => {
    const { inboxSent } = setup({ accounts: [account({ id: "slack-acme", label: "会社の Slack", origin: "slack://acme.slack.com", who: "acme.slack.com", scopeText: "To-do・Saved", repositories: null, status: "つなぎ直しが要る", problem: "セッションが切れた" })] });
    fireEvent.click(screen.getByRole("button", { name: "つなぎ直す" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "会社の Slack をつなぎ直す" })).getByRole("button", { name: "Slack にログインし直す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ReconnectSlackWithLogin", id: "slack-acme" }]));
  });

  const slackAccount = (canvas: boolean) =>
    account({ id: "slack-acme", label: "会社の Slack", origin: "slack://acme.slack.com", who: "acme.slack.com", scopeText: "To-do・Saved と、メンション・DM・返信", repositories: null, canvas });

  it("Slack の取り込む範囲では canvas だけを選べ、外すと消える canvas の事実の数を先に見せて、壊す操作の色のボタンで狭める", async () => {
    const { inboxSent, accountSent } = setup({
      accounts: [slackAccount(true)],
      account: async () => ({ ok: true, value: { _tag: "ScopePreview", before: null, after: null, sample: [], removedFacts: 12 } }),
    });
    fireEvent.click(screen.getByRole("button", { name: "取り込む範囲を変える" }));
    const dialog = within(screen.getByRole("dialog", { name: "会社の Slack の取り込む範囲" }));
    const always = dialog.getByRole("checkbox", { name: /To-do・Saved/ }) as HTMLInputElement;
    assert.deepStrictEqual([always.checked, always.disabled], [true, true]);
    const canvas = dialog.getByRole("checkbox", { name: /canvas/ }) as HTMLInputElement;
    assert.isTrue(canvas.checked);
    fireEvent.click(canvas);
    assert.isNotNull(await dialog.findByText("canvas の事実 12 件を、範囲の外として消します"));
    assert.deepStrictEqual(accountSent.at(-1), { _tag: "ScopePreview", id: "slack-acme", repositories: null, canvas: false });
    const narrow = dialog.getByRole("button", { name: "範囲を狭める" });
    assert.include(narrow.className, "danger");
    fireEvent.click(narrow);
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ChangeAccountScope", id: "slack-acme", repositories: null, canvas: false }]));
  });

  it("canvas を外している Slack で canvas を戻すと、初めの取り込みからやり直すことを知らせて範囲を変える", async () => {
    const { inboxSent } = setup({
      accounts: [slackAccount(false)],
      account: async () => ({ ok: true, value: { _tag: "ScopePreview", before: null, after: null, sample: [], removedFacts: 0 } }),
    });
    fireEvent.click(screen.getByRole("button", { name: "取り込む範囲を変える" }));
    const dialog = within(screen.getByRole("dialog", { name: "会社の Slack の取り込む範囲" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: /canvas/ }));
    assert.isNotNull(dialog.getByText(/canvas の取り込みを始めます/));
    fireEvent.click(dialog.getByRole("button", { name: "範囲を変える" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ChangeAccountScope", id: "slack-acme", repositories: null, canvas: true }]));
  });

  it("範囲を狭めると事実が消えるので、消える数を先に見せ、壊す操作の色のボタンで変える", async () => {
    const { inboxSent, accountSent } = setup({
      accounts: [account()],
      account: async () => ({ ok: true, value: { _tag: "ScopePreview", before: 3, after: 1, sample: ["acme/api"], removedFacts: 37 } }),
    });
    fireEvent.click(screen.getByRole("button", { name: "取り込む範囲を変える" }));
    const dialog = within(screen.getByRole("dialog", { name: "会社の GitHub の取り込む範囲" }));
    fireEvent.change(dialog.getByLabelText("リポジトリの形（1 行に 1 つ）"), { target: { value: "acme/api" } });
    assert.isNotNull(await dialog.findByText("今は 3 リポジトリ → 変えたあとは 1 リポジトリ"));
    assert.isNotNull(dialog.getByText("範囲から外れるリポジトリの事実 37 件を、範囲の外として消します"));
    assert.deepStrictEqual(accountSent.at(-1), { _tag: "ScopePreview", id: "github-work", repositories: ["acme/api"] });
    const narrow = dialog.getByRole("button", { name: "範囲を狭める" });
    assert.include(narrow.className, "danger");
    fireEvent.click(narrow);
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "ChangeAccountScope", id: "github-work", repositories: ["acme/api"] }]));
  });

  it("外す前に、取りやめる書き込みと残る事実を見せ、初めのフォーカスは「外さない」に置く", async () => {
    const { inboxSent } = setup({ accounts: [account()], account: async () => ({ ok: true, value: { _tag: "RemovalPreview", facts: 214, pendingWrites: 1 } }) });
    fireEvent.click(screen.getByRole("button", { name: "外す" }));
    const dialog = within(await screen.findByRole("dialog", { name: "会社の GitHub を外しますか？" }));
    assert.isNotNull(dialog.getByText("承認待ちの書き込み 1 件を取りやめます"));
    assert.isNotNull(dialog.getByText("取り込んだ事実 214 件と、それを持つ Task は残ります"));
    assert.strictEqual(document.activeElement, dialog.getByRole("button", { name: "外さない" }));
    fireEvent.click(dialog.getByRole("button", { name: "外す" }));
    await waitFor(() => assert.deepStrictEqual(inboxSent, [{ _tag: "RemoveAccount", id: "github-work" }]));
  });
});

describe("AI の費用", () => {
  const view = (period: AiCostView["period"]): AiCostView => ({
    period,
    from: "2026-11-01",
    to: "2026-11-30",
    totalUsd: 1.2345,
    excludesUnpriced: true,
    uses: [
      { use: "Decisions", calls: 1840, usd: 0.22, excludesUnpriced: false, rows: [{ use: "Decisions", purpose: "routing.fact-belongs-to-task", label: "事実がどの Task のものか（振り分け）", platform: "openai-decisions", model: "gpt-6-luna", calls: 1840, uncountedCalls: 0, inputTokens: 2_210_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, usd: 0.22 }] },
      {
        use: "Generation",
        calls: 45,
        usd: 1.0145,
        excludesUnpriced: true,
        rows: [
          { use: "Generation", purpose: "plan.draft", label: "計画を立てる", platform: "anthropic", model: "claude-sonnet-5-5", calls: 42, uncountedCalls: 2, inputTokens: 180_000, outputTokens: 61_000, cacheReadTokens: 0, cacheWriteTokens: 0, usd: 1.0145 },
          { use: "Generation", purpose: "task.draft", label: "Task の題と状況を書く", platform: "azure-openai", model: "my-deploy", calls: 3, uncountedCalls: 0, inputTokens: 4000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0, usd: null },
        ],
      },
    ],
  });
  const renderWithCosts = (asked: Array<string>) =>
    render(
      <Settings
        settings={ai("使える")}
        onConfigure={async () => null}
        accounts={[]}
        onInbox={async () => null}
        onAccount={async () => ({ ok: false, reason: "" })}
        onCosts={async (period) => (asked.push(period), { ok: true, value: view(period) })}
      />,
    );

  it("今月の合計と、使い道・用途・モデルごとの内訳を出す（単価が分からないものは金額を出さず、合計から除いたと添える）", async () => {
    const asked: Array<string> = [];
    renderWithCosts(asked);
    const section = await screen.findByRole("region", { name: "AI の費用" });

    await waitFor(() => within(section).getByText("$1.23"));
    assert.deepStrictEqual(asked, ["今月"]);
    within(section).getByText("単価が分からないものを除く");
    within(section).getByText("事実がどの Task のものか（振り分け）");
    within(section).getByText("単価が分からない");
    within(section).getByText("数えられなかった 2 回を除く");
  });

  it("期間を選ぶと、その期間で読み直す", async () => {
    const asked: Array<string> = [];
    renderWithCosts(asked);
    const section = await screen.findByRole("region", { name: "AI の費用" });
    fireEvent.click(within(section).getByRole("button", { name: "先月" }));

    await waitFor(() => assert.deepStrictEqual(asked, ["今月", "先月"]));
    assert.strictEqual(within(section).getByRole("button", { name: "先月" }).getAttribute("aria-pressed"), "true");
  });

  it("初期設定中は出さない（ほかの設定と同じく、AI がそろってから開ける）", () => {
    render(<Settings settings={ai("初期設定中")} onConfigure={async () => null} accounts={[]} onInbox={async () => null} onAccount={async () => ({ ok: false, reason: "" })} onCosts={async () => ({ ok: false, reason: "" })} />);

    assert.isNull(screen.queryByRole("region", { name: "AI の費用" }));
  });
});
