import { execFile, spawn } from "node:child_process";
import { improvementLogLive } from "./improvement/improvement-log.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, shell } from "electron";
import { Effect, Layer, ManagedRuntime } from "effect";
import { Duration, Schedule } from "effect";
import { StoreDatabase } from "../../store/database.js";
import { CHANNELS } from "../shared/api.js";
import { liveConnector } from "./ai/connector-live.js";
import { slackLoginLive } from "./sources/slack-login-live.js";
import { handleAccount, handleAiCommand, handleCommand, handleInbox, handleQuery, handleRecurring, opensExternally, recurringOnce, routeOnce, settleAfterward, syncOnce } from "./ipc.js";
import { SourceGateway } from "./sources/gateway.js";
import { SyncRunner } from "./sources/sync-runner.js";
import { AccountService } from "./sources/account-service.js";
import { WriteProvider } from "./writes/write-provider.js";
import { ConditionChecker } from "./watch/condition-checker.js";
import { InvolvedProvider } from "./watch/involved.js";
import { WriteService } from "./writes/write-service.js";
import { AgentService } from "./agent/agent-service.js";
import { AiSettingsService } from "./ai/ai-settings-service.js";
import { ClaudeCodeRunner } from "./agent/claude-code-runner.js";
import { FixWorkspace } from "./agent/fix-workspace.js";
import { handleMcp } from "./agent/mcp-endpoint.js";
import { MCP_SERVER } from "./agent/claude-code-runner.js";
import { startMcpServer } from "./agent/mcp-server.js";
import { safeStorageCipher } from "./secrets/safe-storage.js";
import { SecretVault } from "./secrets/secret-vault.js";
import { desktopLayer } from "./layer.js";
import { Calendar } from "./prioritizer.js";
import { TaskIds, TaskService } from "./task-service.js";
import { ProposalService } from "./proposals/proposal-service.js";
import { TaskBusy } from "./task-busy.js";
import { loginShellArgs, mergePath, pathFromShellOutput } from "../../app/login-shell-path.js";

// 今のアプリ（live-todo.db）とは別のファイルにする（作り直しの間、両方を並べて動かせるように）
const DATABASE_FILE = "live-todo-store.db";

// 配る版が起動できるかだけを確かめる（release の workflow）。ほかの定義より先に、使い捨てのユーザーデータに切り替える
// （下の runtime が読み込み時に userData を読むのと、普段使いのアプリと同じフォルダを取り合って止まるのを避けるため）
const smokeTest = process.env["LIVE_TODO_SMOKE"] === "1";
if (smokeTest) app.setPath("userData", join(app.getPath("temp"), "live-todo-check"));

/** 配る版は Finder から起動され PATH が狭く、gws・claude・gh を見つけられないので、ログインシェルの PATH を読み込む */
const loadLoginShellPath = () =>
  new Promise<void>((resolve) => {
    execFile(process.env["SHELL"] ?? "/bin/zsh", [...loginShellArgs], { timeout: 5_000 }, (error, stdout) => {
      const path = error === null ? pathFromShellOutput(stdout) : undefined;
      if (path !== undefined && path._tag === "Some") process.env["PATH"] = mergePath(process.env["PATH"], path.value);
      resolve();
    });
  });


const commandSucceeds = (command: string, args: ReadonlyArray<string>) =>
  Effect.callback<boolean>((resume) => {
    execFile(command, [...args], { timeout: 10_000 }, (error) => resume(Effect.succeed(error === null)));
  });

// Task の作業場所（取り出し・commit）と、承認したあとの push・PR で同じものを使う
const fixWorkspace = FixWorkspace.live(join(app.getPath("userData"), "agent-work"));

/**
 * Claude Code に渡す MCP サーバー（GitHub を読む・リポジトリを取り出す。ADR-0027）。起動したあとに 127.0.0.1 で受け始めるので、受け始めるまでは渡さない。
 * 接続の鍵は起動ごとに作り、アプリのデータ（sandbox から読めない場所）に置いた設定ファイルで渡す（引数に書くと ps で見えるため）
 */
const mcpKey = randomUUID();
let mcpUrlOf: ((taskId: string) => string) | null = null;
const mcpConfigDir = join(app.getPath("userData"), "agent-mcp");
const mcpConfigOf = (taskId: string) => {
  if (mcpUrlOf === null) return null;
  mkdirSync(mcpConfigDir, { recursive: true, mode: 0o700 });
  const path = join(mcpConfigDir, `${taskId}.json`);
  writeFileSync(path, JSON.stringify({ mcpServers: { [MCP_SERVER]: { type: "http", url: mcpUrlOf(taskId), headers: { Authorization: `Bearer ${mcpKey}` } } } }), { mode: 0o600 });
  return path;
};

const runtime = ManagedRuntime.make(
  desktopLayer({
    database: StoreDatabase.layer({
      filename: join(app.getPath("userData"), DATABASE_FILE),
      // app.getAppPath() は dev ではビルド先（out-desktop/main）を返すので、ビルドした main から見た位置で指す
      migrationsFolder: join(import.meta.dirname, "../../drizzle-store"),
    }),
    calendar: Calendar.system,
    ids: TaskIds.random,
    // API キー・トークンは設定画面で受け取り、safeStorage で暗号化して預かる。環境変数 LIVE_TODO_SECRET_<名前> は開発用の上書き（ai-settings.spec・account.spec）
    vault: (stores) => SecretVault.layer(process.env).pipe(Layer.provide(stores), Layer.provide(safeStorageCipher)),
    connector: liveConnector({ commandSucceeds }),
    gateway: SourceGateway.live,
    slackLogin: slackLoginLive,
    writer: (stores) => WriteProvider.live().pipe(Layer.provide(stores), Layer.provide(fixWorkspace)),
    checker: (stores) => ConditionChecker.live.pipe(Layer.provide(stores)),
    involved: (stores) => InvolvedProvider.live.pipe(Layer.provide(stores)),
    workspace: fixWorkspace,
    improvement: improvementLogLive(join(app.getPath("userData"), "improvement")),
    agent: ClaudeCodeRunner.live({
      env: process.env,
      // Claude Code の会話は作業場所に結び付くので、Task ごとに決まった場所で動かす
      workRoot: join(app.getPath("userData"), "agent-work"),
      // アプリのソース（dev ではリポジトリの直下。開発用の .env.local もある）を、Claude Code の Bash から読ませない
      denyRead: [join(import.meta.dirname, "../..")],
      newSessionId: randomUUID,
      ensureDir: (path) => void mkdirSync(path, { recursive: true }),
      mcpConfigOf,
      spawn: (command, args, options) => spawn(command, [...args], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "ignore"] }),
    }),
  }),
);

// 日が変わったら期日までの日数が変わるので、起動したときと 1 時間おきに優先度を決め直す（変わらなければ何も起きない）
const REFRESH_EVERY = Duration.hours(1);
const SYNC_TICK = Duration.seconds(30);
// 振り分けは取り込みとは別に回す。未振り分けを片付け終えたら、次に取り込まれた分を待つ間隔
const ROUTE_TICK = Duration.seconds(10);

const broadcastChanged = () => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(CHANNELS.changed));

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    titleBarStyle: "hiddenInset",
    // 確認用の起動では透明にし、フォーカスを奪わずに表示する。隠したまま（show: false）だと macOS ではページの読み込みが進まないため
    show: !smokeTest,
    opacity: smokeTest ? 0 : 1,
    focusable: !smokeTest,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: !smokeTest,
    },
  });
  if (smokeTest) {
    window.showInactive();
    window.webContents.once("did-finish-load", () => {
      void window.webContents.executeJavaScript("typeof window.liveTodo").then((exposed) => {
        console.log(`live-todo: 画面を読み込めた（preload の API: ${exposed}）`);
        setTimeout(() => app.quit(), 500);
      });
    });
  }
  // renderer の中からほかのページへ移らせない（外のページに preload の API を渡さないため）
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    // 取り込んだ事実かを DB で確かめるので、ウィンドウは開かずに断ってから、確かめ終えたら既定のブラウザで開く
    void runtime.runPromise(opensExternally(url)).then((opens) => {
      if (opens) void shell.openExternal(url);
    });
    return { action: "deny" };
  });
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void window.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return window;
}

app.whenReady().then(async () => {
  if (smokeTest) app.dock?.hide();
  // 配る版はアプリのアイコン（build/icon.icns）が Dock に出る。開発中は Electron のアイコンになるので、同じ絵に差し替える
  else if (!app.isPackaged && process.platform === "darwin") app.dock?.setIcon(join(import.meta.dirname, "../../build/icon.png"));
  if (app.isPackaged && process.platform === "darwin" && !smokeTest) await loadLoginShellPath();
  ipcMain.handle(CHANNELS.command, (_event, raw: unknown) => runtime.runPromise(handleCommand(raw)));
  ipcMain.handle(CHANNELS.query, (_event, raw: unknown) => runtime.runPromise(handleQuery(raw)));
  ipcMain.handle(CHANNELS.ai, (_event, raw: unknown) => runtime.runPromise(handleAiCommand(raw)));
  ipcMain.handle(CHANNELS.inbox, (_event, raw: unknown) => runtime.runPromise(handleInbox(raw)));
  ipcMain.handle(CHANNELS.account, (_event, raw: unknown) => runtime.runPromise(handleAccount(raw)));
  ipcMain.handle(CHANNELS.recurring, (_event, raw: unknown) => runtime.runPromise(handleRecurring(raw)));
  if (!smokeTest) {
    const mcp = await startMcpServer({ key: mcpKey, handle: (taskId, body) => runtime.runPromise(handleMcp(taskId, body)) });
    mcpUrlOf = mcp.urlOf;
    app.on("will-quit", () => void mcp.close());
  }
  await runtime.runPromise(
    Effect.gen(function* () {
      const service = yield* TaskService;
      yield* service.onChanged(broadcastChanged);
      // Claude Code の答え・途中経過はあとから届くので、届いたら画面に知らせる
      yield* (yield* AgentService).onChanged(broadcastChanged);
      yield* (yield* TaskBusy).onChanged(broadcastChanged);
      yield* settleAfterward;
      // 認証が通らなくて AI 設定を使えないにしたら、画面を設定だけにするよう知らせる
      yield* (yield* AiSettingsService).onChanged(broadcastChanged);
    }),
  );
  // 書き込み中のまま止まっていた書き込みを、やり直さずに確かめる（二重に書き込まないため。write.spec）
  await runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* WriteService).recover();
      // やっているまま止まっていた Claude Code の作業は、アプリを閉じたので止まったにする（agent-run.spec）
      yield* (yield* AgentService).recover();
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("書き込みの後始末ができなかった", cause))),
  );
  // 取り込んでいるまま止まっていた取り込みは、カーソルを進めずにすぐやり直す（sync.spec）。ほかの後始末が失敗しても、取り込みが止まったままにならないよう分けて呼ぶ
  await runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* SyncRunner).recover();
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("取り込みの後始末ができなかった", cause))),
  );
  // 表示名を持つ前に足した Slack に、表示名を覚えさせる（AI に、事実の中の誰が自分かを渡すため。routing.spec）。取れなくても止めない
  runtime.runFork(
    Effect.gen(function* () {
      yield* (yield* AccountService).fillSlackNames();
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("Slack の表示名を取れなかった", cause))),
  );
  // その前に溜まった足す提案を寄せ先ごとの見直し案にまとめ、計画に入った項目を除く（ADR-0028）。AI を待つので起動は待たせない
  runtime.runFork(
    Effect.gen(function* () {
      yield* (yield* ProposalService).tidyAddProposals();
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("計画にある提案を片付けられなかった", cause))),
  );
  runtime.runFork(
    Effect.gen(function* () {
      yield* (yield* TaskService).refreshAll();
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("優先度を決め直せなかった", cause)), Effect.repeat(Schedule.spaced(REFRESH_EVERY))),
  );
  // 定期の Task は、起動したときと 1 時間おきに、直近の回をまだ作っていなければ作る（recurring-task.spec）
  runtime.runFork(recurringOnce.pipe(Effect.catchCause((cause) => Effect.logWarning("定期の Task を作れなかった", cause)), Effect.repeat(Schedule.spaced(REFRESH_EVERY))));
  // 取り込みは 30 秒おきに見に行く（アカウントごとの間隔と失敗のときの延ばし方は SyncRunner が決める）
  // 取りに行った回があれば画面に知らせる（Task が変わらなくても、取り込みの様子の時刻と回の記録は進むため）
  runtime.runFork(
    syncOnce.pipe(
      Effect.tap((outcomes) => (outcomes.some((outcome) => outcome.result !== "まだ") ? Effect.sync(broadcastChanged) : Effect.void)),
      Effect.catchCause((cause) => Effect.logWarning("取り込めなかった", cause)),
      Effect.repeat(Schedule.spaced(SYNC_TICK)),
    ),
  );
  runtime.runFork(routeOnce(Effect.sync(broadcastChanged)).pipe(Effect.catchCause((cause) => Effect.logWarning("振り分けられなかった", cause)), Effect.repeat(Schedule.spaced(ROUTE_TICK))));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => void runtime.dispose());
