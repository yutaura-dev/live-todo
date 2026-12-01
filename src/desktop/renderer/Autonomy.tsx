import { SourceMarks } from "../../design/components.js";
import type { AutonomyRow, AutonomyView, InboxCommand } from "../shared/api.js";

type Level = AutonomyRow["level"];
const ORDER: ReadonlyArray<Level> = ["調べる", "ローカルの書き込み", "外への書き込み（下書き）", "外への書き込み（本番）"];
const LEVEL_LABELS: Record<Level, string> = { 調べる: "読むだけ", ローカルの書き込み: "手元で書く", "外への書き込み（下書き）": "外に下書き", "外への書き込み（本番）": "外に書く" };
const isLocal = (level: Level) => level === "調べる" || level === "ローカルの書き込み";

/** 決めていない操作は、手元で書くまでを自動でやる（新しく足された操作が、知らないうちに外へ書かないように。ADR-0023） */
const defaultOf = (level: Level) => (isLocal(level) ? "自動でやる" : "承認してから");
const settingOf = (row: AutonomyRow) => (row.limit === null ? defaultOf(row.level) : ORDER.indexOf(row.limit) >= ORDER.indexOf(row.level) ? "自動でやる" : "承認してから");

const SOURCES = new Set(["github", "slack", "gmail"]);
const sourceOf = (origin: string) => {
  const scheme = origin.split("://")[0] ?? "";
  return SOURCES.has(scheme) ? scheme : null;
};

/**
 * 自動でやってよい範囲（ADR-0023・autonomy-policy.spec）。つないでいるアカウントごとに、その Source の操作を「自動でやる」か「承認してから」から選ぶ。
 * アカウントに属さない操作（Claude Code の作業）は、最後に Claude Code としてまとめる。
 * 段の表（4 段 + 決めない の 5 択）にしない理由: 操作の段は provider が決めていて、どの段を選んでも答えは
 * 「自動でやる」か「承認してから」の 2 通りしかなく、段を覚えて比べないと選べなかったため（デザインと同じ）。
 * 自動でやる＝その操作の段までを上限にする。承認してから＝ひとつ下の段までを上限にする
 */
export function Autonomy(props: { rows: ReadonlyArray<AutonomyView>; onInbox: (command: InboxCommand) => Promise<string | null> }) {
  const send = (group: AutonomyView, row: AutonomyRow, limit: Level | null) => void props.onInbox({ _tag: "SetOperationLimit", account: group.account?.id ?? null, operation: row.operation, limit });
  const choose = (group: AutonomyView, row: AutonomyRow, choice: "自動でやる" | "承認してから") =>
    send(group, row, choice === "自動でやる" ? row.level : (ORDER[ORDER.indexOf(row.level) - 1] ?? "調べる"));
  return (
    <section id="settings-自動でやってよい範囲" className="ui-settings-section" aria-labelledby="settings-autonomy">
      <div className="ui-stack-4">
        <h2 id="settings-autonomy" className="ui-settings-title">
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
        {props.rows.map((group) => {
          const name = group.account?.label ?? "Claude Code";
          const source = group.account === null ? null : sourceOf(group.account.origin);
          return (
            <tbody key={group.account?.id ?? "claude-code"}>
              <tr className="ui-policy-group">
                <th scope="rowgroup" colSpan={3}>
                  <span className="ui-row">
                    {source && <SourceMarks sources={[source]} size={14} />}
                    {name}
                    {group.account?.status === "つなぎ直しが要る" && <span className="ui-sub">つなぎ直すまで自動ではしません</span>}
                  </span>
                </th>
              </tr>
              {group.rows.length === 0 && (
                <tr>
                  <td colSpan={3} className="ui-sub">
                    このアカウントで自動にできる操作は、まだありません
                  </td>
                </tr>
              )}
              {group.rows.map((row) => {
                const shown = settingOf(row);
                const label = group.account === null ? row.label : `${group.account.label}：${row.label}`;
                return (
                  <tr key={row.operation}>
                    <th scope="row">{row.label}</th>
                    <td>
                      <span className={`ui-level ui-level--${isLocal(row.level) ? "local" : "external"}`}>{LEVEL_LABELS[row.level]}</span>
                    </td>
                    <td>
                      {row.level === "調べる" ? (
                        <span className="ui-sub">いつも自動（読むだけなので）</span>
                      ) : (
                        <span className="ui-row">
                          <span className="ui-choice2" role="radiogroup" aria-label={`${label}を承認なしでやるか`}>
                            {(["自動でやる", "承認してから"] as const).map((choice) => (
                              <label key={choice}>
                                <input type="radio" name={`autonomy-${group.account?.id ?? "claude-code"}-${row.operation}`} checked={shown === choice} onChange={() => choose(group, row, choice)} />
                                {choice}
                              </label>
                            ))}
                          </span>
                          {row.limit === null ? (
                            <span className="ui-sub">既定</span>
                          ) : (
                            <button type="button" className="ui-text-button" onClick={() => send(group, row, null)}>
                              既定に戻す
                            </button>
                          )}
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
