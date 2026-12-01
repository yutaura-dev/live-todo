import { useState, type ReactNode } from "react";
import { Box, Button, Mark, SourceMarks } from "../parts.js";
import { AppFrame, ScreenHead, type View } from "./AppFrame.js";
import { AiCostsSection } from "./AiCosts.js";

/**
 * AI の使い道（specs/ai-settings.spec.ts）。3 つの違いは役割で、確かさの段ではない。
 * 使い道ごとに、プラットフォーム → モデル → 認証情報 の順に選ぶ。API キーはつなぎ先（OpenAI・Anthropic・Azure）ごとに 1 つ持つ（同じつなぎ先を 2 つの使い道で選んでも、入れるのは 1 回）。
 */
export type AiKey = { kind: "key"; provider: string; saved: boolean; sharedWith?: string } | { kind: "login"; text: string };

export type AiRole = {
  name: "Decisions" | "Generation" | "Agent";
  use: string;
  choice: string | null;
  key: AiKey;
  /** 使っていたのに、認証が通らなくなった理由（アプリ全体を止める） */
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
    ? { ...role, check: { state: "通らない", reason: "API キーが通りません（Anthropic が受け付けなかった）", fix: "キーを確かめて、貼り付け直してください。キーはまだ保存していません" } }
    : role,
);
export const SUSPENDED_ROLES: AiRole[] = ROLES.map((role) => (role.name === "Generation" ? { ...role, problem: "API キーが切れた" } : role));

/**
 * 自動でやってよい範囲（specs/autonomy-policy.spec.ts）。つないでいる（つなぎ直しが要るを含む）アカウントごとに、その Source の操作を並べる。
 * 足したアカウントの操作が並び、外したアカウント（会社の Notion）とまだつないでいないアカウント（会社の Outlook）は並ばない。外したアカウントの設定は消える。
 * 操作の段は provider が決めていて、上限と比べた答えは「自動でやる」か「承認してから」の 2 つしかない。
 * 段の表（4 段 + 決めない の 5 択）をやめた理由: どの列を選んでも答えは 2 通りで、
 * 「下書きまで」と「本番まで」のどちらを選ぶべきかを、操作の段を覚えて比べないと決められなかったため。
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
  trouble?: { kind: "取り込めていない" | "一度に大量に消えた"; text: string; actions: string[] };
};

const ACCOUNTS: AccountRow[] = [
  { source: "github", label: "会社の GitHub", who: "yutaura@github.com", status: "つないでいる", detail: "acme の 14 リポジトリ・2 分前に取り込んだ" },
  {
    source: "slack",
    label: "会社の Slack",
    who: "acme.slack.com",
    status: "つなぎ直しが要る",
    problem: "セッションが切れた",
    detail: "取り込み・見張りを止めています。承認待ちの返信 1 件は、つなぎ直すまで承認できません",
  },
  {
    source: "gmail",
    label: "私用の Gmail",
    who: "me@gmail.com",
    status: "つないでいる",
    detail: "受信トレイ・スター付き",
    trouble: { kind: "取り込めていない", text: "3 回続けて取り込めませんでした（ネットワークにつながらない）。8 分後にやり直します", actions: ["今すぐ取り込む"] },
  },
  {
    source: "github",
    label: "私用の GitHub",
    who: "yutaura-private@github.com",
    status: "つないでいる",
    detail: "自分が関わる PR すべて",
    trouble: { kind: "一度に大量に消えた", text: "一度に 182 件の事実が見えなくなりました。間違いかもしれないので、反映を止めています", actions: ["消えたことにする", "反映しない"] },
  },
  { source: "outlook", label: "会社の Outlook", who: "まだサインインしていない", status: "つないでいない", detail: "足したが、まだサインインしていません" },
  { source: "notion", label: "会社の Notion", who: "acme（Notion）", status: "外した", detail: "11 月 20 日に外した。取り込んだ事実と Task は残っています" },
];

const ACCOUNT_ACTIONS: Record<AccountRow["status"], string[]> = {
  つないでいない: ["つなぐ", "外す"],
  つないでいる: ["範囲を変える", "外す"],
  つなぎ直しが要る: ["つなぎ直す", "外す"],
  外した: ["戻す"],
};

/** 定期の Task の決まり（specs/recurring-task.spec.ts）。次の回は、決まり方と最後に作った回から出す */
const RECURRING = [
  { title: "経費の領収書をまとめる", rule: "毎月 5 日・3 日前に作る・期日は予定日の 3 日後", next: "次は 12 月 2 日に「12 月分」を作る", status: "使っている" as const },
  { title: "請求書を送る", rule: "毎月 1 日・当日に作る・期日は予定日の 5 日後", next: "12 月 1 日に「12 月分」を作った。次は 1 月 1 日", status: "使っている" as const },
  { title: "週報を書く", rule: "毎週金曜日・当日に作る・期日なし", next: "止めている（11 月 21 日の週まで作った）", status: "止めている" as const },
];

const SECTIONS = ["AI", "AI の費用", "自動でやってよい範囲", "アカウント", "定期の Task"] as const;

/**
 * 設定。1 つの長い画面に並べ、左の目次で飛ぶ。
 * タブで分けない理由: 設定は「上から順に整える」ことが多く、どこまで済んだかを 1 画面で見渡したいため。
 * annotate=false は、ダイアログの後ろに置くとき（ダイアログの注釈と番号が混ざらないように）。
 */
export function Settings(props: { roles?: AiRole[]; annotate?: boolean; onNavigate?: (view: View) => void }) {
  const roles = props.roles ?? ROLES;
  const M = ({ n }: { n: number }) => (props.annotate === false ? null : <Mark n={n} />);
  const ready = roles.filter((role) => role.choice !== null && role.check === undefined).length;
  const setup = ready < roles.length && roles.every((role) => role.problem === null);
  const broken = roles.find((role) => role.problem !== null);
  const accountTroubles = ACCOUNTS.filter((account) => account.status === "つなぎ直しが要る" || account.trouble !== undefined).length;
  return (
    <AppFrame current="設定" locked={setup || broken !== undefined} {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}>
      <ScreenHead title="設定" />
      {setup && (
        <div className="wf-box wf-box--mine wf-banner" role="status">
          <p>
            <strong>AI の 3 つの使い道をそろえると、アプリを使えます</strong>
            <br />
            <span className="wf-sub">3 つのうち {ready} つを確かめた。ほかの設定は、そろってから出します</span>
          </p>
          <M n={1} />
        </div>
      )}
      {broken && (
        <div className="wf-box wf-box--error wf-banner" role="alert">
          <p>
            <span className="wf-error-text">⚠</span> {broken.name} の認証が通りません（{broken.problem}）。直すまで、取り込み・判定・AI の作業を止めています
          </p>
          <span className="wf-button-row">
            <Button tone="primary">{broken.name} を直す</Button>
          </span>
          <M n={1} />
        </div>
      )}
      <div className="wf-settings">
        <nav className="wf-settings-nav" aria-label="設定の項目">
          {SECTIONS.map((section) =>
            setup && section !== "AI" ? (
              <span key={section} className="wf-settings-nav-off">
                {section}
              </span>
            ) : (
              <a key={section} href={`#wf-settings-${section}`}>
                {section}
                {section === "アカウント" && accountTroubles > 0 && (
                  <span className="wf-pill wf-pill--mine" aria-label={`困っているアカウント ${accountTroubles} 件`}>
                    ⚠ {accountTroubles}
                  </span>
                )}
              </a>
            ),
          )}
          {setup ? <M n={3} /> : <M n={6} />}
        </nav>
        <div className="wf-stack" style={{ gap: 40 }}>
          <section id="wf-settings-AI" className="wf-section" aria-labelledby="wf-s-ai">
            <h2 id="wf-s-ai" className="wf-section-title">
              AI <M n={2} />
            </h2>
            <p className="wf-sub">会社の PC には、会社が許可した AI だけを設定してください。API キーは、この Mac のキーチェーンで暗号化して保存します（保存したあとは画面に出しません）</p>
            <div className="wf-roles">
              {roles.map((role) => (
                <RoleCard
                  key={role.name}
                  role={role}
                  mark={
                    setup
                      ? role.check?.state === "確かめている"
                        ? 4
                        : role.check?.state === "通らない"
                          ? 5
                          : role.key.kind === "key" && role.key.sharedWith
                            ? 6
                            : role.key.kind === "key" && !role.key.saved && role.choice !== null
                              ? 7
                              : null
                      : null
                  }
                  annotate={props.annotate !== false}
                />
              ))}
            </div>
            {!setup && (
            <div className="wf-stack" style={{ gap: 8 }}>
              <span className="wf-task-top">
                <strong>あなたについて</strong>
                <M n={8} />
              </span>
              <p className="wf-sub">AI が、事実の中の誰があなたか・あなたが担当かを読み違えないよう、判定や Task を書くときに渡します</p>
              <ul className="wf-stack" style={{ gap: 4 }}>
                <li className="wf-task-reason">GitHub（会社）: @yutaura　Slack（会社）: @kenji　Gmail（私用）: me@gmail.com</li>
                <li className="wf-task-reason">アカウントをつないだときに分かった名前を、自動で渡します</li>
              </ul>
              <label className="wf-field">
                <span>役割・担当・所属など（500 字まで）</span>
                <textarea rows={3} defaultValue={"サポート Web チームのエンジニア。移行チームのリードではない。経費の精算は自分の担当"} />
                <span className="wf-task-reason">42 / 500 字</span>
              </label>
              <span className="wf-button-row">
                <Button>保存する</Button>
              </span>
            </div>
            )}
          </section>

          {!setup && (
            <>
              <AiCostsSection marks={false} heading={<M n={9} />} />
              <AutonomyPolicy mark={<M n={3} />} />
              <Accounts mark={<M n={4} />} troubleMark={<M n={5} />} />
              <section id="wf-settings-定期の Task" className="wf-section" aria-labelledby="wf-s-recurring">
                <h2 id="wf-s-recurring" className="wf-section-title">
                  定期の Task <M n={7} />
                </h2>
                <ul className="wf-stack" style={{ gap: 8 }}>
                  {RECURRING.map((rule) => (
                    <li key={rule.title} className="wf-fact">
                      <span className={rule.status === "使っている" ? "wf-pill" : "wf-pill wf-pill--waiting"}>{rule.status}</span>
                      <span>
                        {rule.title}
                        <br />
                        <span className="wf-task-reason">{rule.rule}</span>
                        <br />
                        <span className="wf-task-reason">{rule.next}</span>
                      </span>
                      <span className="wf-button-row">
                        <Button tone="quiet">直す</Button>
                        <Button tone="quiet">{rule.status === "使っている" ? "止める" : "また使う"}</Button>
                        <Button tone="quiet">消す</Button>
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="wf-button-row">
                  <Button>定期の Task を足す</Button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </AppFrame>
  );
}

function RoleCard({ role, mark, annotate }: { role: AiRole; mark: number | null; annotate: boolean }) {
  const checking = role.check?.state === "確かめている";
  const failed = role.check?.state === "通らない" ? role.check : null;
  const state = checking ? "確かめています…" : failed ? "通らなかった" : role.problem ? "認証が通らない" : role.choice === null ? "まだ設定していない" : "✓ 使える";
  const ok = state === "✓ 使える";
  const askKey = role.key.kind === "key" && role.choice !== null && (!role.key.saved || failed !== null || role.problem !== null);
  return (
    <Box kind={role.problem || failed ? "error" : checking ? "waiting" : ok ? "fact" : "mine"} className="wf-role">
      <span className="wf-task-top">
        <h3>{role.name}</h3>
        <span className={ok ? "wf-sub" : role.problem || failed ? "wf-pill wf-error-text" : "wf-pill"}>{state}</span>
        {annotate && mark !== null && <Mark n={mark} />}
      </span>
      <p className="wf-task-reason">{role.use}</p>
      <span className="wf-field">
        <span className="wf-sub">使う AI</span>
        <span className="wf-placeholder-field">
          <span>{role.choice ?? "選んでください"}</span>
          <span aria-hidden="true">▾</span>
        </span>
      </span>
      {role.key.kind === "login" ? (
        <p className="wf-task-reason">{role.key.text}</p>
      ) : askKey ? (
        <label className="wf-field">
          <span className="wf-sub">{role.key.provider} の API キー</span>
          <input type="password" placeholder="貼り付ける" defaultValue={failed || checking ? "sk-ant-api03-…" : ""} aria-invalid={failed !== null} />
        </label>
      ) : (
        role.choice !== null && (
          <p className="wf-task-reason">
            🔒 {role.key.provider} の API キーは保存済み{role.key.sharedWith ? `（${role.key.sharedWith} と同じキー）` : ""}
            {!role.key.sharedWith && <Button tone="quiet">置き換える</Button>}
          </p>
        )
      )}
      {(failed || role.problem) && (
        <p role="alert">
          <span className="wf-error-text">⚠ {failed ? failed.reason : role.problem}</span>
          <br />
          <span className="wf-task-reason">{failed ? failed.fix : "新しいキーを貼り付けると、前のキーと置き換えます"}</span>
        </p>
      )}
      <span className="wf-button-row">
        <Button tone={ok ? "quiet" : "primary"} disabled={checking || role.choice === null}>
          {checking ? "確かめています…" : ok ? "確かめ直す" : role.problem ? "置き換えて確かめる" : askKey ? "確かめて保存する" : failed ? "もう一度確かめる" : "確かめて使う"}
        </Button>
      </span>
    </Box>
  );
}

function AutonomyPolicy({ mark }: { mark: ReactNode }) {
  const [settings, setSettings] = useState(() => OPERATIONS.map((operation) => operation.setting));
  const groups = [...new Set(OPERATIONS.map((operation) => operation.group))];
  return (
    <section id="wf-settings-自動でやってよい範囲" className="wf-section" aria-labelledby="wf-s-autonomy">
      <h2 id="wf-s-autonomy" className="wf-section-title">
        自動でやってよい範囲 {mark}
      </h2>
      <p className="wf-sub">
        自動にした操作は、計画の項目の番が来たら、確かめずにやります。自動で書き込むのは、その Task が追っている事実（その PR・そのスレッド）だけで、ほかへの書き込みは自動にしていても承認を求めます。アカウントごとに決め、外したアカウントの設定は消えます
      </p>
      <table className="wf-policy">
        <thead>
          <tr>
            <th scope="col">操作</th>
            <th scope="col">この操作がすること</th>
            <th scope="col">承認なしで</th>
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group}>
            <tr>
              <th scope="rowgroup" colSpan={3} className="wf-policy-group">
                {group}
                {ACCOUNTS.find((account) => account.label === group)?.status === "つなぎ直しが要る" && <span className="wf-sub">（つなぎ直すまで自動ではしません）</span>}
              </th>
            </tr>
            {OPERATIONS.map((operation, row) => {
              if (operation.group !== group) return null;
              const setting = settings[row] ?? null;
              const shown = setting ?? defaultOf(operation.level);
              return (
                <tr key={operation.name}>
                  <th scope="row">
                    <span className="wf-task-top" style={{ flexWrap: "nowrap" }}>
                      {operation.source && <SourceMarks sources={[operation.source]} />}
                      {operation.name}
                    </span>
                  </th>
                  <td>
                    <span className="wf-pill">{LEVEL_LABELS[operation.level]}</span>
                  </td>
                  <td>
                    {operation.level === "調べる" ? (
                      <span className="wf-sub">いつも自動（読むだけなので）</span>
                    ) : (
                      <span className="wf-task-top">
                        <span className="wf-segmented" role="radiogroup" aria-label={`${operation.name}を承認なしでやるか`}>
                          {(["自動でやる", "承認してから"] as const).map((choice) => (
                            <label key={choice}>
                              <input
                                type="radio"
                                name={`wf-autonomy-${row}`}
                                checked={shown === choice}
                                onChange={() => setSettings((current) => current.map((value, i) => (i === row ? choice : value)))}
                              />
                              {choice}
                            </label>
                          ))}
                        </span>
                        {setting === null && <span className="wf-sub">（決めていないので既定）</span>}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </section>
  );
}

function Accounts({ mark, troubleMark }: { mark: ReactNode; troubleMark: ReactNode }) {
  return (
    <section id="wf-settings-アカウント" className="wf-section" aria-labelledby="wf-s-accounts">
      <h2 id="wf-s-accounts" className="wf-section-title">
        アカウント {mark}
      </h2>
      <p className="wf-sub">外しても、取り込んだ事実と Task は消しません</p>
      <ul className="wf-stack" style={{ gap: 8 }}>
        {ACCOUNTS.map((account, index) => {
          const reconnect = account.status === "つなぎ直しが要る";
          return (
            <li key={account.label} className={`wf-fact${reconnect || account.trouble ? " wf-fact--mine" : ""}${account.status === "外した" ? " wf-fact--off" : ""}`}>
              <SourceMarks sources={[account.source]} />
              <span>
                <strong>{account.label}</strong> <span className="wf-sub">{account.who}</span>
                <br />
                <span className={reconnect ? "wf-pill wf-pill--mine" : "wf-pill"}>
                  {account.status}
                  {account.problem && `（${account.problem}）`}
                </span>{" "}
                <span className="wf-task-reason">{account.detail}</span>
                {account.trouble && (
                  <>
                    <br />
                    <span className="wf-task-top">
                      <span className="wf-pill wf-pill--mine">⚠ {account.trouble.kind}</span>
                      <span className="wf-task-reason">{account.trouble.text}</span>
                      {index === 2 && troubleMark}
                    </span>
                  </>
                )}
              </span>
              <span className="wf-button-row">
                {account.trouble?.actions.map((action, i) => (
                  <Button key={action} tone={i === 0 ? "primary" : "default"}>
                    {action}
                  </Button>
                ))}
                {ACCOUNT_ACTIONS[account.status].map((action, i) => (
                  <Button key={action} tone={i === 0 && (reconnect || account.status === "つないでいない") ? "primary" : "quiet"}>
                    {action}
                  </Button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="wf-button-row">
        <Button>アカウントを足す</Button>
      </div>
    </section>
  );
}

export const SETTINGS_NOTES = [
  { n: 1, text: "AI の認証が通らない間は、ほかの画面を開けない。同期・判定・AI の作業も止める。「〇〇を直す」でその使い道のカードへ飛び、キーの置き換えや選び直しはそこでする" },
  { n: 2, text: "3 つは役割の違いで、確かさの段ではない。それぞれ選んで、認証が通ったときだけ使える。API キーは保存済みかだけを見せ、中身は出さない（置き換えはできる）" },
  { n: 3, text: "つないでいるアカウントごとに決める（会社の GitHub と私用の GitHub で変えられる）。アカウントを足すと並び、外すと設定ごと消える。操作の段は provider が決めているので、上限と比べた答えは「自動でやる／承認してから」の 2 つだけ。段は「この操作がすること」として見せ、選ぶのは 2 択にする。読むだけの操作は止められない" },
  { n: 4, text: "状態ごとに出す操作が変わる。今の状態で最初にやること（つなぐ・つなぎ直す）だけを主要操作にし、外すはどの行でも控えめに置く" },
  { n: 5, text: "取り込みの困りごと（3 回続けて取り込めない・一度に大量に消えた）は、アカウントの行に出し、その場で片付けられるようにする。見通しの「取り込めていない」からここへ来る" },
  { n: 6, text: "困っているアカウントの数を目次に出す。長い画面を下までスクロールしなくても、直すものがあると分かるように" },
  { n: 7, text: "決まりごとに、次にいつ何を作るかを出す（決まりの文だけでは、次の回がいつかを頭で数えないと分からない）。足す・直すは［定期の Task］のダイアログ" },
  { n: 8, text: "AI に渡すあなたの情報（ai-settings.spec の describeYourself）。アカウントごとの名前は、つないだときに分かったものを自動で渡すので、見せるだけ。役割・担当は自分で書く（cc で名前が挙がっただけなのに担当と読み違える、などを防ぐ）。AI に毎回渡すので 500 字まで" },
  { n: 9, text: "AI にかかった費用の概算（Decisions と Generation。Agent は含まない）。AI の設定のすぐ下に置き、どの AI を選ぶかを費用と見比べて決められるようにする。中身の出し分けは「設定/AI の費用」" },
];

export const SETUP_NOTES = [
  { n: 1, text: "3 つのうちいくつ確かめたかを出す。そろうまで、ほかの画面は開けず、同期・判定・AI の作業もしない" },
  { n: 2, text: "まだ設定していない使い道を太い線で示し、上から順に埋める。選ぶ → 確かめて使う の 2 手で済む" },
  { n: 3, text: "AI がないと動かない設定（自動でやってよい範囲・アカウント・定期の Task）は、そろうまで出さない。目次には名前だけ残し、あとで何を決めるかは見せておく" },
  { n: 4, text: "確かめている間は、そのカードのボタンだけを止める。ほかの使い道は同時に設定してよい" },
  { n: 5, text: "通らなかったら、理由と直し方をカードの中に出す。キーは通ったときだけ保存するので、通らなかったキーは残らない。選んだ AI は残す" },
  { n: 6, text: "キーはつなぎ先（OpenAI・Anthropic・Azure）ごとに 1 つ。ほかの使い道で同じつなぎ先のキーをもう保存していれば聞き直さず、どのキーを使うかだけ見せる（Azure OpenAI と Microsoft-Decision は同じ Azure のキー）" },
  { n: 7, text: "選んだプラットフォームのつなぎ先のキーがまだなければ、カードの中で貼り付けてもらう。「確かめて保存する」で、通ったときだけキーチェーンに保存する" },
];

export const SETTINGS_QUESTIONS: string[] = [];
