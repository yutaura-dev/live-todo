import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { loadRealCases } from "./load.js";

const inTempDir = <A, E>(use: (dir: string) => Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* use(yield* fs.makeTempDirectoryScoped());
  }).pipe(Effect.provide(NodeFileSystem.layer));

const realCase = {
  benchmark: "routing.fact-requests-work",
  case: {
    id: "real-1",
    difficulty: "easy",
    kind: "regression",
    split: "dev",
    origin: "実データ",
    variation: ["GitHub のレビュー依頼"],
    distinctive: [],
    input: { fact: { source: "github", kind: "PR", title: "x", appLines: [], external: [] } },
    expected: "作業を切り出す",
    acceptable: ["作業を切り出す"],
    rationale: "レビューを頼まれている",
  },
};

describe("実データのケースを読む", () => {
  it.effect("ファイルがなければ 0 件（実データはコミットしないので、ない環境もある）", () =>
    inTempDir((dir) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* loadRealCases(`${dir}/real.json`), []);
      }),
    ));

  it.effect("ケースの一覧を読む", () =>
    inTempDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(`${dir}/real.json`, JSON.stringify([realCase]));

        const cases = yield* loadRealCases(`${dir}/real.json`);

        assert.deepStrictEqual(cases.map((c) => [c.benchmark, c.case.id]), [["routing.fact-requests-work", "real-1"]]);
      }),
    ));

  it.effect("形が合わなければ失敗する（黙って 0 件にしない）", () =>
    inTempDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(`${dir}/real.json`, JSON.stringify([{ benchmark: "x" }]));

        const error = yield* Effect.flip(loadRealCases(`${dir}/real.json`));

        assert.strictEqual(error._tag, "RealCasesReadError");
      }),
    ));
});
