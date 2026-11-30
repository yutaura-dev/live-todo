import { Fragment, useState } from "react";
import { Button, SourceMarks } from "../../design/components.js";
import type { AccountView, InboxCommand } from "../shared/api.js";

type Kind = "github" | "gmail" | "slack";
const kindOf = (account: AccountView): Kind => {
  const scheme = account.origin.split("://")[0];
  return scheme === "gmail" ? "gmail" : scheme === "slack" ? "slack" : "github";
};

/** 秘匿の値を入れる欄。ブラウザに覚えさせず、画面にも見せない */
function SecretField(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="ui-field">
      {props.label}
      <input className="ui-input" type="password" autoComplete="off" spellCheck={false} value={props.value} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

/**
 * アカウント（GitHub・Gmail・Slack）。GitHub のトークンと Slack のセッションは、ここで入れてもらい、main が確かめて通ったときだけキーチェーンで暗号化して預かる。
 * 預けたものは画面に読み戻さない（renderer にトークンを渡さない。ADR-0002）。入れ直すときは置き換えるだけにする。Gmail の認証は gws が持つ
 */
export function Accounts(props: { accounts: ReadonlyArray<AccountView>; onCommand: (command: InboxCommand) => Promise<string | null> }) {
  const [kind, setKind] = useState<"github" | "gmail" | "slack">("github");
  const [workspace, setWorkspace] = useState("");
  const [userAgent, setUserAgent] = useState("");
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [cookie, setCookie] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const secretMissing = (kind === "github" && token.trim() === "") || (kind === "slack" && (token.trim() === "" || cookie.trim() === ""));
  const add = async () => {
    const name = label.trim() === "" ? key : label.trim();
    const command: InboxCommand =
      kind === "gmail"
        ? { _tag: "AddGmailAccount", key, label: name }
        : kind === "slack"
          ? { _tag: "AddSlackAccount", key, label: name, workspace: workspace.trim(), userAgent: userAgent.trim(), token: token.trim(), cookie: cookie.trim() }
          : { _tag: "AddGitHubAccount", key, label: name, token: token.trim() };
    // 通っても通らなくても、入れたものは画面に残さない（通らなければ貼り付け直してもらう）
    setToken("");
    setCookie("");
    const result = await props.onCommand(command);
    setProblem(result);
    if (result === null) {
      setKey("");
      setLabel("");
    }
  };
  return (
    <section className="ui-settings-section" aria-labelledby="settings-accounts">
      <h2 id="settings-accounts" className="ui-settings-title">
        アカウント
      </h2>
      <p className="ui-sub">外しても、取り込んだ事実と Task は消しません</p>
      <ul className="ui-list">
        {props.accounts.map((account) => (
          <AccountRow key={account.id} account={account} onCommand={props.onCommand} />
        ))}
      </ul>
      {props.accounts.some((account) => account.status === "つないでいる") && (
        <Button size="sm" className="ui-self-start" onClick={() => void props.onCommand({ _tag: "SyncNow" })}>
          今すぐ取り込む
        </Button>
      )}
      <form
        className="ui-stack-4"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <h3>アカウントを足す</h3>
        <label className="ui-field">
          種類
          <select className="ui-input" value={kind} onChange={(event) => setKind(event.target.value === "gmail" ? "gmail" : event.target.value === "slack" ? "slack" : "github")}>
            <option value="github">GitHub</option>
            <option value="gmail">Gmail</option>
            <option value="slack">Slack</option>
          </select>
        </label>
        <label className="ui-field">
          名前（英小文字・数字・ハイフン）
          <input className="ui-input" value={key} onChange={(event) => setKey(event.target.value.trim())} />
        </label>
        <label className="ui-field">
          画面に出す名前
          <input className="ui-input" value={label} onChange={(event) => setLabel(event.target.value)} />
        </label>
        {kind === "github" && <SecretField label="トークン（Personal access token）" value={token} onChange={setToken} />}
        {kind === "slack" && (
          <>
            <div className="ui-notice ui-notice--stack">
              <p className="ui-list-title">会社のワークスペースなら、管理者に確かめてから使ってください</p>
              <p className="ui-sub">
                ブラウザのセッションで、公開されていない API（To-do・Saved）と、検索で直近 14 日のメンション・DM・自分が書いたスレッドへの返信を読みます。私用のワークスペースなら、そのまま使えます
              </p>
            </div>
            <label className="ui-field">
              ワークスペースのドメイン
              <input className="ui-input" placeholder="acme.slack.com" value={workspace} onChange={(event) => setWorkspace(event.target.value)} />
            </label>
            <label className="ui-field">
              セッションを取ったブラウザの User-Agent
              <input className="ui-input" value={userAgent} onChange={(event) => setUserAgent(event.target.value)} />
            </label>
            <SecretField label="セッションのトークン（xoxc-）" value={token} onChange={setToken} />
            <SecretField label="セッションの Cookie（d。xoxd-）" value={cookie} onChange={setCookie} />
            <p className="ui-sub">
              ブラウザの Slack のセッション（xoxc- のトークンと d の Cookie）を入れてください。User-Agent は、そのセッションを取ったブラウザのものと同じにしてください（違うと、全端末がログアウトされることがあります）
            </p>
          </>
        )}
        {kind === "gmail" && <p className="ui-sub">Gmail は gws で読みます。先にターミナルで gws auth login を実行して、読むアカウントでログインしてください（アプリはトークンを持ちません）</p>}
        {problem && (
          <p className="ui-role-problem" role="alert">
            {problem}
          </p>
        )}
        {kind !== "gmail" && <p className="ui-sub">トークン・セッションは、確かめて通ったときだけ、この Mac のキーチェーンで暗号化して預かります。預けたあとは画面に出さず、外すと消します</p>}
        <Button tone="primary" size="sm" type="submit" className="ui-self-start" disabled={key === "" || secretMissing}>
          足してつなぐ
        </Button>
      </form>
    </section>
  );
}

const RECONNECT_HINT: Record<Kind, string> = {
  github: "新しいトークンを入れて、つなぎ直してください",
  slack: "ブラウザの新しいセッション（トークンと Cookie）を入れて、つなぎ直してください",
  gmail: "gws auth login でこのアカウントにログインし直して、つなぎ直してください",
};

function AccountRow(props: { account: AccountView; onCommand: (command: InboxCommand) => Promise<string | null> }) {
  const { account } = props;
  const kind = kindOf(account);
  const syncs = account.syncs ?? [];
  // 種類が 1 つのアカウントで種類の名前（通知・受信トレイ）を出しても、読む手間が増えるだけなので、2 つ以上のときだけ出す
  const named = (sync: { stream: string }, particle: string) => (syncs.length > 1 ? `「${sync.stream}」${particle}` : "");
  const [token, setToken] = useState("");
  const [cookie, setCookie] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const reconnect = async () => {
    const entered = { ...(token.trim() === "" ? {} : { token: token.trim() }), ...(cookie.trim() === "" ? {} : { cookie: cookie.trim() }) };
    setToken("");
    setCookie("");
    setProblem(await props.onCommand({ _tag: "ReconnectAccount", id: account.id, ...entered }));
  };
  return (
    <li className={`ui-list-item${account.status === "外した" ? " ui-list-item--off" : ""}`}>
      <SourceMarks sources={[account.origin.split("://")[0] ?? "github"]} />
      <span className="ui-stack-4">
        <span className="ui-list-title">{account.label}</span>
        <span className={account.status === "つなぎ直しが要る" ? "ui-queue-problem" : "ui-sub"}>
          {account.status}
          {account.problem && `（${account.problem}。${RECONNECT_HINT[kind]}）`}
        </span>
        {syncs.map((sync) => (
          <Fragment key={sync.id}>
            {account.status === "つないでいる" && sync.failure && (
              <span className="ui-queue-problem" role="alert">
                {named(sync, "を ")}
                {sync.failure.failures} 回続けて取り込めていません（{sync.failure.reason}）。しばらくすると、もう一度取りに行きます
              </span>
            )}
            {account.status === "つないでいる" && sync.status === "止めている" && (
              <span className="ui-queue-problem" role="alert">
                {named(sync, "の")}取り込みを止めています。範囲や権限を直してから、つなぎ直すと続きから取り込みます
              </span>
            )}
            {sync.status === "ユーザー待ち" && (
              <span className="ui-stack-4" role="alert">
                <span className="ui-queue-problem">{named(sync, "で")}一度にたくさん消えました。権限や範囲が変わって、消えたように見えているだけかもしれません。確かめるまで反映していません</span>
                <span className="ui-row">
                  <Button size="sm" onClick={() => void props.onCommand({ _tag: "ConfirmRemoval", id: sync.id })}>
                    消えたことにする
                  </Button>
                  <Button size="sm" tone="quiet" onClick={() => void props.onCommand({ _tag: "RejectRemoval", id: sync.id })}>
                    間違いなので止める
                  </Button>
                </span>
              </span>
            )}
          </Fragment>
        ))}
      </span>
      {(account.status === "つなぎ直しが要る" || (account.status === "つないでいる" && syncs.some((sync) => sync.status === "止めている"))) && (
        <span className="ui-stack-4">
          {kind === "github" && <SecretField label={`${account.label} の新しいトークン`} value={token} onChange={setToken} />}
          {kind === "slack" && (
            <>
              <SecretField label={`${account.label} の新しいセッションのトークン（xoxc-）`} value={token} onChange={setToken} />
              <SecretField label={`${account.label} の新しいセッションの Cookie（d。xoxd-）`} value={cookie} onChange={setCookie} />
            </>
          )}
          {problem && (
            <span className="ui-role-problem" role="alert">
              {problem}
            </span>
          )}
          <Button size="sm" className="ui-self-start" onClick={() => void reconnect()}>
            つなぎ直す
          </Button>
        </span>
      )}
      {account.status !== "外した" && (
        <Button size="sm" tone="quiet" onClick={() => void props.onCommand({ _tag: "RemoveAccount", id: account.id })}>
          外す
        </Button>
      )}
    </li>
  );
}
