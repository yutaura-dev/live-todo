import { FixWorkspace } from "../agent/fix-workspace.js";
import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Layer } from "effect";
import * as Spec from "../../../../specs/recurring-task.spec.ts";
import { StoreDatabase } from "../../../store/database.js";
import { agentTest } from "../../../llm/agent/test-double.js";
import { unanswered } from "../../../llm/shared/answer.js";
import { AiConnector } from "../ai/connector.js";
import { desktopLayer } from "../layer.js";
import { Calendar } from "../prioritizer.js";
import { SourceGateway } from "../sources/gateway.js";
import { sequentialIds, TaskService } from "../task-service.js";
import { WriteProvider } from "../writes/write-provider.js";
import { RecurringService, type RecurringInput } from "./recurring-service.js";

const clock = { today: "2026-11-29" };
const calendar = Layer.succeed(Calendar, Calendar.of({ today: Effect.sync(() => clock.today), timeZone: "Asia/Tokyo" }));
const layer = Layer.suspend(() =>
  desktopLayer({
    database: StoreDatabase.layer({ filename: ":memory:" }),
    calendar,
    ids: sequentialIds("t"),
    connector: AiConnector.unavailable,
    gateway: SourceGateway.live({}),
    writer: (stores) => WriteProvider.live({}).pipe(Layer.provide(stores), Layer.provide(FixWorkspace.none)),
    agent: agentTest({ run: () => [], askToStop: () => unanswered("Missing") }).layer,
  }),
);

const invoice: RecurringInput = { title: "請求書を送る", note: "先方の経理に送る", steps: ["請求書を作る", "メールで送る"], schedule: { rule: { type: "毎月", day: 1 }, advanceDays: 0, dueAfterDays: 5 } };
const on = (today: string) => Effect.sync(() => void (clock.today = today));
const titles = Effect.gen(function* () {
  const board = yield* (yield* TaskService).board();
  return board.ok ? board.value.map((card) => card.title) : [];
});

describe("RecurringService（定期の Task の決まりを持ち、回が来たら Task を作る）", () => {
  it.effect("登録して直近の回を見送ると、次の回の作る日まで作らず、その日が来たら 1 つだけ作る", () =>
    Effect.gen(function* () {
      yield* on("2026-11-29");
      const recurring = yield* RecurringService;
      const defined = yield* recurring.define(invoice, "見送る");
      assert.isTrue(defined.ok);
      assert.deepStrictEqual(yield* recurring.check(), []);
      yield* on("2026-12-01");
      const created = yield* recurring.check();
      assert.strictEqual(created.length, 1);
      assert.deepStrictEqual(yield* recurring.check(), []);
      assert.deepStrictEqual(yield* titles, ["請求書を送る（12 月分）"]);
    }).pipe(Effect.provide(layer)));

  it.effect("作った Task は、メモを状況に載せ、ひな形の手順を計画にし、期日を予定日の何日後かで付ける", () =>
    Effect.gen(function* () {
      yield* on("2026-12-01");
      const recurring = yield* RecurringService;
      const defined = yield* recurring.define(invoice, "作る");
      if (!defined.ok) return assert.fail(defined.reason);
      const task = yield* (yield* TaskService).task(defined.value.created[0]!);
      if (!task.ok) return assert.fail(task.reason);
      assert.deepStrictEqual(
        { brief: task.value.brief, due: task.value.due?.text, earliest: task.value.due?.earliest, steps: task.value.plan?.map((row) => row.title), cause: task.value.history[0]?.cause },
        { brief: "先方の経理に送る", due: "12 月 6 日まで", earliest: "2026-12-05T15:00:00.000Z", steps: ["請求書を作る", "メールで送る"], cause: "定期の Task から作った" },
      );
    }).pipe(Effect.provide(layer)));

  it.effect("登録したとき直近の回を作ると選んだら、すぐにその回を作る", () =>
    Effect.gen(function* () {
      yield* on("2026-11-29");
      const recurring = yield* RecurringService;
      yield* recurring.define(invoice, "作る");
      assert.deepStrictEqual(yield* titles, ["請求書を送る（11 月分）"]);
    }).pipe(Effect.provide(layer)));

  it.effect("前の回が終わっていなくても次の回を作り、そのことを状況に書く", () =>
    Effect.gen(function* () {
      yield* on("2026-11-29");
      const recurring = yield* RecurringService;
      yield* recurring.define(invoice, "作る");
      yield* on("2026-12-01");
      const [id] = yield* recurring.check();
      const task = yield* (yield* TaskService).task(id!);
      assert.strictEqual(task.ok ? task.value.brief : null, "先方の経理に送る\n前の回（11 月分）がまだ終わっていない");
    }).pipe(Effect.provide(layer)));

  it.effect("アプリを閉じていた間に過ぎた回は、まとめて作らず直近の回だけ作る", () =>
    Effect.gen(function* () {
      yield* on("2026-11-29");
      const recurring = yield* RecurringService;
      yield* recurring.define(invoice, "見送る");
      yield* on("2027-02-10");
      assert.strictEqual((yield* recurring.check()).length, 1);
      assert.deepStrictEqual(yield* titles, ["請求書を送る（2 月分）"]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.create, "使っているときだけ") + "（止めている決まりからは作らない）", () =>
    Effect.gen(function* () {
      yield* on("2026-11-29");
      const recurring = yield* RecurringService;
      const defined = yield* recurring.define(invoice, "見送る");
      if (!defined.ok) return assert.fail(defined.reason);
      yield* recurring.pause(defined.value.id);
      yield* on("2026-12-01");
      assert.deepStrictEqual(yield* recurring.check(), []);
    }).pipe(Effect.provide(layer)));

  it.effect("作る日が近い次の回は予告に出し、今すぐ作ると予告は消える", () =>
    Effect.gen(function* () {
      yield* on("2026-11-26");
      const recurring = yield* RecurringService;
      const defined = yield* recurring.define(invoice, "見送る");
      if (!defined.ok) return assert.fail(defined.reason);
      assert.deepStrictEqual(yield* recurring.previews(), [{ recurringTaskId: defined.value.id, title: "請求書を送る（12 月分）", createOn: "2026-12-01" }]);
      const now = yield* recurring.createNow(defined.value.id);
      assert.isTrue(now.ok);
      assert.deepStrictEqual(yield* recurring.previews(), []);
      yield* on("2026-12-01");
      assert.deepStrictEqual(yield* recurring.check(), []);
      assert.deepStrictEqual(yield* titles, ["請求書を送る（12 月分）"]);
    }).pipe(Effect.provide(layer)));

  it.effect(specOf(Spec.createNow, "予告を出しているときだけ（次の回を作ったら予告は消えるので、次の次の回までは先に作らない）"), () =>
    Effect.gen(function* () {
      yield* on("2026-11-10");
      const recurring = yield* RecurringService;
      const defined = yield* recurring.define(invoice, "見送る");
      if (!defined.ok) return assert.fail(defined.reason);
      assert.deepStrictEqual(yield* recurring.createNow(defined.value.id), { ok: false, reason: "予告を出しているときだけ（次の回を作ったら予告は消えるので、次の次の回までは先に作らない）" });
    }).pipe(Effect.provide(layer)));

  it.effect("登録・直すときに直近の回が作る対象になるかを、回の見せ方つきで返す（直近の回をもう作っていれば返さない）", () =>
    Effect.gen(function* () {
      yield* on("2026-11-29");
      const recurring = yield* RecurringService;
      assert.deepStrictEqual(yield* recurring.pending(null, invoice.schedule), { occurrence: "2026-11-01", label: "11 月分" });
      const defined = yield* recurring.define(invoice, "作る");
      if (!defined.ok) return assert.fail(defined.reason);
      assert.deepStrictEqual(yield* recurring.pending(defined.value.id, invoice.schedule), null);
      assert.deepStrictEqual(yield* recurring.pending(defined.value.id, { ...invoice.schedule, rule: { type: "毎月", day: 15 } }), { occurrence: "2026-11-15", label: "11 月分" });
    }).pipe(Effect.provide(layer)));

  it.effect("決まりの一覧に、決まり方・次の回・状態を出す。消した決まりは出さない", () =>
    Effect.gen(function* () {
      yield* on("2026-11-29");
      const recurring = yield* RecurringService;
      const a = yield* recurring.define(invoice, "見送る");
      const b = yield* recurring.define({ ...invoice, title: "週報", steps: [], schedule: { rule: { type: "毎週", weekday: "月" }, advanceDays: 0, dueAfterDays: null } }, "見送る");
      if (!a.ok || !b.ok) return assert.fail("登録できない");
      yield* recurring.remove(b.value.id);
      const list = yield* recurring.list();
      assert.deepStrictEqual(
        list.map((view) => [view.title, view.status, view.scheduleText, view.next]),
        [["請求書を送る", "使っている", "毎月 1 日", { occurrence: "2026-12-01", label: "12 月分", createOn: "2026-12-01" }]],
      );
    }).pipe(Effect.provide(layer)));

  it.effect("断られた理由は spec の文のまま返す", () =>
    Effect.gen(function* () {
      const recurring = yield* RecurringService;
      assert.deepStrictEqual(yield* recurring.define({ ...invoice, title: " " }, "作る"), { ok: false, reason: "タイトルが要る" });
      assert.deepStrictEqual(yield* recurring.pause("missing"), { ok: false, reason: "定期の Task が見つかりません" });
    }).pipe(Effect.provide(layer)));
});
