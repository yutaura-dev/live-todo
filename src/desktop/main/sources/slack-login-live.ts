import { app, BrowserWindow, session, shell } from "electron";
import { Effect, Layer, Option, Redacted } from "effect";
import { browserUserAgent, isSlackLoginUrl, teamSessionFrom } from "../../../app/slack-session.js";
import { SlackLogin, type CapturedSlackSession } from "./slack-login.js";

const POLL_INTERVAL_MS = 1000;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

const isHttps = (url: string) => URL.canParse(url) && new URL(url).protocol === "https:";

/**
 * Slack のログイン画面を、アプリ本体とは別の、保存先を持たないセッションで開く（読み取ったあとに何も残さないため）。
 * Node の機能も preload も渡さない。ログインが済んだら、トークンはページの localConfig_v2、Cookie はウィンドウのセッションから読む
 */
const capture = (workspace: string) =>
  new Promise<Option.Option<CapturedSlackSession>>((resolve) => {
    const loginSession = session.fromPartition(`slack-login-${Date.now()}`, { cache: false });
    const userAgent = browserUserAgent(app.userAgentFallback);
    loginSession.setUserAgent(userAgent);
    const window = new BrowserWindow({
      width: 1000,
      height: 760,
      title: "Slack にログイン（live-todo）",
      webPreferences: { session: loginSession, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    // 新しいウィンドウは開かない。Slack のページはこのウィンドウで、ほかの https のページは外部ブラウザで開く
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (isSlackLoginUrl(url)) void window.loadURL(url);
      else if (isHttps(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    // SSO でログインできるよう、https のページへの移動は許す。それ以外の種類の URL は開かない
    window.webContents.on("will-navigate", (event, url) => {
      if (!isHttps(url)) event.preventDefault();
    });

    let finished = false;
    const finish = (result: Option.Option<CapturedSlackSession>) => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      clearTimeout(timeout);
      if (!window.isDestroyed()) window.close();
      void loginSession.clearStorageData();
      resolve(result);
    };
    const timer = setInterval(() => {
      if (window.isDestroyed() || !isSlackLoginUrl(window.webContents.getURL())) return;
      void (async () => {
        const localConfig = (await window.webContents.executeJavaScript("localStorage.getItem('localConfig_v2')").catch(() => null)) as string | null;
        const team = teamSessionFrom(localConfig, workspace);
        if (Option.isNone(team)) return;
        const [cookie] = await loginSession.cookies.get({ domain: "slack.com", name: "d" });
        if (cookie === undefined || cookie.value === "") return;
        finish(
          Option.some({
            token: Redacted.make(team.value.token),
            cookie: Redacted.make(decodeURIComponent(cookie.value)),
            userAgent,
            workspace: team.value.workspace,
            team: team.value.team,
          }),
        );
      })();
    }, POLL_INTERVAL_MS);
    const timeout = setTimeout(() => finish(Option.none()), LOGIN_TIMEOUT_MS);
    window.on("closed", () => finish(Option.none()));
    void window.loadURL(workspace === "" ? "https://slack.com/signin" : `https://${workspace}/`);
  });

export const slackLoginLive = Layer.succeed(SlackLogin, SlackLogin.of({ capture: (workspace) => Effect.promise(() => capture(workspace)) }));
