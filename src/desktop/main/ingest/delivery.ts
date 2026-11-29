import { Context, Effect, Layer, Option } from "effect";
import { TaskStore, type StoreCorrupted } from "../../../store/task-store.js";
import { Planner } from "../plan/planner.js";
import type { Ingested } from "./ingestor.js";
import { Receiver } from "./receiver.js";
import { Router } from "./router.js";

/** 事実に反映した変化を、持ち主の Task に渡すか振り分ける（同期も見張りも、届いた事実は同じ道を通す） */
export class Delivery extends Context.Service<Delivery, { deliver(ingested: ReadonlyArray<Ingested>): Effect.Effect<ReadonlyArray<string>, StoreCorrupted> }>()("live-todo/desktop/Delivery") {
  static readonly layer = Layer.effect(
    Delivery,
    Effect.gen(function* () {
      const router = yield* Router;
      const planner = yield* Planner;
      const receiver = yield* Receiver;
      const tasks = yield* TaskStore;

      const deliver = (ingested: ReadonlyArray<Ingested>) =>
        Effect.gen(function* () {
          const changed: string[] = [];
          for (const entry of ingested) {
            if (entry.event === "unchanged") continue;
            // 変わった・消えた事実は、持ち主の Task が受け取る。振り分けをやり直すことになったら、振り分けに回す
            if (entry.event === "changed" || entry.event === "removed") {
              const received = yield* receiver.receive(entry.item);
              changed.push(...received.changedTaskIds);
              if (!received.reroute || entry.item.presence !== "あり") continue;
            }
            const routed = yield* router.route(entry.item);
            changed.push(...routed.changedTaskIds);
            // AI が作った Task は、計画を立てる（立てられなくても、Task は残る。計画は未定のまま）
            for (const id of routed.createdTaskIds) {
              const created = yield* tasks.find(id);
              if (Option.isSome(created)) yield* planner.revise(created.value);
            }
          }
          return changed;
        });

      return Delivery.of({ deliver });
    }),
  );
}
