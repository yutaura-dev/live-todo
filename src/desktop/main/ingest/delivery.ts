import { Clock, Context, DateTime, Duration, Effect, Layer, Option } from "effect";
import type { SourceItem } from "../../../domain/source-item/source-item.js";
import { startRouting } from "../../../domain/routing/routing.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore, type StoreCorrupted } from "../../../store/task-store.js";
import { DocumentStore } from "../../../store/document-store.js";
import { Planner } from "../plan/planner.js";
import type { Ingested } from "./ingestor.js";
import { Receiver } from "./receiver.js";
import { type RouteResult, Router, routings } from "./router.js";

const sync = { kind: "sync" } as const;

/** 同時に振り分ける事実の数。1 件に AI を何度も呼ぶので、1 件ずつでは数千件の取り込みが何日もかかる。多すぎると AI の流量制限に当たる */
const ROUTING_CONCURRENCY = 4;
/** 振り分けの待ち行列を DB から作り直す間隔（そのあいだに届いた事実を、古い事実より先に回すため） */
const QUEUE_REFRESH = Duration.seconds(30);

const millisOf = (iso: string | null) => (iso === null ? Option.none() : Option.map(DateTime.make(iso), DateTime.toEpochMillis));

/** 事実が Source で最後に作られた・更新された時刻。Source が時刻を持たない事実は、取り込んだ時刻にする（routing.spec: 新しい事実から振り分ける） */
const lastMovedAt = (item: SourceItem) => {
  const times = [item.latest.sourceUpdatedAt, ...item.history.map((activity) => activity.sourceAt)].flatMap((iso) => Option.toArray(millisOf(iso)));
  return times.length > 0 ? Math.max(...times) : Option.getOrElse(millisOf(item.firstSeenAt), () => 0);
};
/** 事実に反映した変化を、持ち主の Task に渡すか振り分けに回す（同期も見張りも、届いた事実は同じ道を通す） */
export class Delivery extends Context.Service<
  Delivery,
  {
    /** 持ち主の Task に渡し、振り分ける事実は未振り分けで置くだけにする（振り分けは routePending が別に回す） */
    deliver(ingested: ReadonlyArray<Ingested>): Effect.Effect<ReadonlyArray<string>, StoreCorrupted>;
    /**
     * 未振り分けの事実をいくつか並べて振り分け、振り分けるたびに変わった Task を onRouted に渡す。前の回に受け取れなかった事実も受け取り直す。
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

      // AI に届かなかった事実。次の回は順番の最後に回す（その事実だけが届かないとき、毎回それで止まって残りが進まないため）。
      // 時間をおいて外すのではなく後ろに回すだけにするのは、届かなかった事実も次の回で振り分け直すため。アプリを閉じれば消えてよい
      const unreachableIds = new Set<string>();

      // 振り分ける枠が空くたびに、待ち行列でいちばん先の事実を 1 件取る。
      // 回の初めに全件を並べて順に流すのでは、数千件を振り分けるあいだ（何時間も）、新しく届いた事実が回の終わりまで待たされるため、待ち行列はときどき作り直す
      const routePending = (onRouted: (changedTaskIds: ReadonlyArray<string>) => Effect.Effect<void>) =>
        Effect.gen(function* () {
          const received = yield* receiver.receivePending();
          if (received.length > 0) yield* onRouted(received);
          const taken = new Set<string>();
          let queue: SourceItem[] = [];
          let builtAt = Number.NEGATIVE_INFINITY;
          let unreachable = false;
          const rebuild = Effect.gen(function* () {
            const pending = (yield* routings.all()).filter((routing) => routing.status === "未振り分け" && !taken.has(routing.id));
            queue = (yield* items.findMany(pending.map((routing) => routing.id)))
              .filter((item) => item.presence === "あり")
              .map((item) => ({ item, at: lastMovedAt(item) }))
              .sort((a, b) => Number(unreachableIds.has(a.item.id)) - Number(unreachableIds.has(b.item.id)) || b.at - a.at)
              .map(({ item }) => item);
            builtAt = yield* Clock.currentTimeMillis;
          });
          const next = Effect.gen(function* () {
            if ((yield* Clock.currentTimeMillis) - builtAt >= Duration.toMillis(QUEUE_REFRESH)) yield* rebuild;
            const item = queue.find((candidate) => !taken.has(candidate.id));
            if (item !== undefined) taken.add(item.id);
            return item;
          });
          const worker = Effect.gen(function* () {
            // 届かなかった事実が出たら、この回は新しい事実を始めない（届かないあいだ AI を呼び続けない。始めたものは終わらせる）
            while (!unreachable) {
              const item = yield* next;
              if (item === undefined) return;
              const routed = yield* router.route(item);
              if (routed.status === "未振り分け") {
                unreachable = true;
                unreachableIds.add(item.id);
                return;
              }
              unreachableIds.delete(item.id);
              yield* onRouted(yield* planCreated(routed));
            }
          });
          yield* Effect.all(Array.from({ length: ROUTING_CONCURRENCY }, () => worker), { concurrency: "unbounded", discard: true });
        }).pipe(Effect.provideService(DocumentStore, docs));

      return Delivery.of({ deliver, routePending });
    }),
  );
}
