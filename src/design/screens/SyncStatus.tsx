import { useId } from "react";
import { STALL_MINUTES } from "../../domain/sync/sync.js";
import { AppShell, ScreenHead, type View } from "../AppShell.js";
import { Button, Problem, SourceMarks } from "../components.js";
import {
  clockOf,
  heldOf,
  minutesLate,
  oldestSucceeded,
  pastSlots,
  railViewOf,
  runningOf,
  upcomingOf,
  type PastSlot,
  type SyncRunData,
  type SyncStreamData,
  type TimelineEntry,
} from "../sync-timeline.js";

export type SyncIntervalData = { source: string; label: string; minutes: number };
export type SyncStatusData = { now: string; routingPending: number; intervals: ReadonlyArray<SyncIntervalData>; streams: ReadonlyArray<SyncStreamData>; runs: ReadonlyArray<SyncRunData> };

export const INTERVAL_CHOICES = [1, 2, 3, 5, 10, 15] as const;

export type SyncStatusHandlers = {
  onSyncNow?: () => void;
  onSetInterval?: (source: string, minutes: number) => void;
  onConfirmRemoval?: (id: string) => void;
  onRejectRemoval?: (id: string) => void;
  /** つなぎ直しは設定のアカウントのダイアログでする（同じダイアログを 2 か所に置かないため） */
  onOpenAccounts?: () => void;
};

/**
 * 取り込みの様子（specs/sync.spec.ts）。終わった取り込みと次の予定を 1 本の時間の軸に、上ほど新しく並べる。
 * awakeSince: スリープから戻った時刻（スリープの間は予定からの遅れに数えない）。timeZone はテストで固定するときだけ渡す
 */
export function SyncStatusBody(props: { data: SyncStatusData; awakeSince?: string; timeZone?: string; busy?: boolean } & SyncStatusHandlers) {
  const { data } = props;
  const now = data.now;
  const clock = (iso: string) => clockOf(iso, now, props.timeZone);
  const upcoming = upcomingOf(data.streams, now, props.awakeSince);
  const running = runningOf(data.streams, now);
  const held = heldOf(data.streams);
  const past = pastSlots(data.runs, data.streams, now, props.timeZone);
  const { waitingFirst, oldest } = oldestSucceeded(data.streams);
  const stuck = upcoming.filter((entry) => minutesLate(entry.at, now, props.awakeSince) >= STALL_MINUTES).at(-1);
  const failing = data.streams.some((stream) => stream.failures >= 3) || stuck !== undefined;

  if (data.streams.length === 0)
    return (
      <>
        <ScreenHead title="取り込みの様子" />
        <div className="ui-empty-panel">
          <p className="ui-empty-title">まだアカウントをつないでいません</p>
          <p className="ui-sub">アカウントをつなぐと、決まった間隔で取りに行き、届いたものを AI が Task に振り分けます</p>
          <Button tone="primary" onClick={props.onOpenAccounts}>
            設定でアカウントを足す
          </Button>
        </div>
      </>
    );

  return (
    <>
      <ScreenHead
        title="取り込みの様子"
        subtitle="つないでいるアカウントから、Source ごとの間隔で取りに行っています"
        actions={
          <Button tone={failing ? "primary" : "secondary"} disabled={props.busy} onClick={props.onSyncNow}>
            {props.busy ? "取りに行っています…" : "今すぐ取り込む"}
          </Button>
        }
      />
      <dl className="ui-sync-summary">
        <div>
          <dt>すべて取り込めた時刻</dt>
          <dd className="ui-num">{waitingFirst ? "初めの取り込み中" : oldest === null ? "まだ" : clock(oldest)}</dd>
        </div>
        <div>
          <dt>振り分け待ち</dt>
          <dd className="ui-num">{data.routingPending} 件</dd>
          {data.routingPending > 0 && <p className="ui-sub">取り込んだ事実を、1 件ずつ AI がどの Task のものか決めています。AI に届かないあいだは進みません</p>}
        </div>
      </dl>
      {stuck && (
        <Problem title="取り込みが止まっているかもしれません">
          <p>
            {clock(stuck.at)} に取りに行くはずだった{stuck.accountLabel} の「{stuck.stream}」から、{minutesLate(stuck.at, now, props.awakeSince)}{" "}
            分たっても取り込みが始まっていません。取りに行ったまま返ってこないか、取り込みを回す仕組みが止まっています
          </p>
          <p className="ui-sub">「今すぐ取り込む」で動き出さなければ、アプリを開き直してください</p>
        </Problem>
      )}
      {held.map((stream) => (
        <HeldProblem key={stream.id} stream={stream} {...props} />
      ))}
      <section className="ui-section" aria-labelledby="ui-sync-timeline">
        <div className="ui-sync-timeline-head">
          <h2 id="ui-sync-timeline" className="ui-section-title">
            時系列
          </h2>
          <Intervals intervals={data.intervals} {...(props.onSetInterval ? { onSetInterval: props.onSetInterval } : {})} />
        </div>
        <p className="ui-timeline-label">これからの予定</p>
        {upcoming.length === 0 ? <p className="ui-sub ui-timeline-none">予定はありません</p> : <Timeline kind="plan" entries={upcoming} clock={clock} />}
        <p className="ui-timeline-now ui-num">
          <span>今 {clock(now)}</span>
          {running.length === 0 && <span className="ui-timeline-now-sub">取り込んでいるものはありません</span>}
        </p>
        {running.length > 0 && <Timeline kind="now" entries={running} clock={() => ""} />}
        <p className="ui-timeline-label">終わった取り込み</p>
        {past.length === 0 ? <p className="ui-sub ui-timeline-none">まだ取りに行っていません</p> : <PastTimeline slots={past} />}
        <p className="ui-sub">これより前の取り込みは、新しいものから 500 件まで残しています</p>
      </section>
    </>
  );
}

function HeldProblem(props: { stream: SyncStreamData } & SyncStatusHandlers) {
  const { stream } = props;
  const where = `${stream.accountLabel} の「${stream.stream}」`;
  if (stream.status === "ユーザー待ち")
    return (
      <Problem
        title={`${where}で一度に ${stream.pendingRemoved ?? "たくさんの"} 件消えました`}
        actions={
          <>
            <Button tone="primary" size="sm" onClick={() => props.onConfirmRemoval?.(stream.id)}>
              消えたことにする
            </Button>
            <Button size="sm" onClick={() => props.onRejectRemoval?.(stream.id)}>
              反映しない
            </Button>
          </>
        }
      >
        <p>権限や範囲が変わって、消えたように見えているだけかもしれません。確かめるまで反映せず、この取り込みは進みません</p>
      </Problem>
    );
  return (
    <Problem
      title={`${where}を止めています`}
      actions={
        <Button tone="primary" size="sm" onClick={props.onOpenAccounts}>
          設定でつなぎ直す
        </Button>
      }
    >
      <p>{stream.accountProblem !== null ? `${stream.accountProblem}ので止めています。` : "範囲や権限を直してから、"}つなぎ直すと続きから取り込みます</p>
    </Problem>
  );
}

function Intervals(props: { intervals: ReadonlyArray<SyncIntervalData>; onSetInterval?: (source: string, minutes: number) => void }) {
  const id = useId();
  if (props.intervals.length === 0) return null;
  return (
    <div className="ui-sync-intervals" role="group" aria-label="取りに行く間隔">
      <span className="ui-sub">取りに行く間隔</span>
      {props.intervals.map((interval) => (
        <label key={interval.source} className="ui-select ui-sync-interval" htmlFor={`${id}-${interval.source}`}>
          <SourceMarks sources={[interval.source]} />
          <span className="ui-visually-hidden">{interval.label} を取りに行く間隔</span>
          <select id={`${id}-${interval.source}`} value={interval.minutes} onChange={(event) => props.onSetInterval?.(interval.source, Number(event.target.value))}>
            {INTERVAL_CHOICES.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes} 分
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}

function What({ entry }: { entry: TimelineEntry }) {
  return (
    <span className="ui-timeline-what">
      <SourceMarks sources={[entry.source]} />
      <span>{entry.accountLabel}</span>
      <span className="ui-sub">{entry.stream}</span>
    </span>
  );
}

const toneClass = (entry: TimelineEntry) => (entry.tone === "困った" ? " ui-timeline-row--trouble" : entry.tone === "遅れ" ? " ui-timeline-row--late" : "");

function Timeline(props: { kind: "plan" | "now"; entries: TimelineEntry[]; clock: (iso: string) => string }) {
  return (
    <ol className={`ui-timeline ui-timeline--${props.kind}`}>
      {props.entries.map((entry, index) => {
        const label = props.clock(entry.at);
        return (
          <li key={entry.key} className={`ui-timeline-row${toneClass(entry)}`}>
            <span className="ui-timeline-time ui-num">{index > 0 && props.clock(props.entries[index - 1]!.at) === label ? "" : label}</span>
            <span className="ui-timeline-dot" aria-hidden="true" />
            <What entry={entry} />
            <span className="ui-timeline-text">{entry.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

function QuietRow({ label, quiet }: { label: string; quiet: TimelineEntry[] }) {
  const counts = new Map<string, { entry: TimelineEntry; n: number }>();
  for (const entry of quiet) {
    const key = `${entry.accountLabel}・${entry.stream}`;
    counts.set(key, { entry, n: (counts.get(key)?.n ?? 0) + 1 });
  }
  return (
    <li className="ui-timeline-row ui-timeline-row--quiet">
      <span className="ui-timeline-time ui-num">{label}</span>
      <span className="ui-timeline-dot" aria-hidden="true" />
      <span className="ui-timeline-quiet">
        <span className="ui-num">変化なし {quiet.length} 回</span>
        {[...counts.entries()].map(([key, { entry, n }]) => (
          <span key={key} className="ui-timeline-quiet-item" title={key}>
            <SourceMarks sources={[entry.source]} size={12} />
            {entry.stream}
            {n > 1 && <span className="ui-num"> ×{n}</span>}
          </span>
        ))}
      </span>
    </li>
  );
}

function PastTimeline({ slots }: { slots: PastSlot[] }) {
  return (
    <ol className="ui-timeline ui-timeline--done">
      {slots.map((slot) =>
        slot.kind === "変化なし" ? (
          <QuietRow key={slot.label} label={slot.label} quiet={slot.quiet} />
        ) : (
          [
            ...slot.changed.map((entry, index) => (
              <li key={entry.key} className={`ui-timeline-row${toneClass(entry)}`}>
                <span className="ui-timeline-time ui-num">{index === 0 ? slot.label : ""}</span>
                <span className="ui-timeline-dot" aria-hidden="true" />
                <What entry={entry} />
                <span className="ui-timeline-text">{entry.text}</span>
              </li>
            )),
            ...(slot.quiet.length > 0 ? [<QuietRow key={`${slot.label}-quiet`} label="" quiet={slot.quiet} />] : []),
          ]
        ),
      )}
    </ol>
  );
}


export type SyncCase = "ふだん" | "1 つだけ遅れている" | "初めの取り込み" | "振り分けが溜まっている" | "取り込めていない" | "つなぎ直しが要る" | "一度に大量に消えた" | "止まっているかもしれない" | "アカウントがない";

const T = (hhmm: string) => `2026-12-01T${hhmm}:00+09:00`;
const base = (over: Partial<SyncStreamData> & Pick<SyncStreamData, "id" | "accountLabel" | "source" | "stream">): SyncStreamData => ({
  status: "待っている",
  lastSucceededAt: T("09:02"),
  nextRunAt: T("09:03"),
  failures: 0,
  lastError: null,
  intervalMinutes: 1,
  accountProblem: null,
  pendingRemoved: null,
  ...over,
});
const GH = base({ id: "github-work", accountLabel: "会社の GitHub", source: "github", stream: "通知" });
const SL = (stream: string, id: string) => base({ id, accountLabel: "会社の Slack", source: "slack", stream, nextRunAt: T("09:05"), intervalMinutes: 3 });
const GM = base({ id: "gmail-private", accountLabel: "私用の Gmail", source: "gmail", stream: "受信トレイ", nextRunAt: T("09:04"), intervalMinutes: 2 });
const STREAMS: SyncStreamData[] = [GH, SL("To-do・Saved", "slack-acme"), SL("メンション・DM・返信", "slack-acme/inbox"), SL("canvas", "slack-acme/canvas"), GM];

const r = (time: string, syncId: string, over: Partial<SyncRunData> = {}): SyncRunData => ({ at: T(time), syncId, result: "取り込めた", reason: null, added: 0, changed: 0, removed: 0, ...over });
const RUNS: SyncRunData[] = [
  r("09:02", "github-work", { changed: 2 }),
  r("09:02", "slack-acme", { added: 1 }),
  r("09:02", "slack-acme/inbox", { added: 3 }),
  r("09:02", "slack-acme/canvas"),
  r("09:02", "gmail-private"),
  r("09:01", "github-work"),
  r("09:00", "github-work"),
  r("09:00", "gmail-private"),
  r("08:59", "github-work"),
  r("08:59", "slack-acme"),
  r("08:59", "slack-acme/inbox"),
  r("08:59", "slack-acme/canvas"),
  r("08:58", "github-work", { added: 1 }),
  r("08:58", "gmail-private"),
  r("08:57", "github-work"),
  r("08:56", "github-work"),
  r("08:56", "slack-acme"),
  r("08:56", "slack-acme/inbox", { removed: 1 }),
  r("08:56", "slack-acme/canvas"),
  r("08:56", "gmail-private"),
];
const INTERVALS: SyncIntervalData[] = [
  { source: "github", label: "GitHub", minutes: 1 },
  { source: "slack", label: "Slack", minutes: 3 },
  { source: "gmail", label: "Gmail", minutes: 2 },
];

const withStream = (id: string, over: Partial<SyncStreamData>) => STREAMS.map((stream) => (stream.id === id ? { ...stream, ...over } : stream));
const failCanvas = () => RUNS.map((run) => (run.syncId === "slack-acme/canvas" ? { ...run, result: "取り込めなかった" as const, reason: "ネットワーク" } : run));

export const syncCases: Record<SyncCase, SyncStatusData> = {
  ふだん: { now: T("09:02"), routingPending: 0, intervals: INTERVALS, streams: STREAMS, runs: RUNS },
  "1 つだけ遅れている": {
    now: T("09:02"),
    routingPending: 0,
    intervals: INTERVALS,
    streams: withStream("slack-acme/canvas", { failures: 2, lastError: "ネットワーク", lastSucceededAt: T("08:53"), nextRunAt: T("09:06") }),
    runs: failCanvas(),
  },
  初めの取り込み: {
    now: T("09:02"),
    routingPending: 0,
    intervals: INTERVALS,
    streams: [...STREAMS, base({ id: "github-private", accountLabel: "私用の GitHub", source: "github", stream: "通知", status: "取り込んでいる", lastSucceededAt: null })],
    runs: RUNS,
  },
  振り分けが溜まっている: { now: T("09:02"), routingPending: 37, intervals: INTERVALS, streams: STREAMS, runs: RUNS },
  取り込めていない: {
    now: T("09:02"),
    routingPending: 0,
    intervals: INTERVALS,
    streams: withStream("slack-acme/canvas", { failures: 3, lastError: "ネットワーク", lastSucceededAt: T("08:40"), nextRunAt: T("09:10") }),
    runs: failCanvas(),
  },
  つなぎ直しが要る: {
    now: T("09:02"),
    routingPending: 0,
    intervals: INTERVALS,
    streams: STREAMS.map((stream) => (stream.source === "slack" ? { ...stream, status: "止めている" as const, accountProblem: "セッションが切れた", lastError: "トークンが通らない", lastSucceededAt: T("08:56") } : stream)),
    runs: [
      ...RUNS.filter((run) => !(run.syncId.startsWith("slack-acme") && run.at >= T("08:59"))),
      r("08:59", "slack-acme", { result: "取り込めなかった", reason: "トークンが通らない" }),
    ],
  },
  一度に大量に消えた: {
    now: T("09:02"),
    routingPending: 0,
    intervals: INTERVALS,
    streams: withStream("github-work", { status: "ユーザー待ち", pendingRemoved: 182, lastSucceededAt: T("09:01") }),
    runs: RUNS.map((run) => (run.syncId === "github-work" && run.at === T("09:02") ? { ...run, result: "一度に大量に消えた" as const, changed: 0, removed: 182 } : run)),
  },
  止まっているかもしれない: { now: T("09:20"), routingPending: 0, intervals: INTERVALS, streams: STREAMS, runs: RUNS },
  アカウントがない: { now: T("09:02"), routingPending: 0, intervals: INTERVALS, streams: [], runs: [] },
};

/** デザインの確認用の画面（サンプルデータ）。レールの様子も同じデータから作る */
export function SyncStatus(props: { syncCase?: SyncCase; onNavigate?: (view: View) => void }) {
  const data = syncCases[props.syncCase ?? "ふだん"];
  return (
    <AppShell current="取り込みの様子" sync={railViewOf({ streams: data.streams, routingPending: data.routingPending, now: data.now })} {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}>
      <SyncStatusBody data={data} />
    </AppShell>
  );
}
