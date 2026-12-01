import { Box, Button, Mark, SourceMarks } from "../parts.js";
import { AppFrame, ScreenHead, type SyncView } from "./AppFrame.js";
import "./sync-status.css";
import { RoutingTrend } from "./RoutingTrend.js";

/**
 * 取り込みの様子（specs/sync.spec.ts）。取り込みはアカウント×種類ごとに 1 つで、Source ごとに決まった間隔（GitHub は 1 分、Slack は 3 分 など）で裏で動き続ける。
 * 決めたい問い: 失敗していないときも「ちゃんと進んでいる」と分かるには、どこに何を出せばよいか。
 * レールの下端に、つないでいるすべての取り込みが済んでいる時刻と振り分け待ちの数を出し、押すとこの画面に移る（設定はすでに項目が多いので足さない）。
 * この画面は、終わった取り込みと、これからの予定を 1 本の時間の軸に並べる。上ほど新しい（予定 → 今 → 終わったもの）。
 * 予定を種類ごとの表ではなく軸に並べる理由: 「次はいつ、どれが動くか」と「さっき動いたか」を同じ目盛りで比べられるように。
 */
type Tone = "ふつう" | "変化なし" | "遅れ" | "困った";
type Entry = { at: string; source: string; account: string; stream: string; text: string; tone: Tone };
/** 予定のない取り込み（止めている・ユーザーに確かめている）。軸に予定を置けないので、軸の上にまとめて出す */
type Held = { source: string; account: string; stream: string; kind: "止めている" | "確かめてほしい"; text: string };

export type SyncCase = "ふだん" | "止まっているかもしれない" | "1 つだけ遅れている" | "初めの取り込み" | "振り分けが溜まっている" | "取り込めていない" | "つなぎ直しが要る" | "一度に大量に消えた" | "アカウントがない";

const e = (at: string, who: "gh" | "slack" | "gmail" | "gh2", stream: string, text: string, tone: Tone = "ふつう"): Entry => {
  const account = { gh: ["github", "会社の GitHub"], slack: ["slack", "会社の Slack"], gmail: ["gmail", "私用の Gmail"], gh2: ["github", "私用の GitHub"] }[who];
  return { at, source: account[0]!, account: account[1]!, stream, text, tone };
};
const NOTHING = "変化なし";

const UPCOMING: Entry[] = [
  e("9:05", "slack", "To-do・Saved", "取りに行く（3 分おき）"),
  e("9:05", "slack", "メンション・DM・返信", "取りに行く（3 分おき）"),
  e("9:05", "slack", "canvas", "取りに行く（3 分おき）"),
  e("9:04", "gmail", "受信トレイ", "取りに行く（2 分おき）"),
  e("9:03", "gh", "通知", "取りに行く（1 分おき）"),
];
// GitHub は 1 分・Gmail は 2 分・Slack は 3 分おき
const PAST: Entry[] = [
  e("9:02", "gh", "通知", "取り込めた・2 件変わった"),
  e("9:02", "slack", "To-do・Saved", "取り込めた・1 件増えた"),
  e("9:02", "slack", "メンション・DM・返信", "取り込めた・3 件増えた"),
  e("9:02", "slack", "canvas", NOTHING, "変化なし"),
  e("9:02", "gmail", "受信トレイ", NOTHING, "変化なし"),
  e("9:01", "gh", "通知", NOTHING, "変化なし"),
  e("9:00", "gh", "通知", NOTHING, "変化なし"),
  e("9:00", "gmail", "受信トレイ", NOTHING, "変化なし"),
  e("8:59", "gh", "通知", NOTHING, "変化なし"),
  e("8:59", "slack", "To-do・Saved", NOTHING, "変化なし"),
  e("8:59", "slack", "メンション・DM・返信", NOTHING, "変化なし"),
  e("8:59", "slack", "canvas", NOTHING, "変化なし"),
  e("8:58", "gh", "通知", "取り込めた・1 件増えた"),
  e("8:58", "gmail", "受信トレイ", NOTHING, "変化なし"),
  e("8:57", "gh", "通知", NOTHING, "変化なし"),
  e("8:56", "gh", "通知", NOTHING, "変化なし"),
  e("8:56", "slack", "To-do・Saved", NOTHING, "変化なし"),
  e("8:56", "slack", "メンション・DM・返信", "取り込めた・1 件消えた"),
  e("8:56", "slack", "canvas", NOTHING, "変化なし"),
  e("8:56", "gmail", "受信トレイ", NOTHING, "変化なし"),
];

const replace = (list: Entry[], match: (x: Entry) => boolean, next: Partial<Entry>) => list.map((x) => (match(x) ? { ...x, ...next } : x));
const isCanvas = (x: Entry) => x.stream === "canvas";
const isSlack = (x: Entry) => x.source === "slack";

type Case = { upcoming: Entry[]; now: Entry[]; past: Entry[]; held: Held[]; routing: number; rail: SyncView; oldest: string; nowAt?: string; stalled?: string };
const NOW = "9:02";
const CASES: Record<SyncCase, Case> = {
  ふだん: { upcoming: UPCOMING, now: [], past: PAST, held: [], routing: 0, rail: { state: "ok", text: "9:02 に取り込みました" }, oldest: "9:02" },
  "1 つだけ遅れている": {
    upcoming: [e("9:06", "slack", "canvas", "やり直す（3 回目。失敗が続いたので間をあけている）", "遅れ"), ...UPCOMING.filter((x) => !isCanvas(x))],
    now: [],
    past: replace(PAST, isCanvas, { text: "取り込めなかった（ネットワーク）", tone: "遅れ" }),
    held: [],
    routing: 0,
    rail: { state: "ok", text: "8:56 に取り込みました" },
    oldest: "8:56",
  },
  初めの取り込み: {
    upcoming: UPCOMING,
    now: [e(NOW, "gh2", "通知", "初めの取り込みをしている（開いているものだけ）…")],
    past: PAST,
    held: [],
    routing: 0,
    rail: { state: "ok", text: "初めの取り込みをしています" },
    oldest: "まだ",
  },
  振り分けが溜まっている: { upcoming: UPCOMING, now: [], past: PAST, held: [], routing: 3120, rail: { state: "ok", text: "9:02 に取り込みました", sub: "振り分け待ち 3,120 件" }, oldest: "9:02" },
  取り込めていない: {
    upcoming: [e("9:10", "slack", "canvas", "やり直す（4 回目。失敗が続いたので間をあけている）", "困った"), ...UPCOMING.filter((x) => !isCanvas(x))],
    now: [],
    past: replace(PAST, isCanvas, { text: "取り込めなかった（ネットワーク）", tone: "困った" }),
    held: [],
    routing: 0,
    rail: { state: "problem", text: "会社の Slack の「canvas」を取り込めていません（ネットワーク）" },
    oldest: "8:40",
  },
  つなぎ直しが要る: {
    upcoming: UPCOMING.filter((x) => !isSlack(x)),
    now: [],
    past: replace(
      PAST.filter((x) => !(isSlack(x) && x.at === "9:02")),
      (x) => isSlack(x) && x.stream === "To-do・Saved" && x.at === "8:59",
      { text: "トークンが通らなかった。止めた", tone: "困った" },
    ).filter((x) => !(isSlack(x) && x.at === "8:59" && x.stream !== "To-do・Saved")),
    held: [{ source: "slack", account: "会社の Slack", stream: "3 種類とも", kind: "止めている", text: "セッションが切れたので止めています（8:59 から）。つなぎ直すと続きから取り込みます" }],
    routing: 0,
    rail: { state: "problem", text: "会社の Slack を取り込めていません（セッションが切れた）" },
    oldest: "8:56",
  },
  一度に大量に消えた: {
    upcoming: UPCOMING.filter((x) => x.source !== "github"),
    now: [],
    past: replace(PAST, (x) => x.source === "github" && x.at === "9:02", { text: "一度に 182 件消えた。確かめるまで反映していない", tone: "困った" }),
    held: [{ source: "github", account: "会社の GitHub", stream: "通知", kind: "確かめてほしい", text: "一度に 182 件の事実が見えなくなりました。権限や範囲が変わって、消えたように見えているだけかもしれません" }],
    routing: 0,
    rail: { state: "problem", text: "会社の GitHub で一度に大量に消えました。確かめてください" },
    oldest: "9:01",
  },
  止まっているかもしれない: {
    upcoming: UPCOMING.map((x) => ({ ...x, text: `予定を ${x.at === "9:03" ? 17 : x.at === "9:04" ? 16 : 15} 分過ぎても始まっていない`, tone: "困った" as const })),
    now: [],
    past: PAST,
    held: [],
    routing: 0,
    rail: { state: "problem", text: "取り込みが止まっているかもしれません（9:02 から進んでいない）" },
    oldest: "9:02",
    nowAt: "9:20",
    stalled: "9:03 に取りに行くはずだった会社の GitHub から、17 分たっても取り込みが始まっていません。取りに行ったまま返ってこないか、取り込みを回す仕組みが止まっています",
  },
  アカウントがない: { upcoming: [], now: [], past: [], held: [], routing: 0, rail: { state: "ok", text: "アカウントをつなぐと取り込みを始めます" }, oldest: "まだ" },
};

/** 同じ時刻の行は時刻を 1 回だけ書く（同じ分に動いたものが並ぶと、時刻の列が読みにくくなるため） */
function Timeline({ entries, kind }: { entries: Entry[]; kind: "予定" | "今" | "済" }) {
  return (
    <ol className={`wf-timeline wf-timeline--${kind === "予定" ? "plan" : kind === "今" ? "now" : "done"}`}>
      {entries.map((entry, index) => (
        <li key={`${entry.at}-${entry.account}-${entry.stream}`} className={`wf-timeline-row wf-timeline-row--${entry.tone === "変化なし" ? "quiet" : entry.tone === "困った" ? "trouble" : entry.tone === "遅れ" ? "late" : "plain"}`}>
          <span className="wf-timeline-time">{index > 0 && entries[index - 1]?.at === entry.at ? "" : entry.at}</span>
          <span className="wf-timeline-dot" aria-hidden="true" />
          <span className="wf-timeline-what">
            <SourceMarks sources={[entry.source]} />
            {entry.account}
            <span className="wf-sub">・{entry.stream}</span>
          </span>
          <span className="wf-timeline-text">{entry.tone === "困った" ? `⚠ ${entry.text}` : entry.text}</span>
        </li>
      ))}
    </ol>
  );
}

type Slot = { kind: "変化あり"; at: string; changed: Entry[]; quiet: Entry[] } | { kind: "変化なし"; from: string; to: string; quiet: Entry[] };

/**
 * 終わった取り込みを、変化がなかった回をまとめた並びにする。
 * 同じ時刻に変化があった回があれば、変化なしの回はその時刻の 1 行に寄せる。変化なししかない時刻が続いたら、1 行にまとめる。
 * 隠さずにまとめる理由: 変化がなくても取りに行けていることは、進んでいる証拠として見たいため
 */
function slotsOf(past: Entry[]): Slot[] {
  const times = [...new Set(past.map((x) => x.at))];
  const slots: Slot[] = [];
  for (const at of times) {
    const here = past.filter((x) => x.at === at);
    const changed = here.filter((x) => x.tone !== "変化なし");
    const quiet = here.filter((x) => x.tone === "変化なし");
    const last = slots.at(-1);
    if (changed.length > 0) slots.push({ kind: "変化あり", at, changed, quiet });
    else if (last?.kind === "変化なし") slots[slots.length - 1] = { ...last, from: at, quiet: [...last.quiet, ...quiet] };
    else slots.push({ kind: "変化なし", from: at, to: at, quiet });
  }
  return slots;
}

/** 変化なしの回を、どの取り込みが何回かだけの 1 行にする（Source の印と回数） */
function QuietRow({ time, quiet }: { time: string; quiet: Entry[] }) {
  const counts = new Map<string, { source: string; label: string; n: number }>();
  for (const x of quiet) {
    const key = `${x.account}・${x.stream}`;
    counts.set(key, { source: x.source, label: key, n: (counts.get(key)?.n ?? 0) + 1 });
  }
  return (
    <li className="wf-timeline-row wf-timeline-row--quiet">
      <span className="wf-timeline-time">{time}</span>
      <span className="wf-timeline-dot" aria-hidden="true" />
      <span className="wf-timeline-quiet">
        変化なし {quiet.length} 回
        {[...counts.values()].map((c) => (
          <span key={c.label} className="wf-timeline-quiet-item" title={c.label}>
            <SourceMarks sources={[c.source]} />
            {c.label.replace(/^(会社|私用)の /, "")}
            {c.n > 1 && ` ×${c.n}`}
          </span>
        ))}
      </span>
    </li>
  );
}

function PastTimeline({ past }: { past: Entry[] }) {
  return (
    <ol className="wf-timeline wf-timeline--done">
      {slotsOf(past).map((slot) =>
        slot.kind === "変化なし" ? (
          <QuietRow key={slot.to} time={slot.from === slot.to ? slot.to : `${slot.from}〜${slot.to}`} quiet={slot.quiet} />
        ) : (
          <SlotRows key={slot.at} slot={slot} />
        ),
      )}
    </ol>
  );
}

function SlotRows({ slot }: { slot: Extract<Slot, { kind: "変化あり" }> }) {
  return (
    <>
      {slot.changed.map((entry, index) => (
        <li key={`${entry.account}-${entry.stream}`} className={`wf-timeline-row wf-timeline-row--${entry.tone === "困った" ? "trouble" : entry.tone === "遅れ" ? "late" : "plain"}`}>
          <span className="wf-timeline-time">{index === 0 ? slot.at : ""}</span>
          <span className="wf-timeline-dot" aria-hidden="true" />
          <span className="wf-timeline-what">
            <SourceMarks sources={[entry.source]} />
            {entry.account}
            <span className="wf-sub">・{entry.stream}</span>
          </span>
          <span className="wf-timeline-text">{entry.tone === "困った" ? `⚠ ${entry.text}` : entry.text}</span>
        </li>
      ))}
      {slot.quiet.length > 0 && <QuietRow time="" quiet={slot.quiet} />}
    </>
  );
}

const INTERVALS = [
  { source: "github", name: "GitHub", minutes: 1 },
  { source: "slack", name: "Slack", minutes: 3 },
  { source: "gmail", name: "Gmail", minutes: 2 },
];

export function SyncScreen({ syncCase = "ふだん" }: { syncCase?: SyncCase }) {
  const { upcoming, now, past, held, routing, rail, oldest, nowAt = NOW, stalled } = CASES[syncCase];
  const failing = syncCase === "取り込めていない" || stalled !== undefined;
  if (upcoming.length === 0 && past.length === 0)
    return (
      <AppFrame current="取り込みの様子" sync={rail}>
        <ScreenHead title="取り込みの様子" />
        <Box kind="quiet">
          <span className="wf-task-top">
            <strong>まだアカウントをつないでいません</strong>
            <Mark n={1} />
          </span>
          <p className="wf-task-reason">アカウントをつなぐと、決まった間隔で取りに行き、届いたものを AI が Task に振り分けます</p>
          <span className="wf-button-row">
            <Button tone="primary">設定でアカウントを足す</Button>
          </span>
        </Box>
      </AppFrame>
    );
  return (
    <AppFrame current="取り込みの様子" sync={rail}>
      <ScreenHead
        title="取り込みの様子"
        subtitle="つないでいるアカウントから、Source ごとの間隔で取りに行っています"
        actions={
          <>
            <Button tone={failing ? "primary" : "default"}>今すぐ取り込む</Button>
            <Mark n={6} />
          </>
        }
      />
      <dl className="wf-sync-summary">
        <div>
          <dt>
            すべて取り込めた時刻 <Mark n={1} />
          </dt>
          <dd>{oldest}</dd>
        </div>
        <div>
          <dt>
            振り分け待ち <Mark n={2} />
          </dt>
          <dd>{routing.toLocaleString()} 件</dd>
        </div>
        {routing > 0 && (
          <div className="wf-sync-trend">
            <RoutingTrend marks={false} />
            <Mark n={9} />
          </div>
        )}
      </dl>
      {held.map((item) => (
        <Box key={item.account} kind="error" className="wf-sync-held">
          <span className="wf-task-top">
            <SourceMarks sources={[item.source]} />
            <strong>
              {item.account}・{item.stream}: {item.kind}
            </strong>
            <Mark n={5} />
          </span>
          <p className="wf-task-reason">{item.text}。予定がないので、下の時間の軸には並びません</p>
          <span className="wf-button-row">
            {item.kind === "止めている" ? (
              <Button tone="primary">設定でつなぎ直す</Button>
            ) : (
              <>
                <Button tone="primary">消えたことにする</Button>
                <Button>反映しない</Button>
              </>
            )}
          </span>
        </Box>
      ))}
      {stalled && (
        <Box kind="error" className="wf-sync-held">
          <span className="wf-task-top">
            <strong>⚠ 取り込みが止まっているかもしれません</strong>
            <Mark n={8} />
          </span>
          <p className="wf-task-reason">{stalled}。「今すぐ取り込む」で動き出さなければ、アプリを開き直してください</p>
        </Box>
      )}
      <section className="wf-section" aria-labelledby="wf-sync-timeline">
        <span className="wf-task-top">
          <h2 id="wf-sync-timeline" className="wf-section-title">
            時系列
          </h2>
          <span className="wf-sync-intervals">
            <span className="wf-sub">取りに行く間隔</span>
            {INTERVALS.map((interval) => (
              <label key={interval.source} className="wf-sync-interval">
                <SourceMarks sources={[interval.source]} />
                <span className="wf-placeholder-field">
                  <span>{interval.minutes} 分</span>
                  <span aria-hidden="true">▾</span>
                </span>
              </label>
            ))}
            <Mark n={7} />
          </span>
        </span>
        <p className="wf-timeline-label">
          これからの予定 <Mark n={3} />
        </p>
        <Timeline entries={upcoming} kind="予定" />
        <p className="wf-timeline-now">
          <span>今 {nowAt}</span>
          {now.length === 0 && <span className="wf-sub">取り込んでいるものはありません</span>}
        </p>
        {now.length > 0 && <Timeline entries={now} kind="今" />}
        <p className="wf-timeline-label">
          終わった取り込み <Mark n={4} />
        </p>
        <PastTimeline past={past} />
        <p className="wf-sub">これより前の取り込みは、新しいものから 500 件まで残しています</p>
      </section>
    </AppFrame>
  );
}

/** レールに出す文の出し分け（判断表「レールに出す取り込みの様子」と、その手前の困りごと・AI の停止） */
const RAIL_STATES: Array<{ when: string; view: SyncView | "locked" }> = [
  { when: "アカウントがない", view: { state: "ok", text: "アカウントをつなぐと取り込みを始めます" } },
  { when: "まだ一度も取り込めていない種類がある", view: { state: "ok", text: "初めの取り込みをしています" } },
  { when: "ふだん（いちばん古い時刻を出す）", view: { state: "ok", text: "9:01 に取り込みました" } },
  { when: "今日ではない", view: { state: "ok", text: "11/30 18:40 に取り込みました" } },
  { when: "振り分けが溜まっている", view: { state: "ok", text: "9:01 に取り込みました", sub: "振り分け待ち 37 件" } },
  { when: "一度に大量に消えた", view: { state: "problem", text: "会社の GitHub で一度に大量に消えました。確かめてください" } },
  { when: "3 回続けて取り込めない（今のまま）", view: { state: "problem", text: "会社の Slack の「canvas」を取り込めていません（ネットワーク）" } },
  { when: "止まっているかもしれない（予定を 10 分過ぎた）", view: { state: "problem", text: "取り込みが止まっているかもしれません（9:02 から進んでいない）" } },
  { when: "つなぎ直しが要る（今のまま）", view: { state: "problem", text: "会社の Slack を取り込めていません（セッションが切れた）" } },
  { when: "AI を設定するまで止めている（今のまま）", view: "locked" },
];

export function RailBoard() {
  return (
    <div className="wf" style={{ padding: 32 }}>
      <h1 className="wf-title">レールに出す取り込みの様子</h1>
      <p className="wf-sub" style={{ marginBlockEnd: 24 }}>
        左のレールの下端だけを切り出したもの。困りごとは強い順に 1 つだけ出す（AI の停止 → つなぎ直し → 大量に消えた → 取り込めない → 止まっているかもしれない）。なければ判断表「レールに出す取り込みの様子」
      </p>
      <div className="wf-sync-board">
        {RAIL_STATES.map(({ when, view }, index) => (
          <div key={when} className="wf-sync-board-cell">
            <span className="wf-task-top">
              <strong>{when}</strong>
              {index === 2 && <Mark n={1} />}
              {index === 4 && <Mark n={2} />}
              {index === 0 && <Mark n={3} />}
            </span>
            <div className="wf-sync-mini-rail">
              {view === "locked" ? (
                <p className="wf-pill wf-pill--mine">AI を設定するまで止めています</p>
              ) : (
                <button type="button" className={`wf-rail-sync${view.state === "problem" ? " wf-rail-sync--problem" : ""}`}>
                  {view.state === "problem" ? `⚠ ${view.text}` : view.text}
                  {view.sub && <span className="wf-rail-sync-sub">{view.sub}</span>}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export const SYNC_SCREEN_NOTES = [
  { n: 1, text: "レールに出している時刻と同じもの（つないでいるすべての取り込みのうち、いちばん古い「最後に取り込めた時刻」）" },
  { n: 2, text: "振り分け待ちの数。取り込めているのに Task が増えないとき、詰まっているのが取り込みではなく振り分け（AI）だと分かるようにする。説明の文は出さない（進んでいるか・止まっているかは、右の推移の線で読む）" },
  { n: 3, text: "種類ごとに、次の 1 回だけを予定として置く（2 回目以降まで並べると、1 分おきの GitHub で予定が埋まるため）。間隔は Source ごとに違い、失敗が続いて間をあけているときはそう書く" },
  { n: 4, text: "終わった取り込みは、変化があった回だけ 1 行ずつ出す。変化なしの回は消さずに薄い 1 行にまとめ（同じ時刻に変化があればその下に、変化なしの時刻が続けば「8:59〜9:01 変化なし 7 回」）、取りに行けていることは見えるままにする" },
  { n: 5, text: "止めている・確かめてほしい取り込みには次の予定がないので、軸の上にまとめて出し、その場で片付けられるようにする（つなぎ直しは設定のダイアログへ送る）" },
  { n: 6, text: "予定を待たずに、すべての取り込みを今取りに行く。3 回続けて取り込めていないときだけ主要操作にする" },
  { n: 7, text: "取りに行く間隔は Source ごとに選ぶ（1・2・3・5・10・15 分。既定はどれも 1 分）。変えたら、待っている取り込みの次の予定をすぐ置き直す。設定の画面には置かない（取り込みの様子を見ながら決めるものなので）" },
  { n: 8, text: "予定を 10 分過ぎても取り込みが始まらないときに出す（失敗として数えられない止まり方。判断表「止まっていないか」）。止まっている予定の行もエラー色にする" },
  { n: 9, text: "振り分け待ちがあるときは、振り分け待ちの数のすぐ右に小さな推移の線を出す（数を読んだ目のまま、隣で増減を確かめられるように。画面の右端まで離さない）（窓は 6 時間・1 時間・15 分・5 分。詳しくは「振り分け待ちの推移」の wireframe）。0 件になっても、その窓の中で振り分け待ちがあったなら線を出したままにする" },
];

export const SYNC_EMPTY_NOTES = [{ n: 1, text: "アカウントがないときは時間の軸を出さず、何をすれば取り込みが始まるかだけを出す" }];

export const RAIL_BOARD_NOTES = [
  { n: 1, text: "つないでいるすべての取り込みのうち、いちばん古い「最後に取り込めた時刻」を出す。いちばん新しい時刻にすると、1 種類だけ止まっていても進んでいるように見えるため。今日でなければ日付を付ける" },
  { n: 2, text: "振り分け待ちは 2 行目に太字で出す。0 件なら出さない" },
  { n: 3, text: "どれも押すと取り込みの様子の画面へ移る。開いているあいだは、選んでいる画面と同じ枠にする" },
];

export const SYNC_QUESTIONS = [
  "止まっているかもしれないとき、アプリの中から取り込みの仕組みを起こし直す操作（「今すぐ取り込む」とは別）が要るか？",
];
