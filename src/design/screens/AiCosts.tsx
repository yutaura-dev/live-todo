import { useState } from "react";
import { AppShell, ScreenHead } from "../AppShell.js";
import { Spinner } from "../components.js";

/**
 * AI の費用（specs/ai-settings.spec.ts の判断表「1 行の費用をどう見せるか」「期間の合計の出し方」）。画面の構造はワイヤーフレームの「設定/AI の費用」。
 * Decisions と Generation の概算（USD）だけで、Agent（Claude Code）は含まない。金額は main が単価表で数えたものを受け取り、ここでは数え直さない
 */
export type AiCostPeriod = "今日" | "過去 7 日" | "今月" | "先月";
export const AI_COST_PERIODS: ReadonlyArray<AiCostPeriod> = ["今日", "過去 7 日", "今月", "先月"];

export type AiCostRowData = {
  purpose: string;
  /** 何に使ったか（用途の ID を言葉にしたもの） */
  label: string;
  platform: string;
  model: string;
  calls: number;
  uncountedCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** 単価表にないモデルなら null（0 にしない） */
  usd: number | null;
};
export type AiCostsData = {
  /** 期間の始めと終わりの日（YYYY-MM-DD。どちらも含む） */
  from: string;
  to: string;
  totalUsd: number;
  excludesUnpriced: boolean;
  uses: ReadonlyArray<{ use: "Decisions" | "Generation"; calls: number; usd: number; rows: ReadonlyArray<AiCostRowData> }>;
};

/** 1 セントに届かない額は、0 に丸めて見えなくならないよう、桁を増やして出す */
export const formatUsd = (usd: number) => (usd === 0 ? "$0" : usd >= 0.01 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`);
const formatCount = (count: number) => count.toLocaleString("ja-JP");
const formatDay = (day: string) => {
  const [, month, date] = day.split("-");
  return `${Number(month)} 月 ${Number(date)} 日`;
};

function CostCell({ row }: { row: AiCostRowData }) {
  if (row.usd === null) return <span className="ui-sub">単価が分からない</span>;
  return (
    <span className="ui-costs-cell">
      <span className="ui-num">{formatUsd(row.usd)}</span>
      {row.uncountedCalls > 0 && <span className="ui-sub">数えられなかった {row.uncountedCalls} 回を除く</span>}
    </span>
  );
}

/** 設定の画面の「AI の費用」の節。data が null のあいだは読んでいる */
export function AiCostsBody(props: { id?: string; period: AiCostPeriod; onPeriod: (period: AiCostPeriod) => void; data: AiCostsData | null; problem?: string | null }) {
  const { data } = props;
  return (
    <section id={props.id ?? "settings-AI の費用"} className="ui-settings-section" aria-labelledby="settings-ai-costs">
      <div className="ui-stack-4">
        <h2 id="settings-ai-costs" className="ui-settings-title">
          AI の費用
        </h2>
        <p className="ui-sub">
          Decisions と Generation の概算（USD）です。Agent（Claude Code）は含みません。単価は公開の料金表から入れたもので、トークン数から数えているため、実際の請求とずれることがあります
        </p>
      </div>
      <div className="ui-costs-head">
        <div className="ui-segmented" role="group" aria-label="期間">
          {AI_COST_PERIODS.map((candidate) => (
            <button key={candidate} type="button" aria-pressed={candidate === props.period} onClick={() => props.onPeriod(candidate)}>
              {candidate}
            </button>
          ))}
        </div>
        {data !== null && <span className="ui-sub ui-num">{data.from === data.to ? formatDay(data.from) : `${formatDay(data.from)} 〜 ${formatDay(data.to)}`}</span>}
      </div>
      {props.problem != null && (
        <p className="ui-sub ui-problem-text" role="alert">
          {props.problem}
        </p>
      )}
      {data === null && props.problem == null && <Spinner label="読んでいます" />}
      {data !== null && (
        <>
          <dl className="ui-costs-summary">
            <div className="ui-costs-total">
              <dt className="ui-sub">合計</dt>
              <dd className="ui-num">{formatUsd(data.totalUsd)}</dd>
              {data.excludesUnpriced && <dd className="ui-sub">単価が分からないものを除く</dd>}
            </div>
            {data.uses.map((use) => (
              <div key={use.use} className="ui-costs-use">
                <dt className="ui-sub">{use.use}</dt>
                <dd className="ui-num">{formatUsd(use.usd)}</dd>
                <dd className="ui-sub ui-num">{formatCount(use.calls)} 回</dd>
              </div>
            ))}
          </dl>
          {data.uses.map((use) => (
            <div key={use.use} className="ui-stack-8">
              <h3 className="ui-list-title">{use.use} の内訳</h3>
              {use.rows.length === 0 ? (
                <p className="ui-sub">この期間は呼んでいません</p>
              ) : (
                <table className="ui-policy ui-policy--costs" aria-label={`${use.use} の内訳`}>
                  <thead>
                    <tr>
                      <th scope="col">用途</th>
                      <th scope="col">モデル</th>
                      <th scope="col">回数</th>
                      <th scope="col">入力</th>
                      <th scope="col">出力</th>
                      <th scope="col">金額</th>
                    </tr>
                  </thead>
                  <tbody>
                    {use.rows.map((row) => (
                      <tr key={`${row.purpose}|${row.platform}|${row.model}`}>
                        <th scope="row">{row.label}</th>
                        <td className="ui-costs-model">{row.model}</td>
                        <td>{formatCount(row.calls)}</td>
                        <td>{formatCount(row.inputTokens)}</td>
                        <td>{formatCount(row.outputTokens)}</td>
                        <td>
                          <CostCell row={row} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

// 見本の数（ワイヤーフレームと同じ。金額はアプリの単価表で数えた値: gpt-6-luna は入力 0.1・出力 0、Sonnet 5.5 は入力 2・出力 10 ドル / 100 万トークン）
const row = (purpose: string, label: string, platform: string, model: string, calls: number, inputTokens: number, outputTokens: number, usd: number | null, uncountedCalls = 0): AiCostRowData => ({
  purpose,
  label,
  platform,
  model,
  calls,
  uncountedCalls,
  inputTokens,
  outputTokens,
  usd,
});
const DECISIONS = [
  row("routing.fact-belongs-to-task", "事実がどの Task のものか（振り分け）", "openai-decisions", "gpt-6-luna", 18_400, 22_100_000, 0, 2.21),
  row("routing.fact-requests-work", "事実が作業を求めているか（振り分け）", "openai-decisions", "gpt-6-luna", 9_800, 8_300_000, 0, 0.83),
  row("priority.level", "優先度を決める", "openai-decisions", "gpt-6-luna", 1_200, 960_000, 0, 0.096),
];
const GENERATION = [
  row("plan.draft", "計画を立てる", "anthropic", "claude-sonnet-5-5", 420, 1_800_000, 610_000, 9.7),
  row("task.rewrite", "届いたものを受けて Task を書き直す", "anthropic", "claude-sonnet-5-5", 1_300, 2_600_000, 390_000, 9.1),
  row("task.draft", "Task の題と状況を書く", "anthropic", "claude-sonnet-5-5", 380, 450_000, 76_000, 1.66),
];
const dataOf = (from: string, to: string, decisions: AiCostRowData[], generation: AiCostRowData[]): AiCostsData => {
  const use = (name: "Decisions" | "Generation", rows: AiCostRowData[]) => ({ use: name, calls: rows.reduce((sum, r) => sum + r.calls, 0), usd: rows.reduce((sum, r) => sum + (r.usd ?? 0), 0), rows });
  const uses = [use("Decisions", decisions), use("Generation", generation)];
  return { from, to, totalUsd: uses.reduce((sum, u) => sum + u.usd, 0), excludesUnpriced: [...decisions, ...generation].some((r) => r.usd === null), uses };
};

export type AiCostCase = "ふだん" | "単価が分からないものがある" | "数えられない回がある" | "まだ呼んでいない" | "読んでいる";
export const AI_COST_CASES: Record<AiCostCase, { period: AiCostPeriod; data: AiCostsData | null }> = {
  ふだん: { period: "今月", data: dataOf("2026-11-01", "2026-11-28", DECISIONS, GENERATION) },
  // Azure で独自に付けたデプロイメント名は、単価表に当たらない
  単価が分からないものがある: {
    period: "今月",
    data: dataOf("2026-11-01", "2026-11-28", DECISIONS, [...GENERATION, row("proposal.reason", "提案の理由を書く", "azure-openai", "my-gpt-deploy", 210, 240_000, 52_000, null)]),
  },
  数えられない回がある: {
    period: "過去 7 日",
    data: dataOf(
      "2026-11-22",
      "2026-11-28",
      DECISIONS.map((r) => ({ ...r, calls: r.calls / 4, inputTokens: r.inputTokens / 4, usd: (r.usd ?? 0) / 4 })),
      [row("plan.draft", "計画を立てる", "anthropic", "claude-sonnet-5-5", 104, 430_000, 150_000, 2.36, 12)],
    ),
  },
  まだ呼んでいない: { period: "今日", data: dataOf("2026-11-28", "2026-11-28", [], []) },
  読んでいる: { period: "先月", data: null },
};

/** 設定の画面の中の「AI の費用」の節だけを見せる（期間のボタンは押せるが、見本の数は変わらない） */
export function AiCostsScreen(props: { costCase?: AiCostCase }) {
  const shown = AI_COST_CASES[props.costCase ?? "ふだん"];
  const [period, setPeriod] = useState(shown.period);
  return (
    <AppShell current="設定">
      <ScreenHead title="設定" />
      <div className="ui-settings-body">
        <AiCostsBody period={period} onPeriod={setPeriod} data={shown.data} />
      </div>
    </AppShell>
  );
}
