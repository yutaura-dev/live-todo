import { SourceMarks } from "../../design/components.js";
import type { AutonomyView, InboxCommand } from "../shared/api.js";

type Level = AutonomyView["level"];
const ORDER: ReadonlyArray<Level> = ["調べる", "ローカルの書き込み", "外への書き込み（下書き）", "外への書き込み（本番）"];
const LEVEL_LABELS: Record<Level, string> = { 調べる: "読むだけ", ローカルの書き込み: "手元で書く", "外への書き込み（下書き）": "外に下書き", "外への書き込み（本番）": "外に書く" };
const isLocal = (level: Level) => level === "調べる" || level === "ローカルの書き込み";

/** 決めていない操作は、手元で書くまでを自動でやる（新しく足された操作が、知らないうちに外へ書かないように。ADR-0023） */
const defaultOf = (level: Level) => (isLocal(level) ? "自動でやる" : "承認してから");
const settingOf = (row: AutonomyView) => (row.limit === null ? defaultOf(row.level) : ORDER.indexOf(row.limit) >= ORDER.indexOf(row.level) ? "自動でやる" : "承認してから");

const GROUPS: Record<string, { name: string; source: string | null }> = {
  github: { name: "GitHub", source: "github" },
  slack: { name: "Slack", source: "slack" },
  gmail: { name: "Gmail", source: "gmail" },
  "claude-code": { name: "Claude Code", source: null },
};
const groupOf = (operation: string) => {
  const prefix = operation.split(".")[0] ?? operation;
  return GROUPS[prefix] ?? { name: prefix, source: null };
};

/**
 * 自動でやってよい範囲（ADR-0023・autonomy-policy.spec）。操作ごとに「自動でやる」か「承認してから」を選ぶ。
 * 段の表（4 段 + 決めない の 5 択）にしない理由: 操作の段は provider が決めていて、どの段を選んでも答えは
 * 「自動でやる」か「承認してから」の 2 通りしかなく、段を覚えて比べないと選べなかったため（デザインと同じ）。
 * 自動でやる＝その操作の段までを上限にする。承認してから＝ひとつ下の段までを上限にする
 */
export function Autonomy(props: { rows: ReadonlyArray<AutonomyView>; onInbox: (command: InboxCommand) => Promise<string | null> }) {
  const groups = [...new Set(props.rows.map((row) => groupOf(row.operation).name))];
  const choose = (row: AutonomyView, choice: "自動でやる" | "承認してから") => {
    const limit = choice === "自動でやる" ? row.level : (ORDER[ORDER.indexOf(row.level) - 1] ?? "調べる");
    void props.onInbox({ _tag: "SetOperationLimit", operation: row.operation, limit });
  };
  return (
    <section id="settings-自動でやってよい範囲" className="ui-settings-section" aria-labelledby="settings-autonomy">
      <div className="ui-stack-4">
        <h2 id="settings-autonomy" className="ui-settings-title">
          自動でやってよい範囲
        </h2>
        <p className="ui-sub">
          自動にした操作は、計画の項目の番が来たら確かめずにやります。自動で書き込むのは、その Task が追っている事実（その PR・そのスレッド）だけで、ほかへの書き込みは自動にしていても承認を求めます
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
          const rows = props.rows.filter((row) => groupOf(row.operation).name === group);
          const source = groupOf(rows[0]?.operation ?? "").source;
          return (
            <tbody key={group}>
              <tr className="ui-policy-group">
                <th scope="rowgroup" colSpan={3}>
                  <span className="ui-row">
                    {source && <SourceMarks sources={[source]} size={14} />}
                    {group}
                  </span>
                </th>
              </tr>
              {rows.map((row) => {
                const shown = settingOf(row);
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
                          <span className="ui-choice2" role="radiogroup" aria-label={`${row.label}を承認なしでやるか`}>
                            {(["自動でやる", "承認してから"] as const).map((choice) => (
                              <label key={choice}>
                                <input type="radio" name={`autonomy-${row.operation}`} checked={shown === choice} onChange={() => choose(row, choice)} />
                                {choice}
                              </label>
                            ))}
                          </span>
                          {row.limit === null ? (
                            <span className="ui-sub">既定</span>
                          ) : (
                            <button type="button" className="ui-text-button" onClick={() => void props.onInbox({ _tag: "SetOperationLimit", operation: row.operation, limit: null })}>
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
