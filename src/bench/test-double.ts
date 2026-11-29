import { Effect, Layer, Option } from "effect";
import { type CostEntry, CostLedger } from "./cost-ledger.js";
import { type CachedDecision, ReplayCache } from "./replay-cache.js";

/** テスト用の台帳（ファイルに書かない）。記録した順に entries に残す */
export function costLedgerInMemory() {
  const entries: CostEntry[] = [];
  const layer = Layer.succeed(CostLedger, CostLedger.of({ record: (entry) => Effect.sync(() => void entries.push(entry)) }));
  return { entries, layer };
}

/** テスト用のキャッシュ（ファイルに書かない） */
export function replayCacheInMemory() {
  const entries = new Map<string, CachedDecision>();
  const layer = Layer.succeed(
    ReplayCache,
    ReplayCache.of({
      get: (key) => Effect.sync(() => Option.fromNullishOr(entries.get(key))),
      put: (entry) => Effect.sync(() => void entries.set(entry.key, entry)),
    }),
  );
  return { entries, layer };
}
