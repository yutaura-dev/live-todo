import { useState } from "react";
import { ScreenHead } from "../../design/AppShell.js";
import { Button, Icon, Pill, Problem } from "../../design/components.js";
import type { AccountView, AiCommand, AiPlatformView, AiSettingsView, AutonomyView, InboxCommand } from "../shared/api.js";
import { Accounts } from "./Accounts.js";
import { Autonomy } from "./Autonomy.js";

const ROLES = [
  { use: "decisions", name: "Decisions", description: "分類・確率付きの判定" },
  { use: "generation", name: "Generation", description: "Task の説明・計画を書く" },
  { use: "agent", name: "Agent", description: "調査や修正などの込み入った作業" },
] as const;

/** 設定（AI とアカウント）。AI 設定が使えるまでは、この画面だけを出す */
export function Settings(props: {
  settings: AiSettingsView;
  onConfigure: (command: AiCommand) => Promise<string | null>;
  accounts: ReadonlyArray<AccountView>;
  autonomy?: ReadonlyArray<AutonomyView>;
  onInbox: (command: InboxCommand) => Promise<string | null>;
}) {
  const { settings } = props;
  return (
    <>
      <ScreenHead title="設定" />
      {settings.status === "初期設定中" && (
        <div className="ui-notice" role="alert">
          <p>AI の 3 つの使い道をすべて設定して確かめるまで、アプリは使えません</p>
        </div>
      )}
      {settings.problem && (
        <Problem title={`${settings.problem.use} の認証が通りません（${settings.problem.reason}）`}>
          <p>直すまで、取り込み・判定・AI の作業を止めています。API キーを確かめて、確かめ直してください</p>
        </Problem>
      )}
      <section className="ui-settings-section" aria-labelledby="settings-ai">
        <h2 id="settings-ai" className="ui-settings-title">
          AI
        </h2>
        <p className="ui-sub">会社の PC には、会社が許可した AI だけを設定してください。使い道ごとに、プラットフォーム・モデル・認証情報の順に選びます。API キーはつなぎ先（OpenAI・Anthropic・Azure）ごとに 1 つ、この Mac のキーチェーンで暗号化して預かります（預けたあとは画面に出しません）</p>
        <ul className="ui-roles">
          {ROLES.map((role) => (
            <Role key={role.use} role={role} view={settings.uses[role.use]} broken={settings.problem?.use === role.name} onConfigure={props.onConfigure} />
          ))}
        </ul>
      </section>
      {settings.status === "使える" && props.autonomy && props.autonomy.length > 0 && <Autonomy rows={props.autonomy} onInbox={props.onInbox} />}
      {settings.status === "使える" && <Accounts accounts={props.accounts} onCommand={props.onInbox} />}
    </>
  );
}

/** 選び直したプラットフォームで、最初に入れておくモデル（保存したものと同じプラットフォームなら、保存したモデル） */
const initialModel = (view: AiSettingsView["uses"]["decisions"], platform: AiPlatformView | undefined) =>
  platform?.model == null ? "" : view.selected?.platform === platform.id && view.selected.model !== null ? view.selected.model : (platform.model.candidates[0] ?? "");

function Role(props: {
  role: (typeof ROLES)[number];
  view: AiSettingsView["uses"]["decisions"];
  broken: boolean;
  onConfigure: (command: AiCommand) => Promise<string | null>;
}) {
  const { role, view } = props;
  const [platformId, setPlatformId] = useState(view.selected?.platform ?? "");
  const platform = view.platforms.find((candidate) => candidate.id === platformId);
  const [model, setModel] = useState(() => initialModel(view, platform));
  const storedEndpoint = platform?.credential?.endpoint?.value ?? "";
  const [endpoint, setEndpoint] = useState(storedEndpoint);
  const [apiKey, setApiKey] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const state = view.selected === null ? "missing" : props.broken ? "broken" : "ok";
  const credential = platform?.credential ?? null;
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
    setProblem(null);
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
    setProblem(await props.onConfigure(command));
    setChecking(false);
  };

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
        {state === "broken" && <Pill tone="bengara">認証が通らない</Pill>}
      </div>
      <p className="ui-sub">{role.description}</p>
      <div className="ui-field">
        <label htmlFor={`${id}-platform`}>
          プラットフォーム
        </label>
        <span className="ui-select">
          <select id={`${id}-platform`} aria-label={`${role.name} のプラットフォーム`} value={platformId} onChange={(event) => choosePlatform(event.target.value)}>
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
      {credential && credential.endpoint && (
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
            onChange={(event) => setEndpoint(event.target.value)}
          />
          <p className="ui-sub">API キーを送る先なので、Azure のホストだけを受け付けます。Decisions と Generation で同じものを使います</p>
        </div>
      )}
      {credential && (
        <div className="ui-field">
          <label htmlFor={`${id}-key`}>{credential.label} の API キー</label>
          <input id={`${id}-key`} className="ui-input" type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
          <p className="ui-sub">
            {credential.keyStored
              ? `${credential.label} の API キーは預かっています。新しいキーを入れると、確かめて通ったときに置き換えます`
              : `${credential.label} の API キーを入れてください。確かめて通ったときだけ預かります`}
          </p>
        </div>
      )}
      {problem && (
        <p className="ui-role-problem" role="alert">
          {problem}
        </p>
      )}
      <Button
        tone={state === "ok" ? "quiet" : "primary"}
        size="sm"
        className="ui-self-start"
        disabled={platform === undefined || checking || modelMissing || keyMissing || endpointMissing}
        onClick={() => void check()}
      >
        {checking ? "確かめています" : state === "ok" ? "確かめ直す" : "確かめて使う"}
      </Button>
    </li>
  );
}
