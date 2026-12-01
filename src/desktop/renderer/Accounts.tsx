import { Fragment, useEffect, useRef, useState } from "react";
import { Button, Icon, Menu, SourceMarks, Spinner, Steps } from "../../design/components.js";
import type { AccountCommand, AccountReply, AccountView, InboxCommand, Reply } from "../shared/api.js";
import { ModalDialog } from "./ModalDialog.js";

type Source = "github" | "gmail" | "slack";
type Connection = Extract<AccountReply, { _tag: "Connection" }>;
type ScopePreview = Extract<AccountReply, { _tag: "ScopePreview" }>;
type RemovalPreview = Extract<AccountReply, { _tag: "RemovalPreview" }>;
type OnCommand = (command: InboxCommand) => Promise<string | null>;
type OnAccount = (command: AccountCommand) => Promise<Reply<AccountReply>>;

const sourceOf = (account: AccountView): Source => {
  const scheme = account.origin.split("://")[0];
  return scheme === "gmail" ? "gmail" : scheme === "slack" ? "slack" : "github";
};

const ADD_STEPS = ["種類を選ぶ", "つなぐ", "範囲と名前"];

/** つなぎ方を選ぶ前に見せる（何を用意すればよいかが、選んでから分かって戻る手間をなくす）。ここに足すのは、つなぐ実装があるものだけ */
const SOURCES: ReadonlyArray<{ source: Source; name: string; how: string }> = [
  { source: "github", name: "GitHub", how: "GitHub で作ったトークンを貼り付ける" },
  { source: "slack", name: "Slack", how: "アプリが開くログイン画面でログインする" },
  { source: "gmail", name: "Gmail", how: "ブラウザで Google にサインインする" },
];

/** デザインにあるが、作り直しのアプリにまだ取り込みがないもの。何を用意すればよいかは先に見せ、選べないようにする */
const UPCOMING: ReadonlyArray<{ source: string; name: string; how: string }> = [
  { source: "outlook", name: "Outlook・Teams", how: "表示されたコードを Microsoft のページに入れる（Entra ID に登録したアプリが要る）" },
  { source: "notion", name: "Notion", how: "アプリが開くログイン画面でログインする" },
];

const SECRET_NAME: Record<Source, string> = { github: "トークン", slack: "セッション", gmail: "ログイン" };
const GITHUB_TOKEN_PAGE = "https://github.com/settings/personal-access-tokens/new";

export const needsAttention = (account: AccountView) =>
  account.status === "つなぎ直しが要る" ||
  (account.status === "つないでいる" && (account.syncs ?? []).some((sync) => sync.failure !== undefined || sync.status === "ユーザー待ち" || sync.status === "止めている"));

/** owner/repo・owner/* の形に当てはまるか（main の repository-filter と同じ決まり。画面で数を見せるためだけに使う） */
const matches = (patterns: ReadonlyArray<string>, repository: string) => {
  const [owner, repo] = repository.toLowerCase().split("/");
  return patterns.some((pattern) => {
    const [patternOwner, patternRepo] = pattern.trim().toLowerCase().split("/");
    return patternOwner === owner && (patternRepo === "*" || patternRepo === repo);
  });
};
const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

type Dialog =
  | { kind: "add"; step: "選ぶ" }
  | { kind: "add"; step: "つなぐ"; source: Source }
  | { kind: "add"; step: "範囲と名前" | "同じアカウント"; connection: Connection }
  | { kind: "reconnect"; account: AccountView }
  | { kind: "scope"; account: AccountView }
  | { kind: "remove"; account: AccountView; preview: RemovalPreview | null };

/**
 * アカウント（account.spec）。足す・つなぎ直す・範囲を変える・外すは、それぞれダイアログで行う。
 * トークン・セッションは画面で入れてもらうが、main が確かめて、足すときだけキーチェーンで暗号化して預かる。預けたものは画面に読み戻さない（ADR-0002）
 */
export function Accounts(props: { accounts: ReadonlyArray<AccountView>; onCommand: OnCommand; onAccount: OnAccount }) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  const connected = (connection: Connection) =>
    setDialog({ kind: "add", step: connection.same === null ? "範囲と名前" : "同じアカウント", connection });
  const forget = (connection: Connection) => void props.onCommand({ _tag: "CancelAddAccount", pendingId: connection.pendingId });
  const openRemove = async (account: AccountView) => {
    const reply = await props.onAccount({ _tag: "RemovalPreview", id: account.id });
    setDialog({ kind: "remove", account, preview: reply.ok && reply.value._tag === "RemovalPreview" ? reply.value : null });
  };

  return (
    <section id="settings-アカウント" className="ui-settings-section" aria-labelledby="settings-accounts">
      <div className="ui-row ui-row--split">
        <div className="ui-stack-4">
          <h2 id="settings-accounts" className="ui-settings-title">
            アカウント
          </h2>
          <p className="ui-sub">外しても、取り込んだ事実と Task は消しません</p>
        </div>
        <Button size="sm" onClick={() => setDialog({ kind: "add", step: "選ぶ" })}>
          <Icon name="plus" size={14} />
          アカウントを足す
        </Button>
      </div>
      <ul className="ui-list">
        {props.accounts.map((account) => (
          <AccountItem
            key={account.id}
            account={account}
            onCommand={props.onCommand}
            onReconnect={() => setDialog({ kind: "reconnect", account })}
            onScope={() => setDialog({ kind: "scope", account })}
            onRemove={() => void openRemove(account)}
            onRestore={() => setDialog({ kind: "add", step: "つなぐ", source: sourceOf(account) })}
          />
        ))}
      </ul>
      {dialog?.kind === "add" && dialog.step === "選ぶ" && <ChooseSource onClose={close} onNext={(source) => setDialog({ kind: "add", step: "つなぐ", source })} />}
      {dialog?.kind === "add" && dialog.step === "つなぐ" && (
        <Connect source={dialog.source} onAccount={props.onAccount} onConnected={connected} onBack={() => setDialog({ kind: "add", step: "選ぶ" })} onClose={close} />
      )}
      {dialog?.kind === "add" && dialog.step === "範囲と名前" && (
        <ScopeAndName
          connection={dialog.connection}
          onCommand={props.onCommand}
          onAccount={props.onAccount}
          onDone={close}
          onBack={() => {
            forget(dialog.connection);
            setDialog({ kind: "add", step: "つなぐ", source: dialog.connection.source });
          }}
          onClose={() => {
            forget(dialog.connection);
            close();
          }}
        />
      )}
      {dialog?.kind === "add" && dialog.step === "同じアカウント" && (
        <SameAccount
          connection={dialog.connection}
          accounts={props.accounts}
          onCommand={props.onCommand}
          onDone={close}
          onScope={(account) => {
            forget(dialog.connection);
            setDialog({ kind: "scope", account });
          }}
          onClose={() => {
            forget(dialog.connection);
            close();
          }}
        />
      )}
      {dialog?.kind === "reconnect" && <Reconnect account={dialog.account} onCommand={props.onCommand} onClose={close} />}
      {dialog?.kind === "scope" && <ScopeDialog account={dialog.account} onCommand={props.onCommand} onAccount={props.onAccount} onClose={close} />}
      {dialog?.kind === "remove" && <RemoveDialog account={dialog.account} preview={dialog.preview} onCommand={props.onCommand} onClose={close} />}
    </section>
  );
}

const RECONNECT_HINT: Record<Source, string> = {
  github: "新しいトークンを入れて、つなぎ直してください",
  slack: "Slack にログインし直して、つなぎ直してください",
  gmail: "Google にサインインし直して、つなぎ直してください",
};

function AccountItem(props: { account: AccountView; onCommand: OnCommand; onReconnect: () => void; onScope: () => void; onRemove: () => void; onRestore: () => void }) {
  const { account } = props;
  const source = sourceOf(account);
  const removed = account.status === "外した";
  const reconnect = account.status === "つなぎ直しが要る";
  const connected = account.status === "つないでいる";
  const syncs = account.syncs ?? [];
  // 種類が 1 つのアカウントで種類の名前（通知・受信トレイ）を出しても、読む手間が増えるだけなので、2 つ以上のときだけ出す
  const named = (sync: { stream: string }, particle: string) => (syncs.length > 1 ? `「${sync.stream}」${particle}` : "");
  const stopped = connected && syncs.some((sync) => sync.status === "止めている");
  const failing = connected && syncs.some((sync) => sync.failure !== undefined);
  return (
    <li className={`ui-list-item ui-account${removed ? " ui-list-item--off" : ""}`}>
      <SourceMarks sources={[source]} size={20} />
      <div className="ui-stack-4">
        <p>
          <span className="ui-list-title">{account.label}</span> <span className="ui-sub">{account.who}</span>
        </p>
        {reconnect ? (
          <>
            <p className="ui-queue-problem">つなぎ直しが要る（{account.problem}）</p>
            <p className="ui-sub">取り込み・見張りを止めています。{RECONNECT_HINT[source]}</p>
          </>
        ) : removed ? (
          <p className="ui-sub">外した・取り込んだ事実と Task は残っています</p>
        ) : (
          <p className="ui-sub">{account.scopeText}</p>
        )}
        {syncs.map((sync) => (
          <Fragment key={sync.id}>
            {connected && sync.status === "止めている" && (
              <p className="ui-queue-problem" role="alert">
                {named(sync, "の")}取り込みを止めています。範囲や権限を直してから、つなぎ直すと続きから取り込みます
              </p>
            )}
            {connected && sync.failure && (
              <div className="ui-account-trouble" role="alert">
                <p className="ui-queue-problem">
                  <Icon name="warn" size={14} />
                  取り込めていない
                </p>
                <p className="ui-sub">
                  {named(sync, "を ")}
                  {sync.failure.failures} 回続けて取り込めていません（{sync.failure.reason}
                  {sync.failure.code === null ? "" : `: ${sync.failure.code}`}）。
                  {sync.failure.recovers === "待てば直る" ? "しばらくすると、もう一度取りに行きます" : "待っても直らないかもしれません。続くときは、アプリの直しが要ります"}
                </p>
              </div>
            )}
            {sync.status === "ユーザー待ち" && (
              <div className="ui-account-trouble" role="alert">
                <p className="ui-queue-problem">
                  <Icon name="warn" size={14} />
                  一度に大量に消えた
                </p>
                <p className="ui-sub">{named(sync, "で")}一度にたくさん消えました。権限や範囲が変わって、消えたように見えているだけかもしれません。確かめるまで反映していません</p>
                <div className="ui-row">
                  <Button size="sm" onClick={() => void props.onCommand({ _tag: "ConfirmRemoval", id: sync.id })}>
                    消えたことにする
                  </Button>
                  <Button size="sm" onClick={() => void props.onCommand({ _tag: "RejectRemoval", id: sync.id })}>
                    反映しない
                  </Button>
                </div>
              </div>
            )}
          </Fragment>
        ))}
      </div>
      <div className="ui-row ui-row--end">
        {(reconnect || stopped) && (
          <Button tone="primary" size="sm" onClick={props.onReconnect}>
            つなぎ直す
          </Button>
        )}
        {failing && (
          <Button tone="primary" size="sm" onClick={() => void props.onCommand({ _tag: "SyncNow" })}>
            今すぐ取り込む
          </Button>
        )}
        {removed ? (
          <Button size="sm" onClick={props.onRestore}>
            戻す
          </Button>
        ) : (
          <Menu
            label={`${account.label}の操作`}
            items={[...(source === "github" || account.canvas !== null ? [{ label: "取り込む範囲を変える", onSelect: props.onScope }] : []), { label: "外す", tone: "danger" as const, onSelect: props.onRemove }]}
          />
        )}
      </div>
    </li>
  );
}

function Footer(props: { back: { label: string; onClick: () => void }; children?: React.ReactNode }) {
  return (
    <div className="ui-row ui-row--end">
      <Button tone="quiet" onClick={props.back.onClick}>
        {props.back.label}
      </Button>
      {props.children}
    </div>
  );
}

function InlineProblem(props: { text: string; sub?: string }) {
  return (
    <div className="ui-inline-problem" role="alert">
      <p className="ui-queue-problem">
        <Icon name="warn" size={14} />
        {props.text}
      </p>
      {props.sub && <p className="ui-sub">{props.sub}</p>}
    </div>
  );
}

function ChooseSource(props: { onClose: () => void; onNext: (source: Source) => void }) {
  const [selected, setSelected] = useState<Source | null>(null);
  return (
    <ModalDialog
      title="アカウントを足す"
      wide
      lead={<Steps steps={ADD_STEPS} current={0} />}
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "やめる", onClick: props.onClose }}>
          <Button tone="primary" disabled={selected === null} onClick={() => selected && props.onNext(selected)}>
            次へ
          </Button>
        </Footer>
      }
    >
      <fieldset className="ui-choices">
        <legend className="ui-visually-hidden">どのツールのアカウントか</legend>
        {SOURCES.map((source) => (
          <label key={source.source} className="ui-choice">
            <input type="radio" name="add-source" checked={selected === source.source} onChange={() => setSelected(source.source)} />
            {/* 名前を続けて書くので、印は読み上げない（「事実の取得元」が選択肢の名前の頭に入らないように） */}
            <span aria-hidden="true">
              <SourceMarks sources={[source.source]} size={20} />
            </span>
            <span className="ui-stack-4">
              <span className="ui-list-title">{source.name}</span>
              <span className="ui-sub">{source.how}</span>
            </span>
          </label>
        ))}
        {UPCOMING.map((source) => (
          <label key={source.source} className="ui-choice ui-choice--disabled">
            <input type="radio" name="add-source" disabled />
            <span aria-hidden="true">
              <SourceMarks sources={[source.source]} size={20} />
            </span>
            <span className="ui-stack-4">
              <span className="ui-list-title">{source.name}</span>
              <span className="ui-sub">{source.how}</span>
              <span className="ui-sub">準備中（まだつなげません）</span>
            </span>
          </label>
        ))}
      </fieldset>
      {selected === "slack" && (
        <div className="ui-notice ui-notice--stack">
          <p className="ui-list-title">会社のワークスペースなら、管理者に確かめてから使ってください</p>
          <p className="ui-sub">
            ブラウザのセッションで、公開されていない API（To-do・Saved）と、検索で直近 14 日のメンション・DM・自分が書いたスレッドへの返信を読みます。私用のワークスペースなら、そのまま使えます
          </p>
        </div>
      )}
    </ModalDialog>
  );
}

/** 入れた値は画面に残さず、ブラウザにも覚えさせない。「表示する」で貼り付けた値を確かめられる */
function SecretInput(props: { id: string; label: string; value: string; invalid?: boolean; help?: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="ui-field">
      <label htmlFor={props.id}>{props.label}</label>
      <div className="ui-secret-input">
        <input
          id={props.id}
          className="ui-input"
          type={shown ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          value={props.value}
          aria-invalid={props.invalid === true}
          {...(props.help ? { "aria-describedby": `${props.id}-help` } : {})}
          {...(props.autoFocus ? { "data-autofocus": true } : {})}
          onChange={(event) => props.onChange(event.target.value)}
        />
        <Button size="sm" tone="quiet" onClick={() => setShown((value) => !value)}>
          {shown ? "隠す" : "表示する"}
        </Button>
      </div>
      {props.help && (
        <p id={`${props.id}-help`} className="ui-sub">
          {props.help}
        </p>
      )}
    </div>
  );
}

function KeychainNote(props: { what: string }) {
  return (
    <p className="ui-keychain">
      <Icon name="lock" size={14} />
      {props.what}は、この Mac のキーチェーンで暗号化して保存します。保存したあとは画面に出さず、外すと消します
    </p>
  );
}

const TOKEN_HELP = "要る権限（読むだけ）: Pull requests・Issues・Checks・Commit statuses・Metadata。fine-grained でも classic でも使えます";

function Connect(props: { source: Source; onAccount: OnAccount; onConnected: (connection: Connection) => void; onBack: () => void; onClose: () => void }) {
  if (props.source === "github") return <ConnectGitHub {...props} />;
  if (props.source === "slack") return <ConnectSlack {...props} />;
  return <ConnectGmail {...props} />;
}

type ConnectProps = { onAccount: OnAccount; onConnected: (connection: Connection) => void; onBack: () => void; onClose: () => void };

const asConnection = (reply: Reply<AccountReply>): Connection | string => (reply.ok ? (reply.value._tag === "Connection" ? reply.value : "思っていない返事が届きました") : reply.reason);

function ConnectGitHub(props: ConnectProps) {
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    const result = asConnection(await props.onAccount({ _tag: "ConnectGitHub", token: token.trim() }));
    // 通っても通らなくても、入れたトークンは画面に残さない（main が足すまで持つ。通らなければ貼り付け直してもらう）
    setToken("");
    setChecking(false);
    if (typeof result === "string") setProblem(result);
    else props.onConnected(result);
  };
  return (
    <ModalDialog
      title="GitHub をつなぐ"
      wide
      lead={<Steps steps={ADD_STEPS} current={1} />}
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "戻る", onClick: props.onBack }}>
          <Button tone="primary" disabled={token.trim() === "" || checking} onClick={() => void check()}>
            {checking ? "確かめています…" : problem !== null ? "もう一度確かめる" : "確かめて次へ"}
          </Button>
        </Footer>
      }
    >
      <SecretInput id="add-github-token" label="トークン（Personal access token）" value={token} invalid={problem !== null} help={TOKEN_HELP} onChange={setToken} autoFocus />
      <a className="ui-button ui-button--secondary ui-button--sm ui-self-start" href={GITHUB_TOKEN_PAGE} target="_blank" rel="noreferrer">
        <Icon name="open" size={14} />
        GitHub でトークンを作る
      </a>
      {problem !== null && <InlineProblem text={problem} />}
      <KeychainNote what="トークン" />
    </ModalDialog>
  );
}

function SlackManualFields(props: { workspace?: boolean; onSubmit: (input: { workspace: string; userAgent: string; token: string; cookie: string }) => void; submitting: boolean; submitLabel: string }) {
  const [workspace, setWorkspace] = useState("");
  const [userAgent, setUserAgent] = useState("");
  const [token, setToken] = useState("");
  const [cookie, setCookie] = useState("");
  const ready = (props.workspace === false || workspace.trim() !== "") && (props.workspace === false || userAgent.trim() !== "") && token.trim() !== "" && cookie.trim() !== "";
  return (
    <div className="ui-stack-8">
      {props.workspace !== false && (
        <>
          <div className="ui-field">
            <label htmlFor="slack-workspace">ワークスペースのドメイン</label>
            <input id="slack-workspace" className="ui-input" placeholder="acme.slack.com" value={workspace} onChange={(event) => setWorkspace(event.target.value)} />
          </div>
          <div className="ui-field">
            <label htmlFor="slack-user-agent">セッションを取ったブラウザの User-Agent</label>
            <input id="slack-user-agent" className="ui-input" value={userAgent} onChange={(event) => setUserAgent(event.target.value)} />
            <p className="ui-sub">セッションを取ったブラウザのものと同じにしてください（違うと、全端末がログアウトされることがあります）</p>
          </div>
        </>
      )}
      <SecretInput id="slack-token" label="セッションのトークン（xoxc-）" value={token} onChange={setToken} />
      <SecretInput id="slack-cookie" label="セッションの Cookie（d。xoxd-）" value={cookie} onChange={setCookie} />
      <Button
        size="sm"
        className="ui-self-start"
        disabled={!ready || props.submitting}
        onClick={() => {
          props.onSubmit({ workspace: workspace.trim(), userAgent: userAgent.trim(), token: token.trim(), cookie: cookie.trim() });
          setToken("");
          setCookie("");
        }}
      >
        {props.submitting ? "確かめています…" : props.submitLabel}
      </Button>
    </div>
  );
}

function ConnectSlack(props: ConnectProps) {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const started = useRef(false);
  const run = async (command: AccountCommand) => {
    setWaiting(true);
    setProblem(null);
    const result = asConnection(await props.onAccount(command));
    setWaiting(false);
    if (typeof result === "string") setProblem(result);
    else props.onConnected(result);
  };
  // 開発時の StrictMode で 2 回呼ばれても、ログイン画面を 2 つ開かないようにする
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run({ _tag: "ConnectSlack", workspace: "" });
  }, []);
  return (
    <ModalDialog
      title="Slack にログインする"
      wide
      lead={<Steps steps={ADD_STEPS} current={1} />}
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "やめる", onClick: props.onClose }}>
          <Button disabled={waiting} onClick={() => void run({ _tag: "ConnectSlack", workspace: "" })}>
            ログイン画面をもう一度開く
          </Button>
        </Footer>
      }
    >
      {waiting && !manual && (
        <div className="ui-await">
          <Spinner label="ログインを待っています" />
          <p>Slack のログイン画面を別の窓で開きました。ログインが済むと、自動で次へ進みます</p>
          <p className="ui-sub">Google でのログインは使えません。メールアドレスと確認コードでログインしてください</p>
        </div>
      )}
      {problem !== null && <InlineProblem text={problem} />}
      <p className="ui-sub">このアプリ専用のログインになり、ふだんのブラウザのログインには影響しません</p>
      {manual ? (
        <SlackManualFields submitting={waiting} submitLabel="確かめて次へ" onSubmit={(input) => void run({ _tag: "ConnectSlackManually", ...input })} />
      ) : (
        <button type="button" className="ui-text-button ui-self-start" onClick={() => setManual(true)}>
          セッションを手で入れる
        </button>
      )}
    </ModalDialog>
  );
}

function ConnectGmail(props: ConnectProps) {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (signIn: boolean) => {
    setWaiting(true);
    setProblem(null);
    const result = asConnection(await props.onAccount({ _tag: "ConnectGmail", signIn }));
    setWaiting(false);
    if (typeof result === "string") setProblem(result);
    else props.onConnected(result);
  };
  return (
    <ModalDialog
      title="Google にサインインする"
      wide
      lead={<Steps steps={ADD_STEPS} current={1} />}
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "戻る", onClick: props.onBack }}>
          <Button disabled={waiting} onClick={() => void run(false)}>
            もうサインインしてある
          </Button>
        </Footer>
      }
    >
      <p>ブラウザで Google のサインインを開きます。読みたいアカウントでサインインしてください</p>
      <p className="ui-sub">Gmail は gws で読みます。ログインは gws が持ち、アプリはトークンを持ちません</p>
      {waiting ? (
        <div className="ui-await">
          <Spinner label="サインインを待っています" />
        </div>
      ) : (
        <Button tone="primary" className="ui-self-start" data-autofocus onClick={() => void run(true)}>
          Google にサインインする
        </Button>
      )}
      {problem !== null && <InlineProblem text={problem} />}
    </ModalDialog>
  );
}

// 初めの取り込みは、開いているものだけ（sync.spec）。Source ごとに何が「開いている」かを書く
const FIRST_SYNC: Record<Source, string> = {
  github: "初めは、今開いているもの（開いている PR・レビュー依頼）だけを取り込みます。過去のものはまとめて取り込みません",
  slack: "初めは、To-do と Saved に今あるものだけを取り込みます。過去のものはまとめて取り込みません",
  gmail: "初めは、受信トレイの未読のものだけを取り込みます。過去のものはまとめて取り込みません",
};

function RepositoryScope(props: { mode: "all" | "selected"; text: string; onMode: (mode: "all" | "selected") => void; onText: (text: string) => void; preview: React.ReactNode }) {
  return (
    <fieldset className="ui-choices">
      <legend className="ui-field-legend">取り込む範囲</legend>
      <label className="ui-choice ui-choice--plain">
        <input type="radio" name="scope-mode" checked={props.mode === "all"} onChange={() => props.onMode("all")} />
        <span className="ui-list-title">自分が関わる PR・issue すべて</span>
      </label>
      <div className="ui-choice ui-choice--plain">
        <input id="scope-selected" type="radio" name="scope-mode" checked={props.mode === "selected"} onChange={() => props.onMode("selected")} />
        <span className="ui-stack-8">
          <label htmlFor="scope-selected" className="ui-list-title">
            選んだ組織・リポジトリだけ
          </label>
          <label className="ui-visually-hidden" htmlFor="scope-repositories">
            リポジトリの形（1 行に 1 つ）
          </label>
          <textarea
            id="scope-repositories"
            className="ui-textarea"
            placeholder="acme/*"
            value={props.text}
            onChange={(event) => {
              props.onText(event.target.value);
              props.onMode("selected");
            }}
          />
          <span className="ui-sub">owner/repo か owner/*（組織のすべて）を、1 行に 1 つ書きます</span>
          {props.preview}
        </span>
      </div>
    </fieldset>
  );
}

/** Slack で取り込むもの。To-do・Saved とメンション・DM・返信は Task のもとなのでいつも取り込み、canvas だけを選べる（account.spec の changeScope） */
function SlackStreams(props: { canvas: boolean; onCanvas: (canvas: boolean) => void }) {
  return (
    <fieldset className="ui-choices">
      <legend className="ui-field-legend">取り込むもの</legend>
      <label className="ui-choice ui-choice--plain">
        <input type="checkbox" checked disabled />
        <span className="ui-stack-4">
          <span className="ui-list-title">To-do・Saved（自分で残したメッセージ）と、メンション・DM・返信</span>
          <span className="ui-sub">いつも取り込みます</span>
        </span>
      </label>
      <label className="ui-choice ui-choice--plain">
        <input type="checkbox" checked={props.canvas} onChange={(event) => props.onCanvas(event.target.checked)} />
        <span className="ui-stack-4">
          <span className="ui-list-title">自分が入っている会話に共有された canvas（huddle の議事録を含む）</span>
          <span className="ui-sub">To-do の手がかりになりますが、ワークスペースによっては取れません（Enterprise Grid など）</span>
        </span>
      </label>
    </fieldset>
  );
}

function ScopeAndName(props: { connection: Connection; onCommand: OnCommand; onAccount: OnAccount; onDone: () => void; onBack: () => void; onClose: () => void }) {
  const { connection } = props;
  const [label, setLabel] = useState(connection.suggestedLabel);
  const [canvas, setCanvas] = useState(true);
  const [mode, setMode] = useState<"all" | "selected">("all");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [repositories, setRepositories] = useState<ReadonlyArray<string> | null>(null);
  const requested = useRef(false);
  const patterns = linesOf(text);
  const matched = repositories === null ? null : repositories.filter((repository) => matches(patterns, repository));
  // 一覧は範囲を選んだときに初めて頼む（つなぐ段で取りに行くと、リポジトリが多いアカウントで待たせるため）
  useEffect(() => {
    if (mode !== "selected" || requested.current || connection.source !== "github") return;
    requested.current = true;
    void props.onAccount({ _tag: "PendingRepositories", pendingId: connection.pendingId }).then((reply) => setRepositories(reply.ok && reply.value._tag === "Repositories" ? reply.value.names : []));
  }, [mode]);
  const add = async () => {
    setAdding(true);
    const result = await props.onCommand({
      _tag: "FinishAddAccount",
      pendingId: connection.pendingId,
      label: label.trim(),
      repositories: connection.source === "github" && mode === "selected" ? patterns : null,
      ...(connection.source === "slack" ? { canvas } : {}),
    });
    setAdding(false);
    if (result === null) props.onDone();
    else setProblem(result);
  };
  return (
    <ModalDialog
      title="範囲と名前を決める"
      wide
      lead={<Steps steps={ADD_STEPS} current={2} />}
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "戻る", onClick: props.onBack }}>
          <Button tone="primary" disabled={adding || (mode === "selected" && patterns.length === 0)} onClick={() => void add()}>
            {adding ? "足しています…" : "足して取り込み始める"}
          </Button>
        </Footer>
      }
    >
      <p className="ui-connected">
        <Icon name="check" size={14} />
        {connection.who} としてつながりました
      </p>
      <div className="ui-field">
        <label htmlFor="account-label">画面に出す名前</label>
        <input id="account-label" className="ui-input" value={label} data-autofocus onChange={(event) => setLabel(event.target.value)} />
        <p className="ui-sub">つないだアカウントの名前から入れました。会社用・私用など、見分けやすい名前に変えられます</p>
      </div>
      {connection.source === "github" && (
        <RepositoryScope
          mode={mode}
          text={text}
          onMode={setMode}
          onText={setText}
          preview={
            mode === "selected" &&
            patterns.length > 0 &&
            (matched === null ? (
              <span className="ui-sub">当てはまるリポジトリを数えています</span>
            ) : (
              <span className="ui-sub">
                当てはまるリポジトリ {matched.length}
                {matched.length > 0 && `（${matched.slice(0, 3).join("・")}${matched.length > 3 ? " ほか" : ""}）`}
              </span>
            ))
          }
        />
      )}
      {connection.source === "slack" && <SlackStreams canvas={canvas} onCanvas={setCanvas} />}
      <p className="ui-sub">{FIRST_SYNC[connection.source]}</p>
      {problem !== null && <InlineProblem text={problem} />}
    </ModalDialog>
  );
}

function SameAccount(props: { connection: Connection; accounts: ReadonlyArray<AccountView>; onCommand: OnCommand; onDone: () => void; onScope: (account: AccountView) => void; onClose: () => void }) {
  const { connection } = props;
  const same = connection.same;
  const [problem, setProblem] = useState<string | null>(null);
  if (same === null) return null;
  const existing = props.accounts.find((account) => account.id === same.id);
  const card = (
    <div className="ui-account-card">
      <SourceMarks sources={[connection.source]} size={20} />
      <div className="ui-stack-4">
        <p className="ui-list-title">{same.label}</p>
        <p className="ui-sub">
          {connection.who}・{same.status}
        </p>
      </div>
    </div>
  );
  if (same.status === "外した") {
    const restore = async () => {
      // 前に決めていた範囲のまま戻す（戻すときに範囲を聞き直さない）
      const result = await props.onCommand({
        _tag: "FinishAddAccount",
        pendingId: connection.pendingId,
        label: connection.suggestedLabel,
        repositories: existing?.repositories ?? null,
        ...(existing?.canvas == null ? {} : { canvas: existing.canvas }),
      });
      if (result === null) props.onDone();
      else setProblem(result);
    };
    return (
      <ModalDialog
        title="前に外したアカウントです"
        wide
        lead={<Steps steps={ADD_STEPS} current={1} />}
        onClose={props.onClose}
        footer={
          <Footer back={{ label: "やめる", onClick: props.onClose }}>
            <Button tone="primary" onClick={() => void restore()}>
              戻して取り込み始める
            </Button>
          </Footer>
        }
      >
        {card}
        <p>戻すと、前の事実・Task・見張りの記録を引き継いで、外した時点の続きから取り込みます。</p>
        {problem !== null && <InlineProblem text={problem} />}
      </ModalDialog>
    );
  }
  return (
    <ModalDialog
      title="もう足しているアカウントです"
      wide
      lead={<Steps steps={ADD_STEPS} current={1} />}
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "閉じる", onClick: props.onClose }}>
          {connection.source === "github" && existing !== undefined && (
            <Button tone="primary" onClick={() => props.onScope(existing)}>
              {same.label} の範囲を変える
            </Button>
          )}
        </Footer>
      }
    >
      {card}
      <p>同じアカウントは 1 つだけ足せます。{connection.source === "github" ? "取り込むリポジトリを増やしたいなら、このアカウントの範囲を変えてください。" : ""}</p>
    </ModalDialog>
  );
}

function Reconnect(props: { account: AccountView; onCommand: OnCommand; onClose: () => void }) {
  const { account } = props;
  const source = sourceOf(account);
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [manual, setManual] = useState(false);
  const send = async (command: InboxCommand) => {
    setSending(true);
    const result = await props.onCommand(command);
    setSending(false);
    setToken("");
    if (result === null) props.onClose();
    else setProblem(result);
  };
  const reason =
    account.status === "つなぎ直しが要る"
      ? source === "gmail"
        ? `Gmail を読めなくなりました（${account.problem}）`
        : `保存していた${SECRET_NAME[source]}が通らなくなりました（${account.problem}）`
      : "取り込みを止めています。範囲や権限を直してから、つなぎ直すと続きから取り込みます";
  return (
    <ModalDialog
      title={`${account.label} をつなぎ直す`}
      wide
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "やめる", onClick: props.onClose }}>
          {source === "github" && (
            <Button tone="primary" disabled={sending} onClick={() => void send({ _tag: "ReconnectAccount", id: account.id, ...(token.trim() === "" ? {} : { token: token.trim() }) })}>
              {sending ? "確かめています…" : token.trim() === "" ? "確かめ直す" : "確かめて置き換える"}
            </Button>
          )}
          {source === "slack" && account.status === "つないでいる" && (
            <Button disabled={sending} onClick={() => void send({ _tag: "ReconnectAccount", id: account.id })}>
              確かめ直す
            </Button>
          )}
          {source === "slack" && (
            <Button tone="primary" disabled={sending} onClick={() => void send({ _tag: "ReconnectSlackWithLogin", id: account.id })}>
              {sending ? "ログインを待っています…" : "Slack にログインし直す"}
            </Button>
          )}
          {source === "gmail" && (
            <Button tone="primary" disabled={sending} onClick={() => void send({ _tag: "ReconnectAccount", id: account.id })}>
              {sending ? "確かめています…" : "確かめ直す"}
            </Button>
          )}
        </Footer>
      }
    >
      <InlineProblem
        text={reason}
        sub={
          source === "gmail"
            ? "ターミナルで gws auth login を実行して、このアカウントでサインインし直してから、確かめ直してください。取り込み・見張りは、止めたところの続きから始めます"
            : `新しい${SECRET_NAME[source]}を入れると、前の${SECRET_NAME[source]}と置き換えます。入れなければ、預かっている${SECRET_NAME[source]}で確かめ直します。取り込み・見張りは、止めたところの続きから始めます`
        }
      />
      {source === "github" && <SecretInput id="reconnect-github-token" label="トークン（Personal access token）" value={token} help={TOKEN_HELP} onChange={setToken} autoFocus />}
      {source === "slack" &&
        (manual ? (
          <SlackManualFields
            workspace={false}
            submitting={sending}
            submitLabel="確かめて置き換える"
            onSubmit={(input) => void send({ _tag: "ReconnectAccount", id: account.id, token: input.token, cookie: input.cookie })}
          />
        ) : (
          <button type="button" className="ui-text-button ui-self-start" onClick={() => setManual(true)}>
            セッションを手で入れる
          </button>
        ))}
      {problem !== null && <InlineProblem text={problem} />}
      {source !== "gmail" && <KeychainNote what={SECRET_NAME[source]} />}
    </ModalDialog>
  );
}

function SlackScopeDialog(props: { account: AccountView; onCommand: OnCommand; onAccount: OnAccount; onClose: () => void }) {
  const { account } = props;
  const before = account.canvas !== false;
  const [canvas, setCanvas] = useState(before);
  const [removedFacts, setRemovedFacts] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef(0);
  useEffect(() => {
    if (canvas === before) return setRemovedFacts(0);
    // 入れ替えているあいだに届いた古い答えで、新しい数を上書きしない
    const request = ++latest.current;
    void props.onAccount({ _tag: "ScopePreview", id: account.id, repositories: null, canvas }).then((reply) => {
      if (request !== latest.current) return;
      if (reply.ok && reply.value._tag === "ScopePreview") setRemovedFacts(reply.value.removedFacts);
      else if (!reply.ok) setProblem(reply.reason);
    });
  }, [canvas]);
  const narrows = before && !canvas;
  const save = async () => {
    setSaving(true);
    const result = await props.onCommand({ _tag: "ChangeAccountScope", id: account.id, repositories: null, canvas });
    setSaving(false);
    if (result === null) props.onClose();
    else setProblem(result);
  };
  return (
    <ModalDialog
      title={`${account.label} の取り込む範囲`}
      wide
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "やめる", onClick: props.onClose }}>
          <Button tone={narrows ? "danger" : "primary"} disabled={saving || canvas === before} onClick={() => void save()}>
            {narrows ? "範囲を狭める" : "範囲を変える"}
          </Button>
        </Footer>
      }
    >
      <SlackStreams canvas={canvas} onCanvas={setCanvas} />
      {narrows && (
        <div className="ui-consequence">
          <p className="ui-list-title">canvas の事実 {removedFacts} 件を、範囲の外として消します</p>
          <p className="ui-sub">canvas の取り込みをやめます。それを事実に持つ Task は残ります（その事実だけが外れます）。canvas を戻すと、直近 3 日に更新されたものから取り込み直します</p>
        </div>
      )}
      {!before && canvas && <p className="ui-sub">canvas の取り込みを始めます。初めは、直近 3 日に更新されたものだけを取り込みます</p>}
      {problem !== null && <InlineProblem text={problem} />}
    </ModalDialog>
  );
}

function ScopeDialog(props: { account: AccountView; onCommand: OnCommand; onAccount: OnAccount; onClose: () => void }) {
  if (props.account.canvas !== null) return <SlackScopeDialog {...props} />;
  return <RepositoryScopeDialog {...props} />;
}

function RepositoryScopeDialog(props: { account: AccountView; onCommand: OnCommand; onAccount: OnAccount; onClose: () => void }) {
  const { account } = props;
  const [mode, setMode] = useState<"all" | "selected">(account.repositories === null ? "all" : "selected");
  const [text, setText] = useState((account.repositories ?? []).join("\n"));
  const [preview, setPreview] = useState<ScopePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const patterns = linesOf(text);
  const repositories = mode === "all" ? null : patterns;
  const key = JSON.stringify(repositories);
  const latest = useRef(0);
  useEffect(() => {
    if (repositories !== null && repositories.length === 0) return;
    // 入れているあいだに届いた古い答えで、新しい数を上書きしない
    const request = ++latest.current;
    void props.onAccount({ _tag: "ScopePreview", id: account.id, repositories }).then((reply) => {
      if (request !== latest.current) return;
      if (reply.ok && reply.value._tag === "ScopePreview") {
        setPreview(reply.value);
        setProblem(null);
      } else if (!reply.ok) setProblem(reply.reason);
    });
  }, [key]);
  const narrows = (preview?.removedFacts ?? 0) > 0;
  const save = async () => {
    setSaving(true);
    const result = await props.onCommand({ _tag: "ChangeAccountScope", id: account.id, repositories });
    setSaving(false);
    if (result === null) props.onClose();
    else setProblem(result);
  };
  return (
    <ModalDialog
      title={`${account.label} の取り込む範囲`}
      wide
      onClose={props.onClose}
      footer={
        <Footer back={{ label: "やめる", onClick: props.onClose }}>
          <Button tone={narrows ? "danger" : "primary"} disabled={saving || (repositories !== null && repositories.length === 0)} onClick={() => void save()}>
            {narrows ? "範囲を狭める" : "範囲を変える"}
          </Button>
        </Footer>
      }
    >
      <RepositoryScope
        mode={mode}
        text={text}
        onMode={setMode}
        onText={setText}
        preview={
          preview !== null &&
          preview.before !== null &&
          preview.after !== null && (
            <span className="ui-sub ui-num">
              今は {preview.before} リポジトリ → 変えたあとは {preview.after} リポジトリ
            </span>
          )
        }
      />
      {narrows && preview !== null && (
        <div className="ui-consequence">
          <p className="ui-list-title">範囲から外れるリポジトリの事実 {preview.removedFacts} 件を、範囲の外として消します</p>
          <p className="ui-sub">それを事実に持つ Task は残ります（その事実だけが外れます）。範囲を戻すと、開いているものを取り込み直します</p>
        </div>
      )}
      {mode === "all" && account.repositories !== null && <p className="ui-sub">範囲を広げると、初めの取り込みからやり直し、新しい範囲の前から開いているものを取り込みます</p>}
      {problem !== null && <InlineProblem text={problem} />}
    </ModalDialog>
  );
}

function RemoveDialog(props: { account: AccountView; preview: RemovalPreview | null; onCommand: OnCommand; onClose: () => void }) {
  const { account, preview } = props;
  const source = sourceOf(account);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = async () => {
    const result = await props.onCommand({ _tag: "RemoveAccount", id: account.id });
    if (result === null) props.onClose();
    else setProblem(result);
  };
  return (
    <ModalDialog
      title={`${account.label} を外しますか？`}
      lead={
        <span className="ui-row">
          <SourceMarks sources={[source]} />
          <span className="ui-sub">{account.who}</span>
        </span>
      }
      onClose={props.onClose}
      footer={
        <div className="ui-row ui-row--end">
          <Button autoFocus data-autofocus onClick={props.onClose}>
            外さない
          </Button>
          <Button tone="danger" onClick={() => void remove()}>
            外す
          </Button>
        </div>
      }
    >
      <ul className="ui-bullets">
        <li>取り込みと見張りをやめます</li>
        {preview !== null && preview.pendingWrites > 0 && <li>承認待ちの書き込み {preview.pendingWrites} 件を取りやめます</li>}
        <li>
          {source === "gmail"
            ? "Gmail のログインは gws に残ります（アプリはトークンを持っていません）"
            : `このアカウントの${SECRET_NAME[source]}を消します。また使うには、つなぎ直しが要ります`}
        </li>
      </ul>
      <p className="ui-sub">{preview === null ? "取り込んだ事実と、それを持つ Task は残ります" : `取り込んだ事実 ${preview.facts} 件と、それを持つ Task は残ります`}</p>
      {problem !== null && <InlineProblem text={problem} />}
    </ModalDialog>
  );
}
