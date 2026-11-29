import { assert, describe, it } from "@effect/vitest";
import { writingBenchmarks } from "./writings.js";

describe("書き物のベンチマークのデータ", () => {
  it("作ったデータは、どの書き物もデータの決まりを満たす（過学習の検査を含む）", () => {
    for (const benchmark of writingBenchmarks()) assert.deepStrictEqual(benchmark.check(), [], benchmark.name);
  });
});
