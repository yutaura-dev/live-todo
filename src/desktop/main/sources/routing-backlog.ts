import { Clock, DateTime, Effect, Option, Schema } from "effect";
import { type BacklogPoint, shouldRecord, TREND_RETENTION_MS, trendOf } from "../../../domain/sync/routing-trend.js";
import { documentsOf } from "../../../store/document-store.js";

/** 振り分け待ちの数の記録（specs/routing-backlog.value.ts）。見せるためだけのもので、振り分けの段階や順番を変えない */
const RoutingBacklogPoint = Schema.Struct({ at: Schema.String, pending: Schema.Number });
// 1 点ずつの文書にせず 1 つの文書にまとめる理由: 画面を読み直すたびに数千の文書を読むことになり、6 時間より前の点を消すのも 1 点ずつになるため
const RoutingBacklog = Schema.Struct({ id: Schema.Literal("points"), points: Schema.Array(RoutingBacklogPoint) });
const backlogs = documentsOf("routing-backlog", RoutingBacklog);

const millisOf = (iso: string) => Option.match(DateTime.make(iso), { onNone: () => 0, onSome: DateTime.toEpochMillis });

/** 残している記録（古い順） */
export const backlogPoints = Effect.map(backlogs.find("points"), (found) =>
  Option.match(found, { onNone: () => [] as BacklogPoint[], onSome: (doc) => doc.points.map((point) => ({ at: millisOf(point.at), pending: point.pending })) }),
);

/** 今の振り分け待ちの数を記録し（記録するときだけ。routing-backlog.value）、窓ごとの推移を返す */
export const recordBacklog = (pending: number) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const stored = yield* backlogPoints;
    const points = stored.filter((point) => now - point.at <= TREND_RETENTION_MS);
    const next = shouldRecord(points.at(-1), pending, now) ? [...points, { at: now, pending }] : points;
    if (next.length !== stored.length || next !== points) {
      yield* backlogs.save({ id: "points", points: next.map((point) => ({ at: DateTime.formatIso(DateTime.makeUnsafe(point.at)), pending: point.pending })) });
    }
    return trendOf(next, now);
  });
