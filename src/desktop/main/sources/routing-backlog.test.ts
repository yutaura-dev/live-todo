import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { backlogPoints, recordBacklog } from "./routing-backlog.js";

const layer = DocumentStore.layer.pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const start = TestClock.setTime(DateTime.makeUnsafe("2026-12-01T09:00:00Z").epochMilliseconds);

describe("振り分け待ちの数の記録（routing-backlog.value）", () => {
  it.effect("数えた数を残し、窓ごとの推移にして返す（アプリを開き直しても残る）", () =>
    Effect.gen(function* () {
      yield* start;
      yield* recordBacklog(30);
      yield* TestClock.adjust("10 seconds");
      const trend = yield* recordBacklog(25);
      assert.deepStrictEqual([trend["5 分"].at(-1), (yield* backlogPoints).map((p) => p.pending)], [25, [30, 25]]);
    }).pipe(Effect.provide(layer)));

  it.effect("5 秒たたないうちに変わった数は残さない", () =>
    Effect.gen(function* () {
      yield* start;
      yield* recordBacklog(30);
      yield* TestClock.adjust("2 seconds");
      yield* recordBacklog(29);
      assert.deepStrictEqual((yield* backlogPoints).map((p) => p.pending), [30]);
    }).pipe(Effect.provide(layer)));

  it.effect("6 時間より前の記録は捨てる", () =>
    Effect.gen(function* () {
      yield* start;
      yield* recordBacklog(30);
      yield* TestClock.adjust("361 minutes");
      yield* recordBacklog(10);
      assert.deepStrictEqual((yield* backlogPoints).map((p) => p.pending), [10]);
    }).pipe(Effect.provide(layer)));
});
