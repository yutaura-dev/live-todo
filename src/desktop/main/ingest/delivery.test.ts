import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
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
const routerWith = (unreachable: ReadonlySet<string>, log: { attempts: string[]; inFlight: number; maxInFlight: number }) =>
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
            yield* Effect.sleep("1 second");
            log.inFlight--;
            const routing = yield* Effect.orDie(startRouting(item.id, { kind: "sync" }));
            yield* routings.save({ ...(yield* Effect.orDie(routeRouting(routing, { kind: "agent" }, "対象外", ""))), id: item.id });
            return { status: "対象外", changedTaskIds: [], createdTaskIds: [] } as RouteResult;
          }).pipe(Effect.provideService(DocumentStore, docs)),
      });
    }),
  );

const layerWith = (unreachable: ReadonlySet<string> = new Set()) => {
  const log = { attempts: [] as string[], inFlight: 0, maxInFlight: 0 };
  const fakes = Layer.mergeAll(
    routerWith(unreachable, log),
    Layer.succeed(Planner, { revise: () => Effect.void } as never),
    Layer.succeed(Receiver, { receivePending: () => Effect.succeed([]) } as never),
  ).pipe(Layer.provideMerge(stores));
  return { log, layer: Delivery.layer.pipe(Layer.provideMerge(fakes)) };
};

const seed = (count: number) =>
  Effect.gen(function* () {
    for (let i = 1; i <= count; i++) {
      const id = `s${String(i).padStart(2, "0")}`;
      const item = yield* capture({ id, uri: `github://me@github.com/acme/app/issues/${i}`, url: null, stream: "通知", snapshot: { title: `issue ${i}`, author: null, fact: { trusted: [], body: "" }, sourceUpdatedAt: null } }, { kind: "sync" });
      yield* (yield* SourceItemStore).save(item, { accountId: "github-work", externalId: id });
      yield* routings.save({ ...(yield* Effect.orDie(startRouting(id, { kind: "sync" }))), id });
    }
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
    const { log, layer } = layerWith(new Set(["s01"]));
    return Effect.gen(function* () {
      yield* seed(10);
      yield* runRound;
      assert.isBelow(log.attempts.length, 10);
    }).pipe(Effect.provide(layer));
  });

  it.effect("届かなかった事実は後ろに回し、次の回はほかの事実から振り分ける（1 件で残りを止めない）", () => {
    const { log, layer } = layerWith(new Set(["s01"]));
    return Effect.gen(function* () {
      yield* seed(10);
      yield* runRound;
      yield* runRound;
      const left = (yield* routings.all()).filter((r) => r.status === "未振り分け").map((r) => r.id);
      assert.deepStrictEqual(left, ["s01"]);
      assert.deepStrictEqual(log.attempts.slice(1, 10).sort(), ["s02", "s03", "s04", "s05", "s06", "s07", "s08", "s09", "s10"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("後ろに回した事実も、次の回に振り分け直す", () => {
    const { log, layer } = layerWith(new Set(["s01"]));
    return Effect.gen(function* () {
      yield* seed(2);
      yield* runRound;
      yield* runRound;
      assert.strictEqual(log.attempts.filter((id) => id === "s01").length, 2);
    }).pipe(Effect.provide(layer));
  });
});
