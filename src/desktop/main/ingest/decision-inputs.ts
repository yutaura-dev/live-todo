import { DateTime, Effect, Schema } from "effect";
import { AnswerRecord } from "../../../llm/shared/record.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";

/**
 * 振り分けで AI に渡した材料と答えの写し（routing.spec）。判定がおかしかったとき、あとから同じ入力で判定をやり直す（ベンチマークのケースにする）ために、手元にだけ残す。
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

export const decisionInputs = documentsOf("decision-input", DecisionInput);

/** 残す数。1 件は事実 1 つと開いている Task の数だけの材料で、数十 KB になる */
export const DECISION_INPUT_LIMIT = 300;
// 消すのは数十回に 1 回にする（毎回すべての写しを読み直すと、振り分けのたびに重くなるため）
const PRUNE_EVERY = 25;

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
export const materialsOf = (kept: DecisionInput) =>
  kept.calls.map((call) => ({
    role: call.role,
    purpose: call.purpose,
    version: call.version,
    input: Object.fromEntries(Object.entries(call.fields).map(([name, key]) => [name, JSON.parse(kept.pool[key] ?? "null") as unknown])),
    answers: call.answers,
    output: call.output === null ? null : (JSON.parse(kept.pool[call.output] ?? "null") as unknown),
  }));

/** 新しいものから limit 件だけ残し、古いものを消す */
export const keepNewestDecisionInputs = (limit: number) =>
  Effect.gen(function* () {
    const all = yield* decisionInputs.all();
    const docs = yield* DocumentStore;
    for (const old of all.toSorted((a, b) => b.at.localeCompare(a.at)).slice(limit)) yield* docs.remove("decision-input", old.id);
  });

let savedSincePrune = 0;
/** 振り分け 1 回の写しを残す（同じ事実を振り分け直したら、新しい写しに置き換える） */
export const saveDecisionInputs = (sourceItemId: string, noted: ReadonlyArray<Noted>) =>
  Effect.gen(function* () {
    if (noted.length === 0) return;
    yield* decisionInputs.save(packDecisionInput(sourceItemId, DateTime.formatIso(yield* DateTime.now), noted));
    if (++savedSincePrune < PRUNE_EVERY) return;
    savedSincePrune = 0;
    yield* keepNewestDecisionInputs(DECISION_INPUT_LIMIT);
  });
