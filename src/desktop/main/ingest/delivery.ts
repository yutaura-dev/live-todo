import { Context, Effect, Layer, Option } from "effect";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore, type StoreCorrupted } from "../../../store/task-store.js";
import { DocumentStore } from "../../../store/document-store.js";
import { Planner } from "../plan/planner.js";
import type { Ingested } from "./ingestor.js";
import { Receiver } from "./receiver.js";
import { type RouteResult, Router, routings } from "./router.js";

/** 事実に反映した変化を、持ち主の Task に渡すか振り分ける（同期も見張りも、届いた事実は同じ道を通す） */
export class Delivery extends Context.Service<
  Delivery,
  {
    deliver(ingested: ReadonlyArray<Ingested>): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
    /** 前の回に AI に届かず、振り分けられなかった・受け取れなかった事実をやり直す（事実が変わらないと、deliver には二度と来ないため） */
    retryPending(): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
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
          for (const entry of ingested) {
            if (entry.event === "unchanged") continue;
            // 変わった・消えた・また現れた事実は、持ち主の Task が受け取る。振り分けをやり直すことになったら、振り分けに回す
            if (entry.event === "changed" || entry.event === "removed" || entry.event === "restored") {
              const received = yield* receiver.receive(entry.item);
              changed.push(...received.changedTaskIds);
              // また現れた事実は、まだ振り分けていなければ振り分ける（Router は未振り分けのときだけ判定する）
              if ((!received.reroute && entry.event !== "restored") || entry.item.presence !== "あり") continue;
            }
            changed.push(...(yield* planCreated(yield* router.route(entry.item))));
          }
          return changed;
        });

      const retryPending = () =>
        Effect.gen(function* () {
          const changed = [...(yield* receiver.receivePending())];
          const pending = (yield* routings.all()).filter((routing) => routing.status === "未振り分け");
          for (const item of yield* items.findMany(pending.map((routing) => routing.id))) {
            if (item.presence !== "あり") continue;
            changed.push(...(yield* planCreated(yield* router.route(item))));
          }
          return changed;
        }).pipe(Effect.provideService(DocumentStore, docs));

      return Delivery.of({ deliver, retryPending });
    }),
  );
}
