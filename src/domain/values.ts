import { DateTime, Option, Schema } from "effect";

// spec の値オブジェクト（due-date.value.ts・wait-estimate.value.ts など）。ドメインと src/llm の両方が使う

export const DueDate = Schema.Struct({
  /** 元の書き方（「12 月中旬」「金曜までに」）。画面ではこれを見せる */
  text: Schema.String,
  /** いちばん早い日時（ISO 8601）。優先度はこれを期日とみなす */
  earliest: Schema.String,
  /** いちばん遅い日時（ISO 8601） */
  latest: Schema.String,
  precision: Schema.Literals(["時刻", "日", "週", "旬", "月"]),
});
export type DueDate = typeof DueDate.Type;

const isReadableDateTime = (iso: string) => Option.isSome(DateTime.make(iso));
const readableDateTime = Schema.String.check(Schema.makeFilter((iso: string) => isReadableDateTime(iso) || "日時として読めない"));

/** 日時として読める期日（due-date.value の不変条件）。AI が書いた期日はこれで受け取る */
// DueDate そのものを厳しくしない理由: 前の版が保存した、日時の空の期日を持つ Task が読めなくなり、ボードごと開けなくなるため
export const ReadableDueDate = Schema.Struct({ ...DueDate.fields, earliest: readableDateTime, latest: readableDateTime });

export const isReadableDue = (due: { readonly earliest: string; readonly latest: string }): boolean => isReadableDateTime(due.earliest) && isReadableDateTime(due.latest);
