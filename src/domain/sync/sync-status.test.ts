import { assert, describe, it } from "@effect/vitest";
import { railStatus, railTrouble, stalled } from "./sync.js";

const none = { AIが使えない: false, つなぎ直しが要る: false, 大量に消えた: false, 取り込めない: false, 止まっている: false };

describe("判断表「止まっていないか」", () => {
  it("次に取りに行く時刻を 10 分過ぎても始まらなければ知らせる（待っている・取り込んでいるどちらでも）", () => {
    assert.strictEqual(stalled("待っている", 1), "知らせない");
    assert.strictEqual(stalled("待っている", 10), "知らせる");
    assert.strictEqual(stalled("取り込んでいる", 9), "知らせない");
    assert.strictEqual(stalled("取り込んでいる", 25), "知らせる");
  });

  it("止めている・ユーザー待ち・外したものは、ほかの知らせで分かるので数えない", () => {
    assert.strictEqual(stalled("ユーザー待ち", 60), "知らせない");
    assert.strictEqual(stalled("止めている", 60), "知らせない");
    assert.strictEqual(stalled("外した", 60), "知らせない");
  });
});

describe("判断表「レールで知らせる困りごと」", () => {
  it("当てはまるもののうち、いちばん強いものを 1 つだけ選ぶ", () => {
    assert.strictEqual(railTrouble(none), "なし");
    assert.strictEqual(railTrouble({ ...none, AIが使えない: true, つなぎ直しが要る: true }), "AI を設定するまで止めている");
    assert.strictEqual(railTrouble({ ...none, つなぎ直しが要る: true, 大量に消えた: true }), "つなぎ直しが要る");
    assert.strictEqual(railTrouble({ ...none, 大量に消えた: true, 取り込めない: true }), "一度に大量に消えた");
    assert.strictEqual(railTrouble({ ...none, 取り込めない: true, 止まっている: true }), "取り込めない");
    assert.strictEqual(railTrouble({ ...none, 止まっている: true }), "止まっているかもしれない");
  });
});

describe("判断表「レールに出す取り込みの様子」", () => {
  it("アカウントがなければ、つなぐと始まることを出す", () => {
    assert.strictEqual(railStatus({ streams: 0, waitingFirst: false, oldest: "", routingPending: 0 }), "アカウントをつなぐと取り込みを始めます");
  });

  it("まだ一度も取り込めていない種類があれば、初めの取り込みをしていると出す", () => {
    assert.strictEqual(railStatus({ streams: 3, waitingFirst: true, oldest: "", routingPending: 0 }), "初めの取り込みをしています");
  });

  it("ふだんは、いちばん古い最後に取り込めた時刻を出す", () => {
    assert.strictEqual(railStatus({ streams: 3, waitingFirst: false, oldest: "9:02", routingPending: 0 }), "9:02 に取り込みました");
    assert.strictEqual(railStatus({ streams: 3, waitingFirst: false, oldest: "11/30 18:40", routingPending: 0 }), "11/30 18:40 に取り込みました");
  });

  it("振り分けを待っている事実があれば、その数も出す", () => {
    assert.strictEqual(railStatus({ streams: 3, waitingFirst: false, oldest: "9:02", routingPending: 12 }), "9:02 に取り込みました・振り分け待ち 12 件");
  });
});
