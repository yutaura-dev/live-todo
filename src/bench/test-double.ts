import { Effect, Layer } from "effect";
import { type CostEntry, CostLedger } from "./cost-ledger.js";

/** テスト用の台帳（ファイルに書かない）。記録した順に entries に残す */
export function costLedgerInMemory() {
  const entries: CostEntry[] = [];
  const layer = Layer.succeed(CostLedger, CostLedger.of({ record: (entry) => Effect.sync(() => void entries.push(entry)) }));
  return { entries, layer };
}
