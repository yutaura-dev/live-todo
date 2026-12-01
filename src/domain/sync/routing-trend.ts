// specs/routing-backlog.value.ts・specs/sync.spec.ts の判断表「推移の点の間隔」「推移の点の値」

export const TREND_WINDOWS = ["6 時間", "1 時間", "15 分", "5 分"] as const;
export type TrendWindow = (typeof TREND_WINDOWS)[number];

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const WINDOW_MS: Record<TrendWindow, number> = { "6 時間": 360 * MINUTE, "1 時間": 60 * MINUTE, "15 分": 15 * MINUTE, "5 分": 5 * MINUTE };
const STEP_MS: Record<TrendWindow, number> = { "6 時間": 5 * MINUTE, "1 時間": MINUTE, "15 分": 15 * SECOND, "5 分": 5 * SECOND };

/** 推移の記録を残す長さ（いちばん長い窓と同じ） */
export const TREND_RETENTION_MS = WINDOW_MS["6 時間"];
const MIN_GAP_MS = STEP_MS["5 分"];
const HEARTBEAT_MS = MINUTE;
/** これより前に数えたきりなら、アプリが数えていなかった（閉じていた）とする。1 分に 1 回は数えるので、その倍 */
const STALE_MS = 2 * HEARTBEAT_MS;

/** 振り分け待ちの数を数えた 1 点（at はミリ秒） */
export type BacklogPoint = { readonly at: number; readonly pending: number };
export type Trend = Record<TrendWindow, ReadonlyArray<number | null>>;

/** 数えた数を記録するか（変わったら 5 秒に 1 点まで、変わらなくても 1 分に 1 点） */
export function shouldRecord(last: BacklogPoint | undefined, pending: number, now: number): boolean {
  if (last === undefined) return true;
  const elapsed = now - last.at;
  return last.pending !== pending ? elapsed >= MIN_GAP_MS : elapsed >= HEARTBEAT_MS;
}

/**
 * 窓の長さに合わせた区間ごとに 1 点にする（points は古い順）。区間の終わりまでに最後に数えた数を、その区間の点にする。
 * 区間の中で数えていなければ前の点のまま、前の点が 2 分より前なら（アプリが数えていなかった）点を出さない
 */
export function trendPoints(points: ReadonlyArray<BacklogPoint>, window: TrendWindow, now: number): Array<number | null> {
  const step = STEP_MS[window];
  const count = WINDOW_MS[window] / step;
  const start = now - WINDOW_MS[window];
  const stale = Math.max(step, STALE_MS);
  const result: Array<number | null> = [];
  let cursor = 0;
  let last: BacklogPoint | undefined;
  for (let index = 0; index < count; index++) {
    const end = start + (index + 1) * step;
    while (cursor < points.length && points[cursor]!.at <= end) last = points[cursor++];
    result.push(last !== undefined && end - last.at <= stale ? last.pending : null);
  }
  return result;
}

export const trendOf = (points: ReadonlyArray<BacklogPoint>, now: number): Trend => ({
  "6 時間": trendPoints(points, "6 時間", now),
  "1 時間": trendPoints(points, "1 時間", now),
  "15 分": trendPoints(points, "15 分", now),
  "5 分": trendPoints(points, "5 分", now),
});
