import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, FileSystem } from "effect";
import { TestClock } from "effect/testing";
import { type ImprovementEntry, makeFileImprovementLog } from "./improvement-log.js";

const inTempDir = <A, E>(use: (dir: string, fs: FileSystem.FileSystem) => Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* use(`${yield* fs.makeTempDirectoryScoped()}/improvement`, fs);
  }).pipe(Effect.provide(NodeFileSystem.layer));

const at = (iso: string) => TestClock.setTime(DateTime.makeUnsafe(iso).epochMilliseconds);
const correction: ImprovementEntry = { type: "correction", action: "事実を外した", sourceItemIds: ["s1"], taskId: "t1" };

describe("改善の記録（ADR-0026）", () => {
  it.effect("日ごとのファイルに、書いた時刻つきで 1 行ずつ足していく", () =>
    inTempDir((dir, fs) =>
      Effect.gen(function* () {
        const log = yield* makeFileImprovementLog(dir);
        yield* at("2026-11-30T01:00:00Z");
        yield* log.append(correction);
        yield* log.append({ ...correction, action: "提案を見送った" });

        const lines = (yield* fs.readFileString(`${dir}/2026-11-30.jsonl`)).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
        assert.deepStrictEqual(lines.map((line) => [line["at"], line["action"]]), [["2026-11-30T01:00:00.000Z", "事実を外した"], ["2026-11-30T01:00:00.000Z", "提案を見送った"]]);
      }),
    ));

  it.effect("ほかのユーザーから読めないよう、フォルダは 0700・ファイルは 0600 にする", () =>
    inTempDir((dir, fs) =>
      Effect.gen(function* () {
        const log = yield* makeFileImprovementLog(dir);
        yield* at("2026-11-30T01:00:00Z");
        yield* log.append(correction);

        assert.strictEqual((yield* fs.stat(dir)).mode & 0o777, 0o700);
        assert.strictEqual((yield* fs.stat(`${dir}/2026-11-30.jsonl`)).mode & 0o777, 0o600);
      }),
    ));

  it.effect("日が変わって最初に書くとき、30 日より古いファイルを消す（ほかのファイルには触れない）", () =>
    inTempDir((dir, fs) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(dir, { recursive: true });
        for (const name of ["2026-10-30.jsonl", "2026-10-31.jsonl", "memo.txt"]) yield* fs.writeFileString(`${dir}/${name}`, "");
        const log = yield* makeFileImprovementLog(dir);
        yield* at("2026-11-30T01:00:00Z");
        yield* log.append(correction);

        assert.deepStrictEqual((yield* fs.readDirectory(dir)).toSorted(), ["2026-10-31.jsonl", "2026-11-30.jsonl", "memo.txt"]);
      }),
    ));

  it.effect("書けなくても、アプリの動きは止めない", () =>
    inTempDir((dir, fs) =>
      Effect.gen(function* () {
        // フォルダを作るはずの場所にファイルがあると、書き込みは失敗する
        yield* fs.writeFileString(dir, "");
        const log = yield* makeFileImprovementLog(dir);

        yield* log.append(correction);
      }),
    ));
});
