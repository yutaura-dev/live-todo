import { Schema } from "effect";

/** アプリが書いた改善の記録（src/desktop/main/improvement/improvement-log.ts と同じ形。ADR-0026） */
const KeptInput = Schema.Struct({
  at: Schema.String,
  type: Schema.Literal("decision-input"),
  sourceItemId: Schema.String,
  pool: Schema.Record(Schema.String, Schema.String),
  calls: Schema.Array(Schema.Struct({ purpose: Schema.String, version: Schema.Number, fields: Schema.Record(Schema.String, Schema.String), answers: Schema.Unknown })),
});
const Correction = Schema.Struct({
  at: Schema.String,
  type: Schema.Literal("correction"),
  action: Schema.String,
  sourceItemIds: Schema.Array(Schema.String),
  taskId: Schema.NullOr(Schema.String),
  proposal: Schema.optionalKey(Schema.Struct({ id: Schema.String, kind: Schema.String, targetTaskId: Schema.NullOr(Schema.String) })),
  routedTo: Schema.optionalKey(Schema.String),
});
const Entry = Schema.Union([KeptInput, Correction]);
export type ImprovementRecord = typeof Entry.Type;
export type KeptInputRecord = typeof KeptInput.Type;
export type CorrectionRecord = typeof Correction.Type;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Entry));

/** 日ごとのファイルの中身を読む。読めない行（書きかけ・前の形）は飛ばして数だけ返す */
export function readImprovementLines(files: ReadonlyArray<string>): { entries: ReadonlyArray<ImprovementRecord>; unreadable: number } {
  const entries: Array<ImprovementRecord> = [];
  let unreadable = 0;
  for (const line of files.flatMap((text) => text.split("\n"))) {
    if (line.trim() === "") continue;
    const decoded = decodeLine(line);
    if (decoded._tag === "Some") entries.push(decoded.value);
    else unreadable++;
  }
  return { entries, unreadable };
}

/** その事実を振り分けたときの材料（振り分け直したなら、いちばん新しいもの） */
export const latestDecisionInput = (entries: ReadonlyArray<ImprovementRecord>, sourceItemId: string): KeptInputRecord | null =>
  entries.filter((entry): entry is KeptInputRecord => entry.type === "decision-input" && entry.sourceItemId === sourceItemId).toSorted((a, b) => b.at.localeCompare(a.at))[0] ?? null;

/** ユーザーが直した記録（古い順） */
export const correctionsIn = (entries: ReadonlyArray<ImprovementRecord>): ReadonlyArray<CorrectionRecord> =>
  entries.filter((entry): entry is CorrectionRecord => entry.type === "correction").toSorted((a, b) => a.at.localeCompare(b.at));
