import { Context, Effect, Layer, Option } from "effect";
import { startRouting } from "../../../domain/routing/routing.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore, type StoreCorrupted } from "../../../store/task-store.js";
import { DocumentStore } from "../../../store/document-store.js";
import { Planner } from "../plan/planner.js";
import type { Ingested } from "./ingestor.js";
import { Receiver } from "./receiver.js";
import { type RouteResult, Router, routings } from "./router.js";

const sync = { kind: "sync" } as const;

/** 事実に反映した変化を、持ち主の Task に渡すか振り分けに回す（同期も見張りも、届いた事実は同じ道を通す） */
export class Delivery extends Context.Service<
  Delivery,
  {
    /** 持ち主の Task に渡し、振り分ける事実は未振り分けで置くだけにする（振り分けは routePending が別に回す） */
    deliver(ingested: ReadonlyArray<Ingested>): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
    /**
     * 未振り分けの事実を 1 件ずつ振り分け、振り分けるたびに変わった Task を onRouted に渡す。前の回に受け取れなかった事実も受け取り直す。
     * 取り込みの回の中で振り分けないのは、1 件に AI を何度も呼ぶので、数百件届くと取り込みも画面への知らせも 1 時間近く止まるため
     */
    routePending(onRouted: (changedTaskIds: ReadonlyArray<string>) => Effect.Effect<void>): Effect.Effect<void, StoreCorrupted>;
  }
>()("live-todo/desktop/Delivery") {
  static readonly layer = Layer.effect(
    Delivery,
    Effect.gen(function* () {
      const router = yield* Router;
      const planner = yield* Planner;
      const receiver = yield* Receiver;
      const tasks = yield* TaskStore;
      const items = yield* SourceItemStore;
      const docs = yield* DocumentStore;

      const planCreated = (routed: RouteResult) =>
        Effect.gen(function* () {
          // AI が作った Task は、計画を立てる（立てられなくても、Task は残る。計画は未定のまま）
          for (const id of routed.createdTaskIds) {
            const created = yield* tasks.find(id);
            if (Option.isSome(created)) yield* planner.revise(created.value);
          }
          return routed.changedTaskIds;
        });

      const deliver = (ingested: ReadonlyArray<Ingested>) =>
        Effect.gen(function* () {
          const changed: string[] = [];
          const enqueue = (itemId: string) =>
            Effect.gen(function* () {
              if (Option.isNone(yield* routings.find(itemId))) yield* routings.save({ ...(yield* Effect.orDie(startRouting(itemId, sync))), id: itemId });
            });
          for (const entry of ingested) {
            // 変わっていない事実でも、振り分けの記録がなければ置く（前の版は振り分けるときに記録を作ったので、振り分ける前に閉じた事実は記録がないまま残っている）
            if (entry.event === "unchanged") {
              if (entry.item.presence === "あり") yield* enqueue(entry.item.id);
              continue;
            }
            // 変わった・消えた・また現れた事実は、持ち主の Task が受け取る。振り分けをやり直すことになったら、振り分けに回す
            if (entry.event === "changed" || entry.event === "removed" || entry.event === "restored") {
              const received = yield* receiver.receive(entry.item);
              changed.push(...received.changedTaskIds);
              // また現れた事実は、まだ振り分けていなければ振り分ける（Router は未振り分けのときだけ判定する）
              if ((!received.reroute && entry.event !== "restored") || entry.item.presence !== "あり") continue;
            }
            yield* enqueue(entry.item.id);
          }
          return changed;
        }).pipe(Effect.provideService(DocumentStore, docs));

      const routePending = (onRouted: (changedTaskIds: ReadonlyArray<string>) => Effect.Effect<void>) =>
        Effect.gen(function* () {
          const received = yield* receiver.receivePending();
          if (received.length > 0) yield* onRouted(received);
          const pending = (yield* routings.all()).filter((routing) => routing.status === "未振り分け");
          for (const item of yield* items.findMany(pending.map((routing) => routing.id))) {
            if (item.presence !== "あり") continue;
            const routed = yield* router.route(item);
            // 未振り分けのままなら AI に届かなかった。届かないあいだ残りの事実ごとに AI を呼び続けないよう、この回はここでやめる（次の回でやり直す）
            if (routed.status === "未振り分け") break;
            yield* onRouted(yield* planCreated(routed));
          }
        }).pipe(Effect.provideService(DocumentStore, docs));

      return Delivery.of({ deliver, routePending });
    }),
  );
}
