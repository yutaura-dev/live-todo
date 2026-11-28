import { Context, Effect, FileSystem, Layer, Schema } from "effect";
import { AiRole, Usage } from "../llm/shared/record.js";
import { CostBasis } from "./pricing.js";

/**
 * AI を 1 回呼んだ費用の記録。入力・出力の中身は持たない（Source Item の本文を残さないため）。
 * - model: 単価を引いたモデル名（AI Settings で選ぶ名前）。modelId: provider が返したモデルの ID（返さない provider もある）
 * - usd: トークン数が分からなければ null。basis: 費用をどこまで正しく出せたか（届かなかったときは null）
 */
export const CostEntry = Schema.Struct({
  at: Schema.String,
  runId: Schema.String,
  role: AiRole,
  purpose: Schema.String,
  version: Schema.Number,
  model: Schema.String,
  modelId: Schema.NullOr(Schema.String),
  outcome: Schema.Literals(["届いた", "届かなかった", "キャッシュから"]),
  usage: Usage,
  usd: Schema.NullOr(Schema.Number),
  basis: Schema.NullOr(CostBasis),
});
export type CostEntry = typeof CostEntry.Type;

export class CostLedgerWriteError extends Schema.TaggedError<CostLedgerWriteError>()("CostLedgerWriteError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

export class CostLedgerReadError extends Schema.TaggedError<CostLedgerReadError>()("CostLedgerReadError", {
  path: Schema.String,
  line: Schema.Number,
  cause: Schema.Defect(),
}) {}

/** 費用の台帳。ベンチマークで AI を呼ぶときは、必ずこれに記録する層（metered.ts）を通す */
export class CostLedger extends Context.Service<CostLedger, { record(entry: CostEntry): Effect.Effect<void, CostLedgerWriteError> }>()("live-todo/bench/CostLedger") {
  /**
   * 1 回呼ぶごとに 1 行追記する（JSON Lines）。走り終えてからまとめて書かない理由: 途中で止まったり落ちたりしても、
   * それまでに使った費用を残すため。
   */
  static readonly file = (path: string) =>
    Layer.effect(
      CostLedger,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const encode = Schema.encodeSync(Schema.fromJsonString(CostEntry));
        return CostLedger.of({
          record: (entry) =>
            fs.writeFileString(path, `${encode(entry)}\n`, { flag: "a" }).pipe(Effect.mapError((cause) => new CostLedgerWriteError({ path, cause }))),
        });
      }),
    );
}

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(CostEntry));

/** 台帳を読む。読めない行があれば失敗する（黙って飛ばすと、費用の合計が実際より小さく見えるため） */
export const readLedger = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(path).pipe(Effect.mapError((cause) => new CostLedgerReadError({ path, line: 0, cause }))))) return [];
  const text = yield* fs.readFileString(path).pipe(Effect.mapError((cause) => new CostLedgerReadError({ path, line: 0, cause })));
  const entries: CostEntry[] = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    entries.push(yield* decodeLine(line).pipe(Effect.mapError((cause) => new CostLedgerReadError({ path, line: index + 1, cause }))));
  }
  return entries;
});

export type CostSummary = {
  readonly runId: string;
  readonly calls: number;
  readonly usd: number;
  /** キャッシュの内訳が分からず、入力をすべてキャッシュなしの単価で数えた回数（usd の合計に入っている） */
  readonly estimatedCalls: number;
  /** 届いたのにトークン数が分からず、費用を出せなかった回数（usd の合計に入っていない） */
  readonly unpricedCalls: number;
  readonly unreachableCalls: number;
  /** AI を呼ばずにキャッシュから返した回数（費用は 0） */
  readonly cachedCalls: number;
};

/** 走らせた回ごとのまとめ（台帳に出てきた順） */
export function summarizeCosts(entries: ReadonlyArray<CostEntry>): ReadonlyArray<CostSummary> {
  const byRun = new Map<string, { calls: number; usd: number; estimatedCalls: number; unpricedCalls: number; unreachableCalls: number; cachedCalls: number }>();
  for (const entry of entries) {
    const summary = byRun.get(entry.runId) ?? { calls: 0, usd: 0, estimatedCalls: 0, unpricedCalls: 0, unreachableCalls: 0, cachedCalls: 0 };
    summary.calls += 1;
    if (entry.usd !== null) summary.usd += entry.usd;
    if (entry.outcome === "届かなかった") summary.unreachableCalls += 1;
    else if (entry.outcome === "キャッシュから") summary.cachedCalls += 1;
    else if (entry.usd === null) summary.unpricedCalls += 1;
    else if (entry.basis === "キャッシュの内訳なし") summary.estimatedCalls += 1;
    byRun.set(entry.runId, summary);
  }
  return [...byRun].map(([runId, summary]) => ({ runId, ...summary }));
}
