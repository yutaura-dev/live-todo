import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { CostLedger, type CostEntry, readLedger, summarizeCosts } from "./cost-ledger.js";

const inTempDir = <A, E>(use: (path: string) => Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* use(`${yield* fs.makeTempDirectoryScoped()}/costs.jsonl`);
  }).pipe(Effect.provide(NodeFileSystem.layer));

const entry = (overrides: Partial<CostEntry> = {}): CostEntry => ({
  at: "2026-11-29T00:00:00.000Z",
  runId: "run-1",
  role: "Decisions",
  purpose: "routing.fact-belongs-to-task",
  version: 1,
  model: "gpt-6-luna",
  modelId: "gpt-6-luna",
  outcome: "届いた",
  usage: { inputTokens: 1000, outputTokens: 2, cacheReadTokens: null, cacheWriteTokens: null },
  usd: 0.0004,
  basis: "キャッシュの内訳なし",
  ...overrides,
});

describe("費用の台帳（ファイル）", () => {
  it.effect("呼ぶたびの費用を追記し、あとから読み直せる", () =>
    inTempDir((path) =>
      Effect.gen(function* () {
        const record = (value: CostEntry) =>
          Effect.gen(function* () {
            yield* (yield* CostLedger).record(value);
          }).pipe(Effect.provide(CostLedger.file(path)));
        yield* record(entry());
        yield* record(entry({ runId: "run-2", usd: 0.001 }));

        const entries = yield* readLedger(path);

        assert.deepStrictEqual(entries.map((e) => [e.runId, e.usd]), [["run-1", 0.0004], ["run-2", 0.001]]);
      }),
    ));

  it.effect("台帳のファイルがなければ、記録は 0 件", () =>
    inTempDir((path) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* readLedger(path), []);
      }),
    ));

  it.effect("読めない行があれば失敗する（費用を黙って落とさないため）", () =>
    inTempDir((path) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(path, `${JSON.stringify(entry())}\n{"broken": true}\n`);

        const error = yield* Effect.flip(readLedger(path));

        assert.deepStrictEqual({ tag: error._tag, line: error.line }, { tag: "CostLedgerReadError", line: 2 });
      }),
    ));
});

describe("費用のまとめ", () => {
  it("走らせた回ごとに、呼んだ回数・費用の合計・概算だった回数・費用が分からなかった回数・届かなかった回数・キャッシュから返した回数をまとめる", () => {
    const unknown = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
    const summary = summarizeCosts([
      entry({ usd: 0.0004 }),
      entry({ usd: 0.0006, basis: "内訳まで" }),
      entry({ usd: null, usage: unknown }),
      entry({ outcome: "届かなかった", usd: null, usage: unknown }),
      entry({ runId: "run-2", usd: 0.002, basis: "内訳まで" }),
      entry({ runId: "run-2", outcome: "キャッシュから", usd: 0, basis: null }),
    ]);

    assert.deepStrictEqual(
      summary.map((s) => ({ ...s, usd: Math.round(s.usd * 1e6) / 1e6 })),
      [
        { runId: "run-1", calls: 4, usd: 0.001, estimatedCalls: 1, unpricedCalls: 1, unreachableCalls: 1, cachedCalls: 0 },
        { runId: "run-2", calls: 2, usd: 0.002, estimatedCalls: 0, unpricedCalls: 0, unreachableCalls: 0, cachedCalls: 1 },
      ],
    );
  });
});
