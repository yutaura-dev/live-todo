import { useState } from "react";
import { AppShell, ScreenHead, type View } from "../AppShell.js";
import { Button, Icon, Menu, Pill, Problem, SourceMarks, Spinner } from "../components.js";
import { AI_COST_CASES, AiCostsBody } from "./AiCosts.js";

/**
 * AI の使い道（specs/ai-settings.spec.ts）。3 つの違いは役割で、確かさの段ではない。
 * 使い道ごとに、プラットフォーム → モデル → 認証情報 の順に選ぶ。API キーは使い道ごとではなくつなぎ先（OpenAI・Anthropic・Azure）ごとに 1 つ持つ（Decisions と Generation で同じ OpenAI を選んだら、入れるのは 1 回）。
 */
export type AiKey =
  | { kind: "key"; provider: string; saved: boolean; sharedWith?: string }
  /** Claude Code のように、キーではなく手元のログインで使うもの */
  | { kind: "login"; text: string };

export type AiRole = {
  name: "Decisions" | "Generation" | "Agent";
  use: string;
  choice: string | null;
  key: AiKey;
  problem: string | null;
  check?: { state: "確かめている" } | { state: "通らない"; reason: string; fix: string };
};

const ROLES: AiRole[] = [
  { name: "Decisions", use: "分類・確率付きの判定", choice: "OpenAI Decisions（gpt-6-luna）", key: { kind: "key", provider: "OpenAI", saved: true }, problem: null },
  { name: "Generation", use: "Task の説明・計画を書く", choice: "Claude Sonnet 5.5", key: { kind: "key", provider: "Anthropic", saved: true }, problem: null },
  { name: "Agent", use: "調査や修正などの込み入った作業", choice: "Claude Code", key: { kind: "login", text: "ターミナルで claude にログインしておく" }, problem: null },
];

export const SETUP_ROLES: AiRole[] = ROLES.map((role) => (role.name === "Decisions" ? role : { ...role, choice: null }));
export const KEY_NEEDED_ROLES: AiRole[] = SETUP_ROLES.map((role) => (role.name === "Generation" ? { ...role, choice: "Claude Sonnet 5.5", key: { kind: "key", provider: "Anthropic", saved: false } } : role));
export const SHARED_KEY_ROLES: AiRole[] = SETUP_ROLES.map((role) =>
  role.name === "Generation" ? { ...role, choice: "OpenAI GPT-5 mini", key: { kind: "key", provider: "OpenAI", saved: true, sharedWith: "Decisions" } } : role,
);
export const CHECKING_ROLES: AiRole[] = KEY_NEEDED_ROLES.map((role) => (role.name === "Generation" ? { ...role, check: { state: "確かめている" } } : role));
export const CHECK_FAILED_ROLES: AiRole[] = KEY_NEEDED_ROLES.map((role) =>
  role.name === "Generation"
    ? { ...role, check: { state: "通らない", reason: "API キーが通りません（Anthropic が受け付けなかった）", fix: "キーを確かめて、貼り付け直してください。キーはまだ保存していません。" } }
    : role,
);
export const SUSPENDED_ROLES: AiRole[] = ROLES.map((role) => (role.name === "Generation" ? { ...role, problem: "API キーが切れた" } : role));

/**
 * 自動でやってよい範囲（specs/autonomy-policy.spec.ts）。つないでいる（つなぎ直しが要るを含む）アカウントごとに、その Source の操作を並べる。
 * 足したアカウントの操作が並び、外したアカウント（会社の Notion）とまだつないでいないアカウント（会社の Outlook）は並ばない。外したアカウントの設定は消える。
 * 段の表（4 段 + 決めない の 5 択）にしない理由: 操作の段は provider が決めていて、どの列を選んでも答えは
 * 「自動でやる」か「承認してから」の 2 通りしかなく、段を覚えて比べないと選べなかったため。
 */
type Level = "調べる" | "ローカルの書き込み" | "外への書き込み（下書き）" | "外への書き込み（本番）";
type Operation = { group: string; source: string | null; name: string; level: Level; setting: "自動でやる" | "承認してから" | null };

const LEVEL_LABELS: Record<Level, string> = {
  調べる: "読むだけ",
  ローカルの書き込み: "手元で書く",
  "外への書き込み（下書き）": "外に下書き",
  "外への書き込み（本番）": "外に書く",
};

const OPERATIONS: Operation[] = [
  // 同じ GitHub でも、アカウントごとに決める（会社は PR へのコメントまで自動、私用は merge まで自動）
  { group: "会社の GitHub", source: "github", name: "draft の PR を作る", level: "外への書き込み（下書き）", setting: "自動でやる" },
  { group: "会社の GitHub", source: "github", name: "issue・PR にコメントする", level: "外への書き込み（本番）", setting: "自動でやる" },
  { group: "会社の GitHub", source: "github", name: "PR を merge する", level: "外への書き込み（本番）", setting: null },
  { group: "私用の GitHub", source: "github", name: "draft の PR を作る", level: "外への書き込み（下書き）", setting: null },
  { group: "私用の GitHub", source: "github", name: "issue・PR にコメントする", level: "外への書き込み（本番）", setting: null },
  { group: "私用の GitHub", source: "github", name: "PR を merge する", level: "外への書き込み（本番）", setting: "自動でやる" },
  { group: "会社の Slack", source: "slack", name: "スレッドに返信する", level: "外への書き込み（本番）", setting: "承認してから" },
  { group: "私用の Gmail", source: "gmail", name: "返信の下書きを作る", level: "外への書き込み（下書き）", setting: "自動でやる" },
  { group: "私用の Gmail", source: "gmail", name: "メールを送る", level: "外への書き込み（本番）", setting: null },
  // アカウントに属さない Claude Code の作業は、最後にまとめる
  { group: "Claude Code", source: null, name: "調べる（コード・ログを読む）", level: "調べる", setting: null },
  { group: "Claude Code", source: null, name: "直す（作業場所でファイルを書き換える）", level: "ローカルの書き込み", setting: null },
];

/** 決めていない操作は、手元で書くまでを自動でやる（新しく足された操作が、知らないうちに外へ書かないように） */
const defaultOf = (level: Level) => (level === "調べる" || level === "ローカルの書き込み" ? "自動でやる" : "承認してから");

/** アカウント（specs/account.spec.ts）と、その取り込み（specs/sync.spec.ts）の困りごと */
type AccountRow = {
  source: string;
  label: string;
  who: string;
  status: "つないでいない" | "つないでいる" | "つなぎ直しが要る" | "外した";
  problem?: string;
  detail: string;
  trouble?: { kind: "取り込めていない" | "一度に大量に消えた"; text: string };
};

const ACCOUNTS: AccountRow[] = [
  { source: "github", label: "会社の GitHub", who: "yutaura@github.com", status: "つないでいる", detail: "acme の 14 リポジトリ・2 分前に取り込んだ" },
  { source: "slack", label: "会社の Slack", who: "acme.slack.com", status: "つなぎ直しが要る", problem: "セッションが切れた", detail: "取り込み・見張りを止めています。承認待ちの返信 1 件は、つなぎ直すまで承認できません" },
  {
    source: "gmail",
    label: "私用の Gmail",
    who: "me@gmail.com",
    status: "つないでいる",
    detail: "受信トレイ・スター付き",
    trouble: { kind: "取り込めていない", text: "3 回続けて取り込めませんでした（ネットワークにつながらない）。8 分後にやり直します" },
  },
  {
    source: "github",
    label: "私用の GitHub",
    who: "yutaura-private@github.com",
    status: "つないでいる",
    detail: "自分が関わる PR すべて",
    trouble: { kind: "一度に大量に消えた", text: "一度に 182 件の事実が見えなくなりました。間違いかもしれないので、反映を止めています" },
  },
  { source: "outlook", label: "会社の Outlook", who: "まだサインインしていない", status: "つないでいない", detail: "足したが、まだサインインしていません" },
  { source: "notion", label: "会社の Notion", who: "acme", status: "外した", detail: "11 月 20 日に外した。取り込んだ事実と Task は残っています" },
];

const SECTIONS = ["AI", "AI の費用", "自動でやってよい範囲", "アカウント"] as const;

/**
 * 設定。1 つの長い画面に並べ、左の目次で飛ぶ。
 * タブで分けない理由: 設定は「上から順に整える」ことが多く、どこまで済んだかを 1 画面で見渡したいため。
 * 定期の Task はここに置かない（決まりを足す・直すのは日々の仕事なので、レールの「定期」に分けた）。
 */
export function Settings(props: { roles?: AiRole[]; onNavigate?: (view: View) => void }) {
  const roles = props.roles ?? ROLES;
  const ready = roles.filter((role) => role.choice !== null && role.check === undefined).length;
  const broken = roles.find((role) => role.problem !== null);
  const setup = ready < roles.length && broken === undefined;
  const [costPeriod, setCostPeriod] = useState(AI_COST_CASES.ふだん.period);
  const troubles = ACCOUNTS.filter((account) => account.status === "つなぎ直しが要る" || account.trouble !== undefined).length;
  return (
    <AppShell current="設定" locked={setup || broken !== undefined} {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}>
      <ScreenHead title="設定" />
      {setup && (
        <div className="ui-notice ui-setup" role="status">
          <div className="ui-stack-4">
            <p className="ui-list-title">AI の 3 つの使い道をそろえると、アプリを使えます</p>
            <p className="ui-sub">ほかの設定は、そろってから開けます</p>
          </div>
          <div className="ui-setup-meter" aria-label={`3 つのうち ${ready} つを確かめた`}>
            {roles.map((role) => (
              <span key={role.name} className={role.choice !== null && role.check === undefined ? "ui-setup-meter-on" : undefined} />
            ))}
            <span className="ui-sub ui-num" aria-hidden="true">
              {ready} / {roles.length}
            </span>
          </div>
        </div>
      )}
      {broken && (
        <Problem
          title={`${broken.name} の認証が通りません（${broken.problem}）`}
          actions={
            <Button tone="primary" size="sm">
              {broken.name} を直す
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
              <a key={section} href={`#ui-settings-${section}`}>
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
          <section id="ui-settings-AI" className="ui-settings-section" aria-labelledby="ui-s-ai">
            <div className="ui-stack-4">
              <h2 id="ui-s-ai" className="ui-settings-title">
                AI
              </h2>
              <p className="ui-sub">会社の PC には、会社が許可した AI だけを設定してください。API キーは、この Mac のキーチェーンで暗号化して保存します（保存したあとは画面に出しません）</p>
            </div>
            <ul className="ui-roles">
              {roles.map((role) => (
                <RoleCard key={role.name} role={role} />
              ))}
            </ul>
          </section>
          {!setup && (
            <>
              <AiCostsBody id="ui-settings-AI の費用" period={costPeriod} onPeriod={setCostPeriod} data={AI_COST_CASES.ふだん.data} />
              <AutonomyPolicy />
              <Accounts />
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}

function RoleCard({ role }: { role: AiRole }) {
  const checking = role.check?.state === "確かめている";
  const failed = role.check?.state === "通らない" ? role.check : null;
  const state = checking ? "checking" : failed || role.problem ? "broken" : role.choice === null ? "missing" : "ok";
  const selectId = `ui-ai-${role.name}`;
  const askKey = role.key.kind === "key" && role.choice !== null && (!role.key.saved || failed !== null || role.problem !== null);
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
        {state === "broken" && <Pill tone="bengara">{failed ? "通らなかった" : "認証が通らない"}</Pill>}
      </div>
      <p className="ui-sub">{role.use}</p>
      <label className="ui-select" htmlFor={selectId}>
        <span className="ui-visually-hidden">{role.name} に使う AI</span>
        <select id={selectId} defaultValue={role.choice ?? ""} disabled={checking}>
          <option value="" disabled>
            選んでください
          </option>
          <option>{role.choice ?? "Claude Code"}</option>
        </select>
      </label>
      {role.key.kind === "login" ? (
        <p className="ui-role-secret ui-sub">{role.key.text}</p>
      ) : askKey ? (
        <div className="ui-field">
          <label htmlFor={`${selectId}-key`}>{role.key.provider} の API キー</label>
          <input
            id={`${selectId}-key`}
            className="ui-input ui-input--secret"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="貼り付ける"
            defaultValue={failed || checking ? "sk-ant-api03-0123456789abcdef" : ""}
            aria-invalid={failed !== null}
            disabled={checking}
          />
        </div>
      ) : (
        role.choice !== null && (
          <p className="ui-role-secret ui-keychain">
            <Icon name="lock" size={14} />
            <span>
              {role.key.provider} の API キーは保存済み{role.key.sharedWith ? `（${role.key.sharedWith} と同じキー）` : ""}
            </span>
            {!role.key.sharedWith && (
              <button type="button" className="ui-text-button ui-push-end">
                置き換える
              </button>
            )}
          </p>
        )
      )}
      {(failed || role.problem) && (
        <div className="ui-role-problem" role="alert">
          <p className="ui-role-problem-title">
            <Icon name="warn" size={14} />
            {failed ? failed.reason : `${role.problem}`}
          </p>
          <p className="ui-sub">{failed ? failed.fix : "新しいキーを貼り付けると、前のキーと置き換えます。"}</p>
        </div>
      )}
      <Button tone={state === "ok" ? "quiet" : "primary"} size="sm" className="ui-self-start" disabled={checking || role.choice === null}>
        {checking ? "確かめています…" : state === "ok" ? "確かめ直す" : role.problem ? "置き換えて確かめる" : askKey ? "確かめて保存する" : state === "broken" ? "もう一度確かめる" : "確かめて使う"}
      </Button>
    </li>
  );
}

function AutonomyPolicy() {
  const [settings, setSettings] = useState(() => OPERATIONS.map((operation) => operation.setting));
  const groups = [...new Set(OPERATIONS.map((operation) => operation.group))];
  return (
    <section id="ui-settings-自動でやってよい範囲" className="ui-settings-section" aria-labelledby="ui-s-autonomy">
      <div className="ui-stack-4">
        <h2 id="ui-s-autonomy" className="ui-settings-title">
          自動でやってよい範囲
        </h2>
        <p className="ui-sub">
          自動にした操作は、計画の項目の番が来たら確かめずにやります。自動で書き込むのは、その Task が追っている事実（その PR・そのスレッド）だけで、ほかへの書き込みは自動にしていても承認を求めます。アカウントごとに決め、外したアカウントの設定は消えます
        </p>
      </div>
      <table className="ui-policy ui-policy--choice">
        <thead>
          <tr>
            <th scope="col">操作</th>
            <th scope="col">することの段</th>
            <th scope="col">承認なしで</th>
          </tr>
        </thead>
        {groups.map((group) => {
          const source = OPERATIONS.find((operation) => operation.group === group)?.source ?? null;
          return (
            <tbody key={group}>
              <tr className="ui-policy-group">
                <th scope="rowgroup" colSpan={3}>
                  <span className="ui-row">
                    {source && <SourceMarks sources={[source]} size={14} />}
                    {group}
                    {ACCOUNTS.find((account) => account.label === group)?.status === "つなぎ直しが要る" && <span className="ui-sub">つなぎ直すまで自動ではしません</span>}
                  </span>
                </th>
              </tr>
              {OPERATIONS.map((operation, row) => {
                if (operation.group !== group) return null;
                const setting = settings[row] ?? null;
                const shown = setting ?? defaultOf(operation.level);
                return (
                  <tr key={operation.name}>
                    <th scope="row">{operation.name}</th>
                    <td>
                      <span className={`ui-level ui-level--${operation.level === "調べる" || operation.level === "ローカルの書き込み" ? "local" : "external"}`}>{LEVEL_LABELS[operation.level]}</span>
                    </td>
                    <td>
                      {operation.level === "調べる" ? (
                        <span className="ui-sub">いつも自動（読むだけなので）</span>
                      ) : (
                        <span className="ui-row">
                          <span className="ui-choice2" role="radiogroup" aria-label={`${operation.name}を承認なしでやるか`}>
                            {(["自動でやる", "承認してから"] as const).map((choice) => (
                              <label key={choice}>
                                <input
                                  type="radio"
                                  name={`ui-autonomy-${row}`}
                                  checked={shown === choice}
                                  onChange={() => setSettings((current) => current.map((value, i) => (i === row ? choice : value)))}
                                />
                                {choice}
                              </label>
                            ))}
                          </span>
                          {setting === null && <span className="ui-sub">既定</span>}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          );
        })}
      </table>
    </section>
  );
}

function Accounts() {
  return (
    <section id="ui-settings-アカウント" className="ui-settings-section" aria-labelledby="ui-s-accounts">
      <div className="ui-row ui-row--split">
        <div className="ui-stack-4">
          <h2 id="ui-s-accounts" className="ui-settings-title">
            アカウント
          </h2>
          <p className="ui-sub">外しても、取り込んだ事実と Task は消しません</p>
        </div>
        <Button size="sm">
          <Icon name="plus" size={14} />
          アカウントを足す
        </Button>
      </div>
      <ul className="ui-list">
        {ACCOUNTS.map((account) => (
          <AccountItem key={account.label} account={account} />
        ))}
      </ul>
    </section>
  );
}

function AccountItem({ account }: { account: AccountRow }) {
  const reconnect = account.status === "つなぎ直しが要る";
  const removed = account.status === "外した";
  const main =
    account.status === "つなぎ直しが要る" ? "つなぎ直す" : account.status === "つないでいない" ? "つなぐ" : account.trouble?.kind === "取り込めていない" ? "今すぐ取り込む" : null;
  return (
    <li className={`ui-list-item ui-account${removed ? " ui-list-item--off" : ""}`}>
      <SourceMarks sources={[account.source]} size={20} />
      <div className="ui-stack-4">
        <p>
          <span className="ui-list-title">{account.label}</span> <span className="ui-sub">{account.who}</span>
        </p>
        {reconnect ? (
          <p className="ui-queue-problem">
            つなぎ直しが要る（{account.problem}）
          </p>
        ) : (
          <p className="ui-sub">
            {account.status === "つないでいる" ? "" : `${account.status}・`}
            {account.detail}
          </p>
        )}
        {reconnect && <p className="ui-sub">{account.detail}</p>}
        {account.trouble && (
          <div className="ui-account-trouble">
            <p className="ui-queue-problem">
              <Icon name="warn" size={14} />
              {account.trouble.kind}
            </p>
            <p className="ui-sub">{account.trouble.text}</p>
            {account.trouble.kind === "一度に大量に消えた" && (
              <div className="ui-row">
                <Button size="sm">消えたことにする</Button>
                <Button size="sm">反映しない</Button>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="ui-row ui-row--end">
        {main && (
          <Button tone="primary" size="sm">
            {main}
          </Button>
        )}
        {removed ? (
          <Button size="sm">戻す</Button>
        ) : (
          <Menu label={`${account.label}の操作`} items={[{ label: "取り込む範囲を変える" }, { label: "外す", tone: "danger" }]} />
        )}
      </div>
    </li>
  );
}
