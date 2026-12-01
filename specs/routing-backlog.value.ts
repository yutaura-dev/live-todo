/**
 * 振り分け待ちの数の記録（取り込みの様子の画面で、振り分け待ちの推移として並べる 1 点）。
 * アプリは振り分け待ちの数が変わるたびに 1 点足し（ただし 5 秒に 1 点まで。いちばん短い窓の点の間隔が 5 秒なので、それより細かく足しても線は変わらない）、変わらなくても 1 分に 1 回は足す（横ばいのあいだも線が途切れないように）。6 時間より前の点は捨てる（画面の窓のいちばん長いものが 6 時間のため）。
 * 点は手元の DB に残す（アプリを開き直しても線が途切れないように。初めの取り込みのような長い振り分けの様子を追えるため）。アプリを閉じていたあいだの点はない。
 * 見せるためだけのもので、振り分けの段階や順番を変えない。どの事実が待っているかは持たない（数だけ）。
 */
export type RoutingBacklogPoint = {
  /** いつ数えたか */
  at: string;
  /** そのときの振り分け待ちの数（レールと取り込みの様子に出している数と同じ） */
  pending: number;
};

export const invariants = {
  "数は 0 以上の整数": (point: RoutingBacklogPoint) => Number.isInteger(point.pending) && point.pending >= 0,
  "時刻がある": (point: RoutingBacklogPoint) => point.at !== "",
};

export const examples = {
  valid: {
    溜まっている: { at: "2026-12-01T09:02:00Z", pending: 3490 },
    なくなった: { at: "2026-12-01T15:02:00Z", pending: 0 },
  },
  invalid: {
    "数がマイナス": { at: "2026-12-01T09:02:00Z", pending: -1 },
    "数が整数でない": { at: "2026-12-01T09:02:00Z", pending: 1.5 },
    "時刻がない": { at: "", pending: 12 },
  },
} satisfies { valid: Record<string, RoutingBacklogPoint>; invalid: Record<string, RoutingBacklogPoint> };
