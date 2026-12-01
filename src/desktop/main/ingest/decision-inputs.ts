import { Effect, Schema } from "effect";
import { AnswerRecord } from "../../../llm/shared/record.js";
import { DocumentStore } from "../../../store/document-store.js";

/**
 * 振り分けで AI に渡した材料と答えの写し。判定がおかしかったとき、あとから同じ入力で判定をやり直す（ベンチマークのケースにする）ために、改善の記録に書く（ADR-0026）。
 * 判定の記録（CallRecord）には入れない理由: 記録は振り分け・提案と一緒に読まれ、本文を持たない決まりなので。
 * 同じ材料（事実・Task）は問いをまたいで何度も渡すので、値ごとに 1 つだけ pool に持ち、呼び出しからは鍵で指す。
 */
const Call = Schema.Struct({
  role: Schema.Literals(["Decisions", "Generation"]),
  purpose: Schema.String,
  version: Schema.Number,
  /** 入力の欄ごとの、pool の鍵 */
  fields: Schema.Record(Schema.String, Schema.String),
  answers: Schema.Record(Schema.String, AnswerRecord),
  /** Generation が書いたもの（pool の鍵。書けなかったら null） */
  output: Schema.NullOr(Schema.String),
});
export const DecisionInput = Schema.Struct({ id: Schema.String, sourceItemId: Schema.String, at: Schema.String, pool: Schema.Record(Schema.String, Schema.String), calls: Schema.Array(Call) });
export type DecisionInput = typeof DecisionInput.Type;

export type Noted = { role: "Decisions" | "Generation"; purpose: string; version: number; input: Record<string, unknown>; answers: Record<string, AnswerRecord>; output?: unknown };

// FNV-1a。鍵は同じ値をまとめるためだけに使うので、暗号的な強さは要らない
const keyOf = (text: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${hash.toString(36)}-${text.length}`;
};

/** 呼び出しの記録を、同じ値を 1 つにまとめた写しにする */
export function packDecisionInput(sourceItemId: string, at: string, noted: ReadonlyArray<Noted>): DecisionInput {
  const pool: Record<string, string> = {};
  const put = (value: unknown) => {
    const text = JSON.stringify(value);
    const key = keyOf(text);
    pool[key] = text;
    return key;
  };
  const calls = noted.map((call) => ({
    role: call.role,
    purpose: call.purpose,
    version: call.version,
    fields: Object.fromEntries(Object.entries(call.input).map(([name, value]) => [name, put(value)])),
    answers: call.answers,
    output: call.output === undefined || call.output === null ? null : put(call.output),
  }));
  return { id: sourceItemId, sourceItemId, at, pool, calls };
}

/** 写しから、呼び出しごとの入力と答えを組み立て直す */
export const materialsOf = (kept: Pick<DecisionInput, "pool" | "calls">) =>
  kept.calls.map((call) => ({
    role: call.role,
    purpose: call.purpose,
    version: call.version,
    input: Object.fromEntries(Object.entries(call.fields).map(([name, key]) => [name, JSON.parse(kept.pool[key] ?? "null") as unknown])),
    answers: call.answers,
    output: call.output === null ? null : (JSON.parse(kept.pool[call.output] ?? "null") as unknown),
  }));

/** 前の版が DB の documents に残した写しを消す（記録はファイルに移したので、DB に本文の写しを残さない。ADR-0026） */
export const clearKeptInputsInStore = Effect.gen(function* () {
  const docs = yield* DocumentStore;
  for (const kept of yield* docs.list("decision-input")) yield* docs.remove("decision-input", kept.id);
});
