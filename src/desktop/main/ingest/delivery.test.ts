import { assert, describe, it } from "@effect/vitest";
import { DateTime, type Duration, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { capture } from "../../../domain/source-item/source-item.js";
import { route as routeRouting, startRouting } from "../../../domain/routing/routing.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { Planner } from "../plan/planner.js";
import { Delivery } from "./delivery.js";
import { Receiver } from "./receiver.js";
import { type RouteResult, Router, routings } from "./router.js";

const stores = Layer.mergeAll(TaskStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));

/** 振り分けの代わり。届かない事実は未振り分けのまま返し、ほかは 1 秒かけて振り分けたにする（同時にいくつ動いたかを数える） */
const routerWith = (unreachable: ReadonlySet<string>, log: { attempts: string[]; inFlight: number; maxInFlight: number }, took: Duration.Input) =>
  Layer.effect(
    Router,
    Effect.gen(function* () {
      const docs = yield* DocumentStore;
      return Router.of({
        route: (item) =>
          Effect.gen(function* () {
            log.attempts.push(item.id);
            if (unreachable.has(item.id)) return { status: "未振り分け", changedTaskIds: [], createdTaskIds: [] } as RouteResult;
            log.inFlight++;
            log.maxInFlight = Math.max(log.maxInFlight, log.inFlight);
            yield* Effect.sleep(took);
            log.inFlight--;
            const routing = yield* Effect.orDie(startRouting(item.id, { kind: "sync" }));
            yield* routings.save({ ...(yield* Effect.orDie(routeRouting(routing, { kind: "agent" }, "対象外", ""))), id: item.id });
            return { status: "対象外", changedTaskIds: [], createdTaskIds: [] } as RouteResult;
          }).pipe(Effect.provideService(DocumentStore, docs)),
      });
    }),
  );

const layerWith = (unreachable: ReadonlySet<string> = new Set(), took: Duration.Input = "1 second") => {
  const log = { attempts: [] as string[], inFlight: 0, maxInFlight: 0 };
  const fakes = Layer.mergeAll(
    routerWith(unreachable, log, took),
    Layer.succeed(Planner, { revise: () => Effect.void } as never),
    Layer.succeed(Receiver, { receivePending: () => Effect.succeed([]) } as never),
  ).pipe(Layer.provideMerge(stores));
  return { log, layer: Delivery.layer.pipe(Layer.provideMerge(fakes)) };
};

const arrive = (id: string, sourceUpdatedAt: string | null) =>
  Effect.gen(function* () {
    const item = yield* capture({ id, uri: `github://me@github.com/acme/app/issues/${id}`, url: null, stream: "通知", snapshot: { title: `issue ${id}`, author: null, fact: { trusted: [], body: "" }, sourceUpdatedAt } }, { kind: "sync" });
    yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: id });
    yield* routings.save({ ...(yield* Effect.orDie(startRouting(id, { kind: "sync" }))), id });
  });

/** s01 がいちばん古く、番号が大きいほど Source で新しく更新された事実を置く */
const seed = (count: number) =>
  Effect.gen(function* () {
    for (let i = 1; i <= count; i++) yield* arrive(`s${String(i).padStart(2, "0")}`, DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 9, i))));
  });

const runRound = Effect.gen(function* () {
  const fiber = yield* Effect.forkChild((yield* Delivery).routePending(() => Effect.void));
  for (let i = 0; i < 10; i++) yield* TestClock.adjust("1 second");
  yield* Fiber.join(fiber);
});

describe("Delivery.routePending（未振り分けの事実を、いくつか並べて振り分ける）", () => {
  it.effect("同時に 4 件まで並べて振り分け、残りも同じ回で振り分ける", () => {
    const { log, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed(10);
      yield* runRound;
      assert.deepStrictEqual([log.maxInFlight, log.attempts.length, (yield* routings.all()).filter((r) => r.status === "未振り分け").length], [4, 10, 0]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("AI に届かなかった事実があれば、その回は新しい事実を始めない（届かないあいだ呼び続けない）", () => {
    const { log, layer } = layerWith(new Set(["s10"]));
    return Effect.gen(function* () {
      yield* seed(10);
      yield* runRound;
      assert.isBelow(log.attempts.length, 10);
    }).pipe(Effect.provide(layer));
  });

  it.effect("届かなかった事実は後ろに回し、次の回はほかの事実から振り分ける（1 件で残りを止めない）", () => {
    const { log, layer } = layerWith(new Set(["s10"]));
    return Effect.gen(function* () {
      yield* seed(10);
      yield* runRound;
      yield* runRound;
      const left = (yield* routings.all()).filter((r) => r.status === "未振り分け").map((r) => r.id);
      assert.deepStrictEqual(left, ["s10"]);
      assert.deepStrictEqual(log.attempts.slice(1, 10), ["s09", "s08", "s07", "s06", "s05", "s04", "s03", "s02", "s01"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("後ろに回した事実も、次の回に振り分け直す", () => {
    const { log, layer } = layerWith(new Set(["s02"]));
    return Effect.gen(function* () {
      yield* seed(2);
      yield* runRound;
      yield* runRound;
      assert.strictEqual(log.attempts.filter((id) => id === "s02").length, 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("Source で作られた・更新された時刻が新しい事実から振り分ける（古い事実は後ろ）", () => {
    const { log, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed(6);
      yield* runRound;
      assert.deepStrictEqual(log.attempts, ["s06", "s05", "s04", "s03", "s02", "s01"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("Source の時刻が分からない事実は、取り込んだ時刻で並べる", () => {
    const { log, layer } = layerWith();
    return Effect.gen(function* () {
      yield* seed(3);
      yield* TestClock.setTime(Date.UTC(2026, 10, 20));
      yield* arrive("n1", null);
      yield* runRound;
      assert.deepStrictEqual(log.attempts, ["n1", "s03", "s02", "s01"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("振り分けているあいだに届いた新しい事実も、残っている古い事実より先に振り分ける", () => {
    const { log, layer } = layerWith(new Set(), "10 seconds");
    return Effect.gen(function* () {
      yield* seed(16);
      const fiber = yield* Effect.forkChild((yield* Delivery).routePending(() => Effect.void));
      yield* TestClock.adjust("5 seconds");
      yield* arrive("new", DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 10, 30))));
      for (let i = 0; i < 60; i++) yield* TestClock.adjust("1 second");
      yield* Fiber.join(fiber);
      assert.isBelow(log.attempts.indexOf("new"), log.attempts.indexOf("s01"));
      assert.strictEqual(log.attempts.length, 17);
    }).pipe(Effect.provide(layer));
  });
});
