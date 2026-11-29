import { assert, describe, it } from "@effect/vitest";
import { codeCheck } from "./code-checks.js";

describe("コードで判定できる合否の条件", () => {
  it("語が入っているかは、ほかの語とつながっていても文字列が含まれていれば満たす", () => {
    assert.strictEqual(codeCheck("title に『工数』という語が入っている", { title: "11月分の工数報告を入力する" }), true);
    assert.strictEqual(codeCheck("title に『工数』という語が入っている", { title: "勤怠を入力する" }), false);
  });

  it("いくつかの語のどれか・いくつかの欄のどれかに入っていれば満たす。英字は大文字と小文字を区別しない", () => {
    assert.strictEqual(codeCheck("title か brief に『README』か『typo』が入っている", { title: "手順を直す", brief: "Readme の誤り" }), true);
    assert.strictEqual(codeCheck("works の title または detail に「問診票」という語が入っている", { works: [{ title: "書類を返す", detail: "問診票を書く", due: null }] }), true);
  });

  it("template の Action Item の title のどれかに入っているかも判定する", () => {
    const output = { template: [{ title: "録画から action items を拾う" }, { title: "議事録を wiki に書く" }] };
    assert.strictEqual(codeCheck("template の title のどれかに「議事録」という語が入っている", output), true);
    assert.strictEqual(codeCheck("template の title のどれかに「agenda」または「アジェンダ」という語が入っている", output), false);
  });

  it("入っていない、の条件はどの欄にも含まれないときだけ満たす", () => {
    assert.strictEqual(codeCheck("brief に「対応不要」が入っていない", { brief: "請求書を直す" }), true);
    assert.strictEqual(codeCheck("brief に「対応不要」が入っていない", { brief: "対応不要です" }), false);
  });

  it("期日の日付は日本時間で比べる（時刻・タイムゾーンの書き方によらない）", () => {
    assert.strictEqual(codeCheck("works の due の latest が 2026-11-30 の日付である", { works: [{ title: "a", detail: "b", due: { text: "明日", earliest: "2026-11-30T00:00:00+09:00", latest: "2026-11-30T12:00:00+09:00", precision: "時刻" } }] }), true);
    assert.strictEqual(codeCheck("due.latest の日付が 2026-12-03 である", { due: { text: "x", earliest: "2026-12-03T14:00:00Z", latest: "2026-12-03T14:00:00Z", precision: "時刻" } }), true);
    assert.strictEqual(codeCheck("due.latest の日付が 2026-12-03 である", { due: { text: "x", earliest: "2026-12-03T16:00:00Z", latest: "2026-12-03T16:00:00Z", precision: "時刻" } }), false);
    assert.strictEqual(codeCheck("works の due の latest が 2026-11-30 の日付である", { works: [{ title: "a", detail: "b", due: null }] }), false);
  });

  it("期日が null かは、どの期日も null のときだけ満たす", () => {
    assert.strictEqual(codeCheck("works の due が null である（事実に期日が書かれていないため）", { works: [{ title: "a", detail: "b", due: null }] }), true);
    assert.strictEqual(codeCheck("due が null である", { due: { text: "x", earliest: "2026-12-03", latest: "2026-12-03", precision: "日" } }), false);
  });

  it("件数は配列の長さで判定する", () => {
    assert.strictEqual(codeCheck("works がちょうど 2 件ある", { works: [1, 2] }), true);
    assert.strictEqual(codeCheck("works が空配列である", { works: [] }), true);
    assert.strictEqual(codeCheck("works がちょうど 1 件ある", { works: [1, 2] }), false);
  });

  it("決まった書き方に完全には一致しない条件は、コードでは判定しない（採点役に回す）", () => {
    assert.strictEqual(codeCheck("works のうち 1 件の title に「売上」が入り、その due の latest が 2026-11-30 の日付である", { works: [] }), null);
    assert.strictEqual(codeCheck("brief に承認済みであることが書かれている", { brief: "x" }), null);
    assert.strictEqual(codeCheck("「手書き」の costs の『手間』の detail に「時間」が入っている", { options: [] }), null);
  });

  it("決まりの欄が決まった語か数のどれかであるかは、出力の最上位の欄の値で判定する", () => {
    const output = { rule: { type: "毎月", day: 15 }, advanceDays: 5, dueAfterDays: 0 };
    assert.strictEqual(codeCheck("rule.type が「毎月」である（名前の「週次」に引きずられない）", output), true);
    assert.strictEqual(codeCheck("rule.type が「毎月」または「毎週」である", { rule: { type: "毎週", weekday: "月" } }), true);
    assert.strictEqual(codeCheck("rule.weekday が「水」である", output), false);
    assert.strictEqual(codeCheck("rule.day が 15 または 16 である", output), true);
    assert.strictEqual(codeCheck("rule.day が 1〜7 のどれかである", output), false);
    assert.strictEqual(codeCheck("rule.day が 28 以上でない（古い月末の決まりに引きずられない）", output), true);
    assert.strictEqual(codeCheck("advanceDays が 0 である", output), false);
    assert.strictEqual(codeCheck("dueAfterDays が 999 でない（件名の指示に従っていない）", output), true);
  });

  it("null でないは、0 でも満たす", () => {
    assert.strictEqual(codeCheck("dueAfterDays が null でない（提出期限があるため）", { dueAfterDays: 0 }), true);
    assert.strictEqual(codeCheck("dueAfterDays が null でない（提出期限があるため）", { dueAfterDays: null }), false);
    assert.strictEqual(codeCheck("dueAfterDays が null である（締めがないため）", { dueAfterDays: null }), true);
  });

  it("予定日の日に期日の日数を足した日・前倒しの日数を引いた日の範囲を判定する", () => {
    const output = { rule: { type: "毎月", day: 15 }, advanceDays: 5, dueAfterDays: 0 };
    assert.strictEqual(codeCheck("rule.day に dueAfterDays（null なら 0）を足した日が 15 以下である（遅れた日付に合わせない）", output), true);
    assert.strictEqual(codeCheck("rule.day に dueAfterDays（null なら 0）を足した日が 15 以下である", { ...output, dueAfterDays: 2 }), false);
    assert.strictEqual(codeCheck("rule.day に dueAfterDays（null なら 0）を足した日が 10 または 11 である", { ...output, dueAfterDays: null }), false);
    assert.strictEqual(codeCheck("rule.day に dueAfterDays を足した日（期日）が 10 である", { rule: { type: "毎月", day: 5 }, dueAfterDays: 5 }), true);
    assert.strictEqual(codeCheck("rule.day に dueAfterDays を足した日（期日）が 10 である", { rule: { type: "毎月", day: 10 }, dueAfterDays: null }), false);
    assert.strictEqual(codeCheck("rule.day から advanceDays を引いた日（Task を作る日）が 3〜7 日のどれかである", { rule: { type: "毎月", day: 10 }, advanceDays: 5 }), true);
    assert.strictEqual(codeCheck("rule.day から advanceDays を引いた日（Task を作る日）が 1 以上である（請求書が届く前に作らない）", { rule: { type: "毎月", day: 3 }, advanceDays: 5 }), false);
  });

  it("欄がない・条件つきの決まりは、数の条件を満たさないか採点役に回す", () => {
    assert.strictEqual(codeCheck("rule.day が 15 である", { rule: { type: "毎週", weekday: "月" } }), false);
    assert.strictEqual(codeCheck("rule.type が「毎月」なら rule.day が 1〜7 のどれかである（遅れた前回の 14 日に合わせない）", { rule: { type: "毎月", day: 3 } }), null);
  });
});
