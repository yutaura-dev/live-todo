/**
 * 取り込みの回の記録（取り込みの様子の画面で、終わった取り込みとして時間の軸に並べる 1 行）。
 * 取り込み（Sync）が取りに行くたびに 1 つ足し、新しいものから 500 件だけ残す。見せるためだけのもので、取り込みの段階やカーソルを変えない。
 * 事実の本文やトークンは持たない（ログに出さないのと同じ理由。何件変わったかだけを持つ）。
 */
export type SyncRun = {
  /** いつ取りに行ったか（終わった時刻） */
  at: string;
  /** どの取り込みの回か @ref sync */
  syncId: string;
  /** 結果 */
  result: Result;
  /** 取り込めなかった理由（取り込めなかったときだけ） */
  reason: "回数の上限" | "ネットワーク" | "Source のエラー" | "想定外の応答" | "トークンが通らない" | "カーソルが使えない" | null;
  /** 増えた・変わった・消えた事実の数（取り込めたときだけ数え、ほかは 0。一度に大量に消えたときは、反映を止めた消えた数を removed に持つ） */
  added: number;
  changed: number;
  removed: number;
};

export type Result = "取り込めた" | "取り込めなかった" | "一度に大量に消えた";

export const invariants = {
  "取り込めなかったときだけ理由がある": (run: SyncRun) => (run.result === "取り込めなかった") === (run.reason !== null),
  "取り込めなかったときは、何も変わっていない": (run: SyncRun) => run.result !== "取り込めなかった" || run.added + run.changed + run.removed === 0,
  "一度に大量に消えたときは、消えた数だけを持つ": (run: SyncRun) => run.result !== "一度に大量に消えた" || (run.added === 0 && run.changed === 0 && run.removed > 0),
  "数は 0 以上": (run: SyncRun) => run.added >= 0 && run.changed >= 0 && run.removed >= 0,
};

export const examples = {
  valid: {
    変化なし: { at: "2026-12-01T09:01:00Z", syncId: "github-work", result: "取り込めた", reason: null, added: 0, changed: 0, removed: 0 },
    "2 件変わった": { at: "2026-12-01T09:02:00Z", syncId: "github-work", result: "取り込めた", reason: null, added: 0, changed: 2, removed: 0 },
    ネットワーク: { at: "2026-12-01T09:00:00Z", syncId: "slack-acme/canvas", result: "取り込めなかった", reason: "ネットワーク", added: 0, changed: 0, removed: 0 },
    大量に消えた: { at: "2026-12-01T09:02:00Z", syncId: "github-work", result: "一度に大量に消えた", reason: null, added: 0, changed: 0, removed: 182 },
  },
  invalid: {
    理由のない失敗: { at: "2026-12-01T09:00:00Z", syncId: "github-work", result: "取り込めなかった", reason: null, added: 0, changed: 0, removed: 0 },
    "取り込めたのに理由がある": { at: "2026-12-01T09:00:00Z", syncId: "github-work", result: "取り込めた", reason: "ネットワーク", added: 1, changed: 0, removed: 0 },
    "失敗したのに変わった": { at: "2026-12-01T09:00:00Z", syncId: "github-work", result: "取り込めなかった", reason: "ネットワーク", added: 1, changed: 0, removed: 0 },
    "消えていないのに大量に消えた": { at: "2026-12-01T09:00:00Z", syncId: "github-work", result: "一度に大量に消えた", reason: null, added: 0, changed: 0, removed: 0 },
  },
} satisfies { valid: Record<string, SyncRun>; invalid: Record<string, SyncRun> };
