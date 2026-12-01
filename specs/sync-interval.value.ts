/**
 * 取り込む間隔（Source ごとに 1 つ。GitHub・Slack・Gmail など）。ユーザーが取り込みの様子の画面で選ぶ。
 * 選べる値を決めておくのは、細かすぎる間隔（数秒）で Source の回数の上限に当たらないようにするのと、長すぎる間隔で「止まっているかもしれない」の知らせ（予定から 10 分）より取り込みが遅くなりすぎないようにするため。
 * 選んでいない Source は 1 分にする。アカウントごとではなく Source ごとに持つ（同じ Source のアカウントは、同じ間隔で取りに行く）。
 */
export type SyncInterval = {
  /** どの Source の間隔か */
  source: "github" | "slack" | "gmail";
  /** 何分おきに取りに行くか */
  minutes: number;
};

const CHOICES = [1, 2, 3, 5, 10, 15];

export const invariants = {
  "間隔は 1・2・3・5・10・15 分のどれか": (interval: SyncInterval) => CHOICES.includes(interval.minutes),
};

export const examples = {
  valid: {
    既定の: { source: "github", minutes: 1 },
    "Slack を 3 分おき": { source: "slack", minutes: 3 },
    いちばん長い: { source: "gmail", minutes: 15 },
  },
  invalid: {
    "0 分": { source: "github", minutes: 0 },
    "選べない値": { source: "slack", minutes: 4 },
    "長すぎる": { source: "gmail", minutes: 60 },
  },
} satisfies { valid: Record<string, SyncInterval>; invalid: Record<string, SyncInterval> };
