import { assert, describe, it } from "@effect/vitest";
import { clockOf, oldestSucceeded, pastSlots, railViewOf, upcomingOf, type SyncRunData, type SyncStreamData } from "./sync-timeline.js";

const TZ = "Asia/Tokyo";
const at = (hhmm: string, day = "12-01") => `2026-${day}T${hhmm}:00+09:00`;
const stream = (over: Partial<SyncStreamData> = {}): SyncStreamData => ({
  id: "github-work",
  accountLabel: "会社の GitHub",
  source: "github",
  stream: "通知",
  status: "待っている",
  lastSucceededAt: at("09:02"),
  nextRunAt: at("09:03"),
  failures: 0,
  lastError: null,
  intervalMinutes: 1,
  accountProblem: null,
  pendingRemoved: null,
  ...over,
});
const run = (time: string, over: Partial<SyncRunData> = {}): SyncRunData => ({ at: at(time), syncId: "github-work", result: "取り込めた", reason: null, added: 0, changed: 0, removed: 0, ...over });

describe("時刻の書き方", () => {
  it("今日なら時刻だけ、今日でなければ日付も付ける", () => {
    assert.strictEqual(clockOf(at("09:02"), at("09:30"), TZ), "9:02");
    assert.strictEqual(clockOf(at("18:40", "11-30"), at("09:30"), TZ), "11/30 18:40");
  });
});

describe("すべて取り込めた時刻", () => {
  it("止めていない取り込みのうち、いちばん古い最後に取り込めた時刻にする（1 種類だけ遅れていても隠さない）", () => {
    const streams = [stream({ lastSucceededAt: at("09:02") }), stream({ id: "b", lastSucceededAt: at("08:55") })];
    assert.deepStrictEqual(oldestSucceeded(streams), { waitingFirst: false, oldest: at("08:55") });
  });

  it("まだ一度も取り込めていない取り込みがあれば、初めの取り込みを待っているとする", () => {
    assert.deepStrictEqual(oldestSucceeded([stream(), stream({ id: "b", lastSucceededAt: null })]), { waitingFirst: true, oldest: null });
  });
});

describe("これからの予定", () => {
  it("待っている取り込みの次の 1 回だけを、新しい順に並べ、間隔を書く", () => {
    const entries = upcomingOf([stream(), stream({ id: "s", accountLabel: "会社の Slack", source: "slack", stream: "canvas", nextRunAt: at("09:05"), intervalMinutes: 3 })], at("09:02"));
    assert.deepStrictEqual(
      entries.map((entry) => [entry.at, entry.stream, entry.text, entry.tone]),
      [
        [at("09:05"), "canvas", "取りに行く（3 分おき）", "ふつう"],
        [at("09:03"), "通知", "取りに行く（1 分おき）", "ふつう"],
      ],
    );
  });

  it("失敗が続いているなら、何回目のやり直しかを書き、3 回からは困りごとにする", () => {
    const [late] = upcomingOf([stream({ failures: 2 })], at("09:02"));
    const [trouble] = upcomingOf([stream({ failures: 3 })], at("09:02"));
    assert.deepStrictEqual([late?.text, late?.tone], ["やり直す（3 回目。失敗が続いたので間をあけている）", "遅れ"]);
    assert.deepStrictEqual([trouble?.text, trouble?.tone], ["やり直す（4 回目。失敗が続いたので間をあけている）", "困った"]);
  });

  it("予定を 10 分過ぎても始まっていなければ、過ぎた分を書いて困りごとにする", () => {
    const [entry] = upcomingOf([stream({ nextRunAt: at("09:03") })], at("09:20"));
    assert.deepStrictEqual([entry?.text, entry?.tone], ["予定を 17 分過ぎても始まっていない", "困った"]);
  });

  it("止めている・ユーザー待ち・取り込んでいるものは予定に並べない", () => {
    assert.deepStrictEqual(upcomingOf([stream({ status: "止めている" }), stream({ status: "ユーザー待ち" }), stream({ status: "取り込んでいる" })], at("09:02")), []);
  });
});

describe("終わった取り込みのまとめ方", () => {
  it("変化があった回は 1 行ずつ、同じ時刻の変化なしの回はその下の 1 行にまとめる", () => {
    const slots = pastSlots([run("09:02", { changed: 2 }), run("09:02", { syncId: "b" })], [stream(), stream({ id: "b", stream: "受信トレイ" })], at("09:02"), TZ);
    assert.strictEqual(slots.length, 1);
    const slot = slots[0]!;
    assert.strictEqual(slot.kind, "変化あり");
    if (slot.kind !== "変化あり") return;
    assert.deepStrictEqual(slot.changed.map((entry) => entry.text), ["取り込めた・2 件変わった"]);
    assert.deepStrictEqual(slot.quiet.map((entry) => entry.stream), ["受信トレイ"]);
  });

  it("変化なしだけの時刻が続いたら、1 行にまとめて範囲で書く", () => {
    const slots = pastSlots([run("09:01"), run("09:00"), run("08:59"), run("08:58", { added: 1 })], [stream()], at("09:02"), TZ);
    assert.deepStrictEqual(
      slots.map((slot) => (slot.kind === "変化なし" ? [slot.kind, slot.label, slot.quiet.length] : [slot.kind, slot.label, slot.changed.length])),
      [
        ["変化なし", "8:59〜9:01", 3],
        ["変化あり", "8:58", 1],
      ],
    );
  });

  it("取り込めなかった回・大量に消えた回は、変化なしにまとめず結果を書く", () => {
    const slots = pastSlots([run("09:02", { result: "取り込めなかった", reason: "ネットワーク" }), run("09:01", { result: "一度に大量に消えた", removed: 182 })], [stream()], at("09:02"), TZ);
    assert.deepStrictEqual(
      slots.flatMap((slot) => (slot.kind === "変化あり" ? slot.changed.map((entry) => [entry.text, entry.tone]) : [])),
      [
        ["取り込めなかった（ネットワーク）", "遅れ"],
        ["一度に 182 件消えた。確かめるまで反映していない", "困った"],
      ],
    );
  });

  it("件数は増えた・変わった・消えたを並べて書く", () => {
    const slots = pastSlots([run("09:02", { added: 3, changed: 1, removed: 2 })], [stream()], at("09:02"), TZ);
    assert.deepStrictEqual(slots[0]?.kind === "変化あり" ? slots[0].changed[0]?.text : null, "取り込めた・3 件増えた・1 件変わった・2 件消えた");
  });

  it("残している上限の 500 回でも、画面を止めない速さ（1 秒以内）でまとめる", () => {
    // 時刻（分）がすべて違う回にする。時刻ごとにまとめる数がいちばん多くなり、まとめ方の重さがそのまま出るため
    const runs = Array.from({ length: 500 }, (_, index) => ({ ...run("09:00", { added: index % 2 }), at: new Date(Date.parse(at("09:00")) - index * 3 * 60_000).toISOString() }));
    const started = performance.now();
    const slots = pastSlots(runs, [stream()], at("09:30"), TZ);
    const elapsed = performance.now() - started;
    assert.strictEqual(slots.length, 500);
    assert.isBelow(elapsed, 1000);
  });

  it("外したアカウントの回など、今の取り込みに見当たらない回は出さない", () => {
    assert.deepStrictEqual(pastSlots([run("09:02", { syncId: "gone", added: 1 })], [stream()], at("09:02"), TZ), []);
  });
});

describe("レールに出すもの", () => {
  const rail = (streams: SyncStreamData[], over: { routingPending?: number; now?: string } = {}) =>
    railViewOf({ streams, routingPending: over.routingPending ?? 0, now: over.now ?? at("09:02"), timeZone: TZ });

  it("困りごとがなければ、すべて取り込めた時刻と振り分け待ちを出す", () => {
    assert.deepStrictEqual(rail([stream({ lastSucceededAt: at("08:55") })], { routingPending: 37 }), { state: "ok", text: "8:55 に取り込みました", sub: "振り分け待ち 37 件" });
    assert.deepStrictEqual(rail([]), { state: "ok", text: "アカウントをつなぐと取り込みを始めます" });
  });

  it("つなぎ直しが要るアカウントがあれば、その理由を出す", () => {
    assert.deepStrictEqual(rail([stream({ accountProblem: "セッションが切れた", status: "止めている" })]), { state: "problem", text: "会社の GitHub を取り込めていません（セッションが切れた）" });
  });

  it("一度に大量に消えて確かめているなら、確かめるよう出す（取り込めないより強い）", () => {
    assert.deepStrictEqual(rail([stream({ failures: 3, lastError: "ネットワーク", id: "a" }), stream({ status: "ユーザー待ち", pendingRemoved: 182 })]), {
      state: "problem",
      text: "会社の GitHub で一度に大量に消えました。確かめてください",
    });
  });

  it("3 回続けて取り込めなければ、どの種類かと理由を出す（2 回までは出さない）", () => {
    assert.strictEqual(rail([stream({ failures: 2, lastError: "ネットワーク" })]).state, "ok");
    assert.deepStrictEqual(rail([stream({ failures: 3, lastError: "ネットワーク" }), stream({ id: "b", stream: "canvas" })]), {
      state: "problem",
      text: "会社の GitHub の「通知」を取り込めていません（ネットワーク）",
    });
  });

  it("予定を 10 分過ぎても始まらなければ、止まっているかもしれないと出す", () => {
    assert.deepStrictEqual(rail([stream({ nextRunAt: at("09:03") })], { now: at("09:13") }), { state: "problem", text: "取り込みが止まっているかもしれません（9:02 から進んでいない）" });
    assert.strictEqual(rail([stream({ nextRunAt: at("09:03") })], { now: at("09:12") }).state, "ok");
  });
});
