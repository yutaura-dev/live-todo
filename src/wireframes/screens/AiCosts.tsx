import type { ReactNode } from "react";
import { Mark } from "../parts.js";
import "./ai-costs.css";

/**
 * AI の費用（specs/ai-settings.spec.ts の判断表「1 行の費用をどう見せるか」「期間の合計の出し方」、specs/ai-usage.value.ts）。
 * 決めたい問い: 今月いくらかかったかと、どの用途が費用の大半かが、上から読んですぐ分かるか。単価が分からないものを、0 円と取り違えずに読めるか。
 * Decisions と Generation の概算だけで、Agent（Claude Code）は含まない。金額は USD。
 */
export type CostPeriod = "今日" | "過去 7 日" | "今月" | "先月";
const PERIODS: CostPeriod[] = ["今日", "過去 7 日", "今月", "先月"];

export type CostCase = "ふだん" | "単価が分からないものがある" | "数えられない回がある" | "まだ呼んでいない" | "先月";

type Row = { label: string; model: string; calls: number; input: number; output: number; usd: number | null; uncounted?: number };
type Use = { use: "Decisions" | "Generation"; rows: Row[] };
type Costs = { period: CostPeriod; range: string; uses: Use[] };

// 金額は、アプリの単価表で数えた値（Decisions の gpt-6-luna は入力 0.1・出力 0、Generation の Sonnet 5.5 は入力 2・出力 10 ドル / 100 万トークン。キャッシュなし）
const DECISIONS: Row[] = [
  { label: "事実がどの Task のものか（振り分け）", model: "gpt-6-luna", calls: 18_400, input: 22_100_000, output: 0, usd: 2.21 },
  { label: "事実が作業を求めているか（振り分け）", model: "gpt-6-luna", calls: 9_800, input: 8_300_000, output: 0, usd: 0.83 },
  { label: "優先度を決める", model: "gpt-6-luna", calls: 1_200, input: 960_000, output: 0, usd: 0.096 },
];
const GENERATION: Row[] = [
  { label: "計画を立てる", model: "claude-sonnet-5-5", calls: 420, input: 1_800_000, output: 610_000, usd: 9.7 },
  { label: "届いたものを受けて Task を書き直す", model: "claude-sonnet-5-5", calls: 1_300, input: 2_600_000, output: 390_000, usd: 9.1 },
  { label: "Task の題と状況を書く", model: "claude-sonnet-5-5", calls: 380, input: 450_000, output: 76_000, usd: 1.66 },
];

export const COSTS: Record<CostCase, Costs> = {
  ふだん: { period: "今月", range: "11 月 1 日 〜 11 月 28 日", uses: [{ use: "Decisions", rows: DECISIONS }, { use: "Generation", rows: GENERATION }] },
  単価が分からないものがある: {
    period: "今月",
    range: "11 月 1 日 〜 11 月 28 日",
    uses: [
      { use: "Decisions", rows: DECISIONS },
      // Azure で独自に付けたデプロイメント名は、単価表に当たらない
      { use: "Generation", rows: [...GENERATION, { label: "提案の理由を書く", model: "my-gpt-deploy", calls: 210, input: 240_000, output: 52_000, usd: null }] },
    ],
  },
  数えられない回がある: {
    period: "過去 7 日",
    range: "11 月 22 日 〜 11 月 28 日",
    uses: [
      { use: "Decisions", rows: DECISIONS.map((row) => ({ ...row, calls: Math.round(row.calls / 4), input: Math.round(row.input / 4), usd: (row.usd ?? 0) / 4 })) },
      { use: "Generation", rows: [{ ...GENERATION[0]!, calls: 104, input: 430_000, output: 150_000, usd: 2.36, uncounted: 12 }] },
    ],
  },
  まだ呼んでいない: { period: "今日", range: "11 月 28 日", uses: [{ use: "Decisions", rows: [] }, { use: "Generation", rows: [] }] },
  先月: {
    period: "先月",
    range: "10 月 1 日 〜 10 月 31 日",
    uses: [
      { use: "Decisions", rows: DECISIONS.map((row) => ({ ...row, calls: row.calls * 2, input: row.input * 2, usd: (row.usd ?? 0) * 2 })) },
      { use: "Generation", rows: GENERATION.map((row) => ({ ...row, calls: row.calls * 2, input: row.input * 2, output: row.output * 2, usd: (row.usd ?? 0) * 2 })) },
    ],
  },
};

const usd = (value: number) => (value === 0 ? "$0" : value >= 0.01 ? `$${value.toFixed(2)}` : `$${value.toFixed(4)}`);
const count = (value: number) => value.toLocaleString("ja-JP");
const sum = (rows: Row[]) => rows.reduce((total, row) => total + (row.usd ?? 0), 0);

/** 設定の画面の「AI の費用」の節（AI の節のすぐ下に置く）。heading: 設定の画面に置くときの、見出しの注釈 */
export function AiCostsSection({ costCase = "ふだん", marks = true, heading }: { costCase?: CostCase; marks?: boolean; heading?: ReactNode }) {
  const costs = COSTS[costCase];
  const M = ({ n }: { n: number }) => (marks ? <Mark n={n} /> : null);
  const total = costs.uses.reduce((all, use) => all + sum(use.rows), 0);
  const excludes = costs.uses.some((use) => use.rows.some((row) => row.usd === null));
  return (
    <section id="wf-settings-AI の費用" className="wf-section" aria-labelledby={`wf-s-costs-${costCase}`}>
      <h2 id={`wf-s-costs-${costCase}`} className="wf-section-title">
        AI の費用 {heading}
      </h2>
      <p className="wf-sub">Decisions と Generation の概算（USD）です。Agent（Claude Code）は含みません。単価は公開の料金表から入れたもので、トークン数から数えているため、実際の請求とずれることがあります</p>
      <span className="wf-task-top">
        <span className="wf-segmented" role="radiogroup" aria-label="期間">
          {PERIODS.map((period) => (
            <label key={period}>
              <input type="radio" name={`wf-costs-${costCase}`} defaultChecked={period === costs.period} />
              {period}
            </label>
          ))}
        </span>
        <M n={1} />
      </span>
      <div className="wf-stack" style={{ gap: 4 }}>
        <span className="wf-sub">{costs.range}</span>
        <span className="wf-task-top">
          <strong style={{ fontSize: 24 }}>{usd(total)}</strong>
          {excludes && <span className="wf-sub">単価が分からないものを除く</span>}
          <M n={2} />
        </span>
      </div>
      {costs.uses.map((use, index) => (
        <div key={use.use} className="wf-stack" style={{ gap: 8 }}>
          <span className="wf-task-top">
            <h3>{use.use}</h3>
            <span className="wf-sub">
              {usd(sum(use.rows))} ・ {count(use.rows.reduce((all, row) => all + row.calls, 0))} 回
            </span>
            {index === 0 && <M n={3} />}
          </span>
          {use.rows.length === 0 ? (
            <p className="wf-sub">
              この期間は呼んでいません {index === 0 && <M n={6} />}
            </p>
          ) : (
            <table className="wf-policy wf-policy--costs">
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
                  <tr key={`${row.label}|${row.model}`}>
                    <th scope="row">{row.label}</th>
                    <td>{row.model}</td>
                    <td>{count(row.calls)}</td>
                    <td>{count(row.input)}</td>
                    <td>{count(row.output)}</td>
                    <td>
                      {row.usd === null ? (
                        <span className="wf-task-top" style={{ justifyContent: "flex-end" }}>
                          <span className="wf-sub">単価が分からない</span>
                          <M n={4} />
                        </span>
                      ) : (
                        <span className="wf-stack" style={{ gap: 2, alignItems: "flex-end" }}>
                          <span>{usd(row.usd)}</span>
                          {row.uncounted !== undefined && (
                            <span className="wf-task-top" style={{ justifyContent: "flex-end" }}>
                              <span className="wf-task-reason" style={{ whiteSpace: "nowrap" }}>
                                数えられなかった {row.uncounted} 回を除く
                              </span>
                              <M n={5} />
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </section>
  );
}

/** 費用の節を 1 つだけ見せる（注釈つき） */
export function CostsSingle({ costCase = "ふだん" }: { costCase?: CostCase }) {
  return (
    <div className="wf" style={{ padding: 32, maxWidth: 960 }}>
      <h1 className="wf-title">AI の費用（{costCase}）</h1>
      <AiCostsSection costCase={costCase} />
    </div>
  );
}

export const COSTS_NOTES = [
  { n: 1, text: "期間は 今日・過去 7 日・今月・先月 から選ぶ。初めは今月（請求の区切りに合わせる）。日はこの Mac の暦の日で数える" },
  { n: 2, text: "合計を一番大きく出す。単価が分からないものがあれば、合計には入れず、入れていないことを添える（判断表「期間の合計の出し方」）" },
  { n: 3, text: "使い道（Decisions・Generation）ごとに小計と回数を出し、その下に用途 × モデルの内訳を金額の大きい順に並べる。用途は問い・書き物の ID ではなく、何に使ったかの言葉で出す。どこに費用がかかっているかを上から読めるように" },
  { n: 4, text: "単価表にないモデル（Azure で独自に付けたデプロイメント名など）は、0 円にせず「単価が分からない」と出す（かからなかったように見えるため）。回数とトークン数は出す" },
  { n: 5, text: "provider がトークン数を返さなかった回は数えられないので、金額は数えた回だけで出し、除いた回数を添える" },
  { n: 6, text: "その期間に呼んでいなければ、表を出さずに一言だけ出す（記録はこの機能を入れたときから始まるので、入れた直後はここになる）" },
];

export const COSTS_QUESTIONS: string[] = [];
