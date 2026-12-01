import { Mark } from "../parts.js";
import "./routing-trend.css";

/**
 * 振り分け待ちの数の推移（specs/sync.spec.ts の判断表「推移の点の間隔」「推移の点の値」、specs/routing-backlog.value.ts）。
 * 決めたい問い: 振り分けが進んでいるか・増えているか・止まっているかが、数 1 つより早く読めるか。窓の切り替えをどこに置くか。
 * 線は窓の長さによらず 60〜72 点。右端が今で、開いているあいだは数が変わるたびに右端を伸ばす。
 */
export type TrendWindow = "6 時間" | "1 時間" | "15 分" | "5 分";
export const TREND_WINDOWS: TrendWindow[] = ["6 時間", "1 時間", "15 分", "5 分"];

export type TrendCase = "減っている" | "増えている" | "進んでいない" | "起動した直後" | "なくなった";

/** 点（null は「出さない」区間。窓の中で一度も数える前） */
type Trend = { window: TrendWindow; points: Array<number | null> };

const line = (from: number, to: number, n: number, wobble = 0) => Array.from({ length: n }, (_, i) => Math.round(from + ((to - from) * i) / (n - 1) + (i % 3 === 1 ? wobble : 0)));

export const TRENDS: Record<TrendCase, Trend> = {
  減っている: { window: "1 時間", points: line(3490, 3120, 60, 6) },
  増えている: { window: "15 分", points: [...line(420, 410, 30), ...line(410, 980, 8), ...line(980, 960, 22)] },
  進んでいない: { window: "5 分", points: Array.from({ length: 60 }, () => 3120) },
  起動した直後: { window: "6 時間", points: [...Array.from({ length: 64 }, () => null), ...line(3490, 3462, 8)] },
  なくなった: { window: "1 時間", points: [...line(42, 0, 40), ...Array.from({ length: 20 }, () => 0)] },
};

const W = 320;
const H = 48;

/** 線と目盛り（目盛りは上端の数・0・窓の両端の時刻だけ。細かい目盛りは読む人の判断に要らないので描かない） */
function TrendLine({ trend }: { trend: Trend }) {
  const known = trend.points.filter((p): p is number => p !== null);
  // 縦軸を 0 からにしない理由: 数千件のうち数百件の増減が平らに見え、減っているかが読めないため。窓の中の最小〜最大に合わせ、両端に数を書く
  const flat = Math.min(...known) === Math.max(...known);
  const low = flat ? Math.max(0, Math.min(...known) - 1) : Math.min(...known);
  const top = flat ? Math.max(...known) + 1 : Math.max(...known);
  const pad = (top - low) * 0.1;
  const x = (i: number) => (i / (trend.points.length - 1)) * W;
  const y = (v: number) => H - ((v - low + pad) / (top - low + pad * 2)) * H;
  const path = trend.points
    .map((p, i) => (p === null ? null : `${x(i).toFixed(1)},${y(p).toFixed(1)}`))
    .filter((p): p is string => p !== null)
    .join(" ");
  const firstKnown = trend.points.findIndex((p) => p !== null);
  return (
    <figure className="wf-trend-figure">
      <span className="wf-trend-axis-y">
        <span>{Math.max(...known).toLocaleString()}</span>
        {!flat && <span>{Math.min(...known).toLocaleString()}</span>}
      </span>
      <svg className="wf-trend-svg" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`振り分け待ちの推移（${trend.window}）`}>
        <line x1="0" y1={H} x2={W} y2={H} className="wf-trend-base" />
        {firstKnown > 0 && <rect x="0" y="0" width={x(firstKnown)} height={H} className="wf-trend-unknown" />}
        <polyline points={path} className="wf-trend-line" />
      </svg>
    </figure>
  );
}

/** 推移の欄（振り分け待ちの数のすぐ下に置く） */
export function RoutingTrend({ trendCase = "減っている", marks = true }: { trendCase?: TrendCase; marks?: boolean }) {
  const trend = TRENDS[trendCase];
  return (
    <section className="wf-trend" aria-labelledby={`wf-trend-${trendCase}`}>
      <span className="wf-trend-head">
        <span id={`wf-trend-${trendCase}`} className="wf-sub">
          推移
        </span>
        {marks && <Mark n={1} />}
        <span className="wf-trend-windows" role="tablist" aria-label="窓">
          {TREND_WINDOWS.map((w) => (
            <button key={w} type="button" role="tab" aria-selected={w === trend.window} className={`wf-trend-window${w === trend.window ? " wf-trend-window--on" : ""}`}>
              {w}
            </button>
          ))}
        </span>
        {marks && <Mark n={2} />}
      </span>
      <span className="wf-trend-head">
        <TrendLine trend={trend} />
        {marks && <Mark n={trendCase === "起動した直後" ? 4 : 3} />}
      </span>
    </section>
  );
}

/** 推移の欄を 1 つだけ見せる（注釈つき） */
export function TrendSingle({ trendCase = "減っている" }: { trendCase?: TrendCase }) {
  return (
    <div className="wf" style={{ padding: 32 }}>
      <h1 className="wf-title">振り分け待ちの推移（{trendCase}）</h1>
      <RoutingTrend trendCase={trendCase} />
    </div>
  );
}

/** 推移の出し分け（窓と、線の形がどう読めるか） */
export function TrendBoard() {
  return (
    <div className="wf" style={{ padding: 32 }}>
      <h1 className="wf-title">振り分け待ちの推移の出し分け</h1>
      <p className="wf-sub" style={{ marginBlockEnd: 24 }}>
        取り込みの様子の画面の、要約の行の右側だけを切り出したもの。窓を変えると、同じ欄の線だけが変わる
      </p>
      <div className="wf-trend-board">
        {(Object.keys(TRENDS) as TrendCase[]).map((c) => (
          <div key={c} className="wf-sync-board-cell">
            <strong>{c}</strong>
            <RoutingTrend trendCase={c} marks={false} />
          </div>
        ))}
      </div>
    </div>
  );
}

export const TREND_NOTES = [
  { n: 1, text: "振り分け待ちの数のすぐ右（画面の右端まで離さない）に、小さな線（高さ 48px ほど）で置く。数 1 つでは、進んでいるのか止まっているのかが分からないため。目盛りは上下の数だけにし（時刻は書かない。窓の長さは上のボタンで分かり、右端が今）、取り込みの時系列より目立たせない" },
  { n: 2, text: "窓は 6 時間・1 時間・15 分・5 分。初めは 1 時間。選んだ窓は画面を開き直すまで覚える。どの窓でも点は 60〜72 個（判断表「推移の点の間隔」）" },
  { n: 3, text: "縦軸は 0 からではなく、窓の中の最小〜最大に合わせる（数千件のうちの数百件の増減でも、減っているかが読めるように）。線の右端が今。開いているあいだは、振り分け待ちの数が変わるたびに右端を伸ばす。線の下に文は出さない（今の数は左の「振り分け待ち」に出ている）" },
  { n: 4, text: "推移は DB に 6 時間分だけ残すので、アプリを開き直しても線は続く。アプリを閉じていた間など、窓の中で一度も数えていない区間は線を引かず、薄い面にする（0 件と取り違えないため。判断表「推移の点の値」）" },
];

export const TREND_QUESTIONS = ["減る速さから「このままだとあと何時間」を出すか？"];
