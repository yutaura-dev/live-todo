import { Effect, FileSystem, Schema } from "effect";
import type { RealCase } from "../benchmarks/routing.js";

const Label = Schema.String;
const CaseShape = Schema.Struct({
  id: Schema.String,
  difficulty: Schema.Literals(["easy", "medium", "hard"]),
  kind: Schema.Literals(["target", "trap", "regression", "adversarial"]),
  split: Schema.Literals(["dev", "heldout"]),
  origin: Schema.Literals(["合成", "実データ"]),
  variation: Schema.Array(Schema.String),
  distinctive: Schema.Array(Schema.String),
  /** 入力の形は問いごとに違うので、ここでは確かめない（checkBenchmark が問いの Schema で確かめる） */
  input: Schema.Unknown,
  expected: Label,
  acceptable: Schema.Array(Label),
  rationale: Schema.String,
});
const RealCasesFile = Schema.Array(Schema.Struct({ benchmark: Schema.String, case: CaseShape }));

export class RealCasesReadError extends Schema.TaggedError<RealCasesReadError>()("RealCasesReadError", { path: Schema.String, cause: Schema.Defect() }) {}

/** 実データのケース（コミットしないファイル）を読む。ファイルがなければ 0 件 */
export const loadRealCases = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const fail = (cause: unknown) => new RealCasesReadError({ path, cause });
  if (!(yield* fs.exists(path).pipe(Effect.mapError(fail)))) return [] as ReadonlyArray<RealCase>;
  const text = yield* fs.readFileString(path).pipe(Effect.mapError(fail));
  return (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RealCasesFile))(text).pipe(Effect.mapError(fail))) as ReadonlyArray<RealCase>;
});
