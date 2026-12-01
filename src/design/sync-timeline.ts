import { notifyFailure, railStatus, railTrouble, STALL_MINUTES, stalled, SyncError } from "../domain/sync/sync.js";
import { Schema } from "effect";

/**
 * 取り込みの様子の画面（specs/sync.spec.ts）で、時間の軸に並べるものを組み立てる。
 * デザインの画面（サンプルデータ）と実装の画面（main のデータ）の両方が、同じ組み立てで描く。
 * 時刻は ISO の文字列で受け取り、書き方（9:02・11/30 18:40）はここで決める。
 */
export type SyncStreamData = {
  /** 取り込みの記録の ID（アカウント×種類ごと） */
  id: string;
  accountLabel: string;
  source: string;
  stream: string;
  status: "待っている" | "取り込んでいる" | "ユーザー待ち" | "止めている" | "外した";
  lastSucceededAt: string | null;
  nextRunAt: string;
  failures: number;
  lastError: string | null;
  intervalMinutes: number;
  /** アカウントがつなぎ直しが要るなら、その理由 */
  accountProblem: string | null;
  /** 一度に大量に消えて確かめているなら、消えた数 */
  pendingRemoved: number | null;
};

export type SyncRunData = {
  at: string;
  syncId: string;
  result: "取り込めた" | "取り込めなかった" | "一度に大量に消えた";
  reason: string | null;
  added: number;
  changed: number;
  removed: number;
};

export type Tone = "ふつう" | "変化なし" | "遅れ" | "困った";
export type TimelineEntry = { key: string; at: string; source: string; accountLabel: string; stream: string; text: string; tone: Tone };
export type PastSlot =
  | { kind: "変化あり"; label: string; changed: TimelineEntry[]; quiet: TimelineEntry[] }
  | { kind: "変化なし"; label: string; quiet: TimelineEntry[] };

const MINUTE = 60_000;
const epoch = (iso: string) => new Date(iso).getTime();

// 書式は timeZone ごとに 1 つ作って使い回す。呼ぶたびに作らない理由: Intl.DateTimeFormat を作るのは重く（ICU の準備が走る）、
// 取り込みの記録 500 回を並べると数十万回作ることになり、画面が数秒止まったため
const formats = new Map<string | undefined, Intl.DateTimeFormat>();
const formatOf = (timeZone?: string) => {
  const cached = formats.get(timeZone);
  if (cached !== undefined) return cached;
  const format = new Intl.DateTimeFormat("ja-JP", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hourCycle: "h23" });
  formats.set(timeZone, format);
  return format;
};

const parts = (iso: string, timeZone?: string) => {
  const format = formatOf(timeZone);
  const map = Object.fromEntries(format.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  return { day: `${map["year"]}-${map["month"]}-${map["day"]}`, date: `${map["month"]}/${map["day"]}`, time: `${map["hour"]}:${map["minute"]}` };
};

/** 今日なら時刻だけ（9:02）、今日でなければ日付も付ける（11/30 18:40）。timeZone はテストで固定するときだけ渡す */
export const clockOf = (iso: string, now: string, timeZone?: string) => {
  const target = parts(iso, timeZone);
  return target.day === parts(now, timeZone).day ? target.time : `${target.date} ${target.time}`;
};

/** すべて取り込めた時刻（止めていない取り込みのうち、いちばん古い最後に取り込めた時刻）。まだ一度も取り込めていないものがあれば、初めの取り込みを待っている */
export const oldestSucceeded = (streams: ReadonlyArray<SyncStreamData>): { waitingFirst: boolean; oldest: string | null } => {
  const counted = streams.filter((stream) => stream.status !== "外した");
  if (counted.some((stream) => stream.lastSucceededAt === null)) return { waitingFirst: true, oldest: null };
  const times = counted.flatMap((stream) => (stream.lastSucceededAt === null ? [] : [stream.lastSucceededAt]));
  return { waitingFirst: false, oldest: times.length === 0 ? null : times.reduce((a, b) => (epoch(a) <= epoch(b) ? a : b)) };
};

/** 予定から何分過ぎたか（awakeSince: アプリが起きた時刻。スリープしていた間は数えない） */
export const minutesLate = (nextRunAt: string, now: string, awakeSince?: string) =>
  Math.max(0, Math.floor((epoch(now) - Math.max(epoch(nextRunAt), awakeSince === undefined ? 0 : epoch(awakeSince))) / MINUTE));

const entryOf = (stream: SyncStreamData, at: string, text: string, tone: Tone, key = `${stream.id}@${at}`): TimelineEntry => ({
  key,
  at,
  source: stream.source,
  accountLabel: stream.accountLabel,
  stream: stream.stream,
  text,
  tone,
});

/** これからの予定。待っている取り込みの次の 1 回だけを、新しい順に並べる（2 回目以降まで並べると、1 分おきの取り込みで埋まるため） */
export const upcomingOf = (streams: ReadonlyArray<SyncStreamData>, now: string, awakeSince?: string): TimelineEntry[] =>
  streams
    .filter((stream) => stream.status === "待っている" && stream.accountProblem === null)
    .map((stream) => {
      const late = minutesLate(stream.nextRunAt, now, awakeSince);
      if (late >= STALL_MINUTES) return entryOf(stream, stream.nextRunAt, `予定を ${late} 分過ぎても始まっていない`, "困った");
      if (stream.failures > 0) return entryOf(stream, stream.nextRunAt, `やり直す（${stream.failures + 1} 回目。失敗が続いたので間をあけている）`, stream.failures >= 3 ? "困った" : "遅れ");
      return entryOf(stream, stream.nextRunAt, `取りに行く（${stream.intervalMinutes} 分おき）`, "ふつう");
    })
    .toSorted((a, b) => epoch(b.at) - epoch(a.at));

export const runningOf = (streams: ReadonlyArray<SyncStreamData>, now: string): TimelineEntry[] =>
  streams
    .filter((stream) => stream.status === "取り込んでいる")
    .map((stream) => entryOf(stream, now, stream.lastSucceededAt === null ? "初めの取り込みをしている…" : "取り込んでいる…", "ふつう"));

/** 予定のない取り込み（止めている・確かめてほしい）。時間の軸に置けないので、まとめて出す */
export const heldOf = (streams: ReadonlyArray<SyncStreamData>) =>
  streams.filter((stream) => stream.status === "ユーザー待ち" || stream.status === "止めている" || (stream.accountProblem !== null && stream.status !== "外した"));

const countText = (run: SyncRunData) =>
  [run.added > 0 ? `${run.added} 件増えた` : null, run.changed > 0 ? `${run.changed} 件変わった` : null, run.removed > 0 ? `${run.removed} 件消えた` : null].filter((text) => text !== null).join("・");

const runEntry = (run: SyncRunData, stream: SyncStreamData, index: number): TimelineEntry => {
  const key = `${run.syncId}@${run.at}#${index}`;
  if (run.result === "取り込めなかった") return entryOf(stream, run.at, `取り込めなかった（${run.reason ?? "理由が分からない"}）`, run.reason === "トークンが通らない" ? "困った" : "遅れ", key);
  if (run.result === "一度に大量に消えた") return entryOf(stream, run.at, `一度に ${run.removed} 件消えた。確かめるまで反映していない`, "困った", key);
  const counts = countText(run);
  return counts === "" ? entryOf(stream, run.at, "変化なし", "変化なし", key) : entryOf(stream, run.at, `取り込めた・${counts}`, "ふつう", key);
};

/**
 * 終わった取り込みを、新しい順に時刻（分）ごとにまとめる。
 * 変化なしの回は消さずに寄せる: 同じ時刻に変化があればその下の 1 行に、変化なしだけの時刻が続けば 1 行に（取りに行けていることは見えるままにする）
 */
export const pastSlots = (runs: ReadonlyArray<SyncRunData>, streams: ReadonlyArray<SyncStreamData>, now: string, timeZone?: string): PastSlot[] => {
  const byId = new Map(streams.map((stream) => [stream.id, stream]));
  const entries = runs
    .flatMap((run, index) => {
      const stream = byId.get(run.syncId);
      return stream === undefined ? [] : [runEntry(run, stream, index)];
    })
    .toSorted((a, b) => epoch(b.at) - epoch(a.at));
  const slots: PastSlot[] = [];
  let rangeEnd: string | null = null;
  // Map は入れた順を保つので、新しい時刻から並ぶ
  const byLabel = new Map<string, TimelineEntry[]>();
  for (const entry of entries) {
    const label = clockOf(entry.at, now, timeZone);
    const here = byLabel.get(label);
    if (here === undefined) byLabel.set(label, [entry]);
    else here.push(entry);
  }
  for (const [label, here] of byLabel) {
    const changed = here.filter((entry) => entry.tone !== "変化なし");
    const quiet = here.filter((entry) => entry.tone === "変化なし");
    const last = slots.at(-1);
    if (changed.length > 0) {
      slots.push({ kind: "変化あり", label, changed, quiet });
      rangeEnd = null;
    } else if (last?.kind === "変化なし" && rangeEnd !== null) {
      slots[slots.length - 1] = { kind: "変化なし", label: `${label}〜${rangeEnd}`, quiet: [...last.quiet, ...quiet] };
    } else {
      slots.push({ kind: "変化なし", label, quiet });
      rangeEnd = label;
    }
  }
  return slots;
};

const isSyncError = Schema.is(SyncError);

export type RailView = { state: "ok" | "problem"; text: string; sub?: string };

/**
 * 左のレールに出す取り込みの様子（判断表「レールで知らせる困りごと」「レールに出す取り込みの様子」）。
 * AI を設定するまで止めているときは、レールの側で先に出すので、ここでは数えない
 */
export const railViewOf = (input: { streams: ReadonlyArray<SyncStreamData>; routingPending: number; now: string; awakeSince?: string; timeZone?: string }): RailView => {
  const streams = input.streams.filter((stream) => stream.status !== "外した");
  const reconnect = streams.find((stream) => stream.accountProblem !== null);
  const removal = streams.find((stream) => stream.status === "ユーザー待ち");
  const failing = streams.find((stream) => stream.lastError !== null && isSyncError(stream.lastError) && notifyFailure(stream.failures, stream.lastError) === "知らせる");
  const stuck = streams.find((stream) => stalled(stream.status, minutesLate(stream.nextRunAt, input.now, input.awakeSince)) === "知らせる" && stream.accountProblem === null);
  const { waitingFirst, oldest } = oldestSucceeded(streams);
  const oldestText = oldest === null ? "" : clockOf(oldest, input.now, input.timeZone);
  const named = (stream: SyncStreamData) => (streams.filter((other) => other.accountLabel === stream.accountLabel).length > 1 ? `${stream.accountLabel} の「${stream.stream}」` : stream.accountLabel);
  switch (railTrouble({ AIが使えない: false, つなぎ直しが要る: reconnect !== undefined, 大量に消えた: removal !== undefined, 取り込めない: failing !== undefined, 止まっている: stuck !== undefined })) {
    case "つなぎ直しが要る":
      return { state: "problem", text: `${reconnect!.accountLabel} を取り込めていません（${reconnect!.accountProblem}）` };
    case "一度に大量に消えた":
      return { state: "problem", text: `${removal!.accountLabel} で一度に大量に消えました。確かめてください` };
    case "取り込めない":
      return { state: "problem", text: `${named(failing!)}を取り込めていません（${failing!.lastError}）` };
    case "止まっているかもしれない":
      return { state: "problem", text: `取り込みが止まっているかもしれません（${oldestText === "" ? "初めの取り込み" : oldestText} から進んでいない）` };
    default: {
      const text = railStatus({ streams: streams.length, waitingFirst, oldest: oldestText, routingPending: 0 });
      return input.routingPending > 0 ? { state: "ok", text, sub: `振り分け待ち ${input.routingPending} 件` } : { state: "ok", text };
    }
  }
};
