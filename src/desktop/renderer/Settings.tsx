import { useRef, useState } from "react";
import { ScreenHead } from "../../design/AppShell.js";
import { Button, Icon, Pill, Problem, Spinner } from "../../design/components.js";
import type { AccountCommand, AccountReply, AccountView, AiCommand, AiCostPeriod, AiCostView, AiPlatformView, AiSettingsView, AutonomyView, InboxCommand, Reply } from "../shared/api.js";
import { Accounts, needsAttention } from "./Accounts.js";
import { AiCosts } from "./AiCosts.js";
import { Autonomy } from "./Autonomy.js";

const ROLES = [
  { use: "decisions", name: "Decisions", description: "分類・確率付きの判定" },
  { use: "generation", name: "Generation", description: "Task の説明・計画を書く" },
  { use: "agent", name: "Agent", description: "調査や修正などの込み入った作業" },
] as const;

const SECTIONS = ["AI", "AI の費用", "自動でやってよい範囲", "アカウント"] as const;

type UseView = AiSettingsView["uses"]["decisions"];
const credentialOf = (view: UseView, platformId: string | undefined) => view.platforms.find((platform) => platform.id === platformId)?.credential ?? null;

/**
 * 設定（AI・自動でやってよい範囲・アカウント）。1 つの長い画面に並べ、左の目次で飛ぶ。AI 設定がそろうまでは、AI だけを開ける。
 * タブで分けない理由: 設定は「上から順に整える」ことが多く、どこまで済んだかを 1 画面で見渡したいため（デザインの Settings と同じ）
 */
export function Settings(props: {
  settings: AiSettingsView;
  onConfigure: (command: AiCommand) => Promise<string | null>;
  accounts: ReadonlyArray<AccountView>;
  autonomy?: ReadonlyArray<AutonomyView>;
  onInbox: (command: InboxCommand) => Promise<string | null>;
  onAccount: (command: AccountCommand) => Promise<Reply<AccountReply>>;
  /** AI の費用を読む（渡さなければ、費用の節を出さない） */
  onCosts?: (period: AiCostPeriod) => Promise<Reply<AiCostView>>;
}) {
  const { settings } = props;
  const aiSection = useRef<HTMLElement>(null);
  const setup = settings.status === "初期設定中";
  const ready = ROLES.filter((role) => settings.uses[role.use].selected !== null).length;
  const troubles = props.accounts.filter(needsAttention).length;
  // 前の使い道で同じつなぎ先のキーを保存していれば、あとの使い道では「同じキー」と出す（置き換えるのは前の使い道で）
  const savedCredentials = ROLES.map((role) => ({ name: role.name, label: credentialOf(settings.uses[role.use], settings.uses[role.use].selected?.platform)?.label ?? null }));
  const fix = (use: string) => {
    const role = aiSection.current?.querySelector<HTMLElement>(`[aria-label="${use}"]`);
    (role?.querySelector<HTMLElement>("input[type=password]") ?? role?.querySelector<HTMLElement>("input") ?? role?.querySelector<HTMLElement>("select") ?? role)?.focus();
  };
  return (
    <>
      <ScreenHead title="設定" />
      {setup && (
        <div className="ui-notice ui-setup" role="status">
          <div className="ui-stack-4">
            <p className="ui-list-title">AI の 3 つの使い道をそろえると、アプリを使えます</p>
            <p className="ui-sub">ほかの設定は、そろってから開けます</p>
          </div>
          <div className="ui-setup-meter" aria-label={`3 つのうち ${ready} つを確かめた`}>
            {ROLES.map((role) => (
              <span key={role.use} className={settings.uses[role.use].selected !== null ? "ui-setup-meter-on" : undefined} />
            ))}
            <span className="ui-sub ui-num" aria-hidden="true">
              {ready} / {ROLES.length}
            </span>
          </div>
        </div>
      )}
      {settings.problem && (
        <Problem
          title={`${settings.problem.use} の認証が通りません（${settings.problem.reason}）`}
          actions={
            <Button tone="primary" size="sm" onClick={() => fix(settings.problem?.use ?? "")}>
              {settings.problem.use} を直す
            </Button>
          }
        >
          <p>直すまで、取り込み・判定・AI の作業を止めています</p>
        </Problem>
      )}
      <div className="ui-settings">
        <nav className="ui-settings-nav" aria-label="設定の項目">
          {SECTIONS.map((section) =>
            setup && section !== "AI" ? (
              <span key={section} className="ui-settings-nav-off" aria-disabled="true">
                {section}
              </span>
            ) : (
              <a key={section} href={`#settings-${section}`}>
                {section}
                {section === "アカウント" && troubles > 0 && (
                  <span className="ui-settings-count ui-num" aria-label={`直すものが ${troubles} 件`}>
                    {troubles}
                  </span>
                )}
              </a>
            ),
          )}
        </nav>
        <div className="ui-settings-body">
          <section ref={aiSection} id="settings-AI" className="ui-settings-section" aria-labelledby="settings-ai">
            <div className="ui-stack-4">
              <h2 id="settings-ai" className="ui-settings-title">
                AI
              </h2>
              <p className="ui-sub">
                会社の PC には、会社が許可した AI だけを設定してください。使い道ごとに、プラットフォーム・モデル・認証情報の順に選びます。API キーはつなぎ先（OpenAI・Anthropic・Azure）ごとに 1 つ、この Mac のキーチェーンで暗号化して預かります（預けたあとは画面に出しません）
              </p>
            </div>
            <ul className="ui-roles">
              {ROLES.map((role, index) => (
                <Role
                  key={role.use}
                  role={role}
                  view={settings.uses[role.use]}
                  broken={settings.problem?.use === role.name}
                  earlier={savedCredentials.slice(0, index)}
                  onConfigure={props.onConfigure}
                />
              ))}
            </ul>
            {!setup && <Profile profile={settings.profile} onConfigure={props.onConfigure} />}
          </section>
          {!setup && (
            <>
              {props.onCosts !== undefined && <AiCosts load={props.onCosts} />}
              <Autonomy rows={props.autonomy ?? []} onInbox={props.onInbox} />
              <Accounts accounts={props.accounts} onCommand={props.onInbox} onAccount={props.onAccount} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

const PROFILE_MAX_CHARS = 500;

/** あなたについて（ai-settings.spec の describeYourself）。AI が、事実の中の誰が自分か・自分が担当かを読み違えないよう、判定や Task を書くときに渡す */
function Profile(props: { profile: string; onConfigure: (command: AiCommand) => Promise<string | null> }) {
  const [text, setText] = useState(props.profile);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const tooLong = text.trim().length > PROFILE_MAX_CHARS;
  const save = async () => {
    setSaving(true);
    setProblem(await props.onConfigure({ _tag: "DescribeYourself", text }));
    setSaving(false);
  };
  return (
    <div className="ui-stack-8">
      <div className="ui-stack-4">
        <h3 className="ui-list-title">あなたについて</h3>
        <p className="ui-sub">AI が、事実の中の誰があなたか・あなたが担当かを読み違えないよう、判定や Task を書くときに渡します。アカウントをつないだときに分かった名前（GitHub のログイン・Slack の表示名・メールアドレス）も、自動で渡します</p>
      </div>
      <div className="ui-field">
        <label htmlFor="settings-profile">役割・担当・所属など（500 字まで）</label>
        <textarea id="settings-profile" className="ui-textarea" rows={3} value={text} onChange={(event) => setText(event.target.value)} placeholder="例: サポート Web チームのエンジニア。移行チームのリードではない" />
        <p className={tooLong ? "ui-sub ui-num ui-problem-text" : "ui-sub ui-num"}>
          {text.trim().length} / {PROFILE_MAX_CHARS} 字
        </p>
      </div>
      <div className="ui-row">
        <Button disabled={saving || tooLong || text === props.profile} onClick={() => void save()} aria-label="あなたについてを保存する">
          {saving ? "保存しています…" : "保存する"}
        </Button>
      </div>
      {problem !== null && (
        <p className="ui-sub ui-problem-text" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** 選び直したプラットフォームで、最初に入れておくモデル（保存したものと同じプラットフォームなら、保存したモデル） */
const initialModel = (view: UseView, platform: AiPlatformView | undefined) =>
  platform?.model == null ? "" : view.selected?.platform === platform.id && view.selected.model !== null ? view.selected.model : (platform.model.candidates[0] ?? "");

function Role(props: {
  role: (typeof ROLES)[number];
  view: UseView;
  broken: boolean;
  earlier: ReadonlyArray<{ name: string; label: string | null }>;
  onConfigure: (command: AiCommand) => Promise<string | null>;
}) {
  const { role, view } = props;
  const [platformId, setPlatformId] = useState(view.selected?.platform ?? "");
  const platform = view.platforms.find((candidate) => candidate.id === platformId);
  const [model, setModel] = useState(() => initialModel(view, platform));
  const storedEndpoint = platform?.credential?.endpoint?.value ?? "";
  const [endpoint, setEndpoint] = useState(storedEndpoint);
  const [apiKey, setApiKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const credential = platform?.credential ?? null;
  const sharedWith = credential === null ? undefined : props.earlier.find((other) => other.label === credential.label)?.name;
  const askKey = credential !== null && (!credential.keyStored || replacing || props.broken || failed !== null);
  const state = checking ? "checking" : failed !== null || props.broken ? "broken" : view.selected === null ? "missing" : "ok";
  const id = `ai-${role.use}`;
  const modelMissing = platform?.model != null && model.trim() === "";
  const keyMissing = credential !== null && !credential.keyStored && apiKey.trim() === "";
  const endpointMissing = credential?.endpoint != null && endpoint.trim() === "";

  const choosePlatform = (next: string) => {
    const chosen = view.platforms.find((candidate) => candidate.id === next);
    setPlatformId(next);
    setModel(initialModel(view, chosen));
    setEndpoint(chosen?.credential?.endpoint?.value ?? "");
    setApiKey("");
    setReplacing(false);
    setFailed(null);
  };

  const check = async () => {
    if (platform === undefined) return;
    setChecking(true);
    const command: AiCommand = {
      _tag: "ConfigureAi",
      use: role.use,
      platform: platform.id,
      ...(platform.model === null ? {} : { model: model.trim() }),
      ...(credential !== null && apiKey.trim() !== "" ? { apiKey } : {}),
      // 預かっているものと同じなら送らない（入れ直していないのに、ほかの使い道までつなぎ直さないため）
      ...(credential?.endpoint != null && endpoint.trim() !== "" && endpoint.trim() !== storedEndpoint ? { endpoint: endpoint.trim() } : {}),
    };
    // 通っても通らなくても、入れたキーは画面に残さない（通らなければ貼り付け直してもらう）
    setApiKey("");
    const problem = await props.onConfigure(command);
    setFailed(problem);
    if (problem === null) setReplacing(false);
    setChecking(false);
  };

  const label =
    state === "checking"
      ? "確かめています…"
      : props.broken
        ? "置き換えて確かめる"
        : askKey
          ? "確かめて保存する"
          : state === "ok"
            ? "確かめ直す"
            : state === "broken"
              ? "もう一度確かめる"
              : "確かめて使う";

  return (
    <li className={`ui-role ui-role--${state}`} aria-label={role.name}>
      <div className="ui-role-head">
        <h3>{role.name}</h3>
        {state === "ok" && (
          <span className="ui-role-ok">
            <Icon name="check" size={14} />
            使える
          </span>
        )}
        {state === "missing" && <Pill tone="ruri">まだ設定していない</Pill>}
        {state === "checking" && <Spinner label="確かめています" />}
        {state === "broken" && <Pill tone="bengara">{failed !== null ? "通らなかった" : "認証が通らない"}</Pill>}
      </div>
      <p className="ui-sub">{role.description}</p>
      <div className="ui-field">
        <label htmlFor={`${id}-platform`}>プラットフォーム</label>
        <span className="ui-select">
          <select id={`${id}-platform`} aria-label={`${role.name} のプラットフォーム`} value={platformId} disabled={checking} onChange={(event) => choosePlatform(event.target.value)}>
            <option value="" disabled>
              選んでください
            </option>
            {view.platforms.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </select>
        </span>
      </div>
      {platform?.model != null && (
        <div className="ui-field">
          <label htmlFor={`${id}-model`}>{platform.model.label}</label>
          {/* select にしない理由: 候補にないモデル（新しく出たもの・Azure の自分で付けたデプロイメント名）も入れられるようにするため */}
          <input
            id={`${id}-model`}
            className="ui-input"
            aria-label={`${role.name} の${platform.model.label}`}
            list={`${id}-models`}
            autoComplete="off"
            spellCheck={false}
            value={model}
            disabled={checking}
            onChange={(event) => setModel(event.target.value)}
          />
          <datalist id={`${id}-models`}>
            {platform.model.candidates.map((candidate) => (
              <option key={candidate} value={candidate} />
            ))}
          </datalist>
          <p className="ui-sub">{platform.model.label === "デプロイメント名" ? "Azure で付けたデプロイメント名を入れてください" : "候補から選ぶか、候補にないモデル名を入れてください"}</p>
        </div>
      )}
      {credential?.endpoint != null && (
        <div className="ui-field">
          <label htmlFor={`${id}-endpoint`}>{credential.label} のエンドポイント</label>
          <input
            id={`${id}-endpoint`}
            className="ui-input"
            type="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://<リソース名>.openai.azure.com"
            value={endpoint}
            disabled={checking}
            onChange={(event) => setEndpoint(event.target.value)}
          />
          <p className="ui-sub">API キーを送る先なので、Azure のホストだけを受け付けます。Decisions と Generation で同じものを使います</p>
        </div>
      )}
      {platform !== undefined && credential === null && <p className="ui-role-secret ui-sub">ターミナルで claude にログインしておく</p>}
      {credential !== null &&
        (askKey ? (
          <div className="ui-field">
            <label htmlFor={`${id}-key`}>{credential.label} の API キー</label>
            <input
              id={`${id}-key`}
              className="ui-input ui-input--secret"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="貼り付ける"
              value={apiKey}
              aria-invalid={failed !== null}
              disabled={checking}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <p className="ui-sub">
              {credential.keyStored ? `${credential.label} の API キーは預かっています。新しいキーを入れると、確かめて通ったときに置き換えます` : `${credential.label} の API キーを入れてください。確かめて通ったときだけ預かります`}
            </p>
          </div>
        ) : (
          <p className="ui-role-secret ui-keychain">
            <Icon name="lock" size={14} />
            <span>
              {credential.label} の API キーは保存済み{sharedWith !== undefined ? `（${sharedWith} と同じキー）` : ""}
            </span>
            {sharedWith === undefined && (
              <button type="button" className="ui-text-button ui-push-end" onClick={() => setReplacing(true)}>
                置き換える
              </button>
            )}
          </p>
        ))}
      {(failed !== null || props.broken) && (
        <div className="ui-role-problem" role="alert">
          <p className="ui-role-problem-title">
            <Icon name="warn" size={14} />
            {failed ?? "認証が通りません"}
          </p>
          {failed === null && <p className="ui-sub">新しいキーを貼り付けると、前のキーと置き換えます</p>}
        </div>
      )}
      <Button
        tone={state === "ok" ? "quiet" : "primary"}
        size="sm"
        className="ui-self-start"
        disabled={platform === undefined || checking || modelMissing || keyMissing || endpointMissing}
        onClick={() => void check()}
      >
        {label}
      </Button>
    </li>
  );
}
