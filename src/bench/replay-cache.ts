import { createHash } from "node:crypto";
import { Context, DateTime, Effect, FileSystem, Layer, Option, Predicate, Schema } from "effect";
import { type DecisionAnswers, Decisions } from "../llm/decision/decisions.js";
import { Generation } from "../llm/generation/generation.js";
import type { Writing, WritingInput, WritingOutput } from "../llm/generation/writing.js";
import type { Answer } from "../llm/shared/answer.js";
import type { DecisionQuestion, QuestionInput, TextDecision } from "../llm/decision/question.js";
import { CallRecord } from "../llm/shared/record.js";
import { CostLedger } from "./cost-ledger.js";

/** 前に Decisions に聞いた答え。入力の中身は持たず、キーのハッシュだけを持つ（Source Item の本文を残さないため） */
export const CachedDecision = Schema.Struct({
  key: Schema.String,
  purpose: Schema.String,
  version: Schema.Number,
  model: Schema.String,
  answers: Schema.Record(Schema.String, Schema.Unknown),
  record: CallRecord,
});
export type CachedDecision = typeof CachedDecision.Type;

export class ReplayCacheError extends Schema.TaggedError<ReplayCacheError>()("ReplayCacheError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

const encodeLine = Schema.encodeSync(Schema.fromJsonString(CachedDecision));
const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(CachedDecision));

/** 呼んだ結果のキャッシュ。同じキーは後に書いた方を使う */
export class ReplayCache extends Context.Service<
  ReplayCache,
  {
    get(key: string): Effect.Effect<Option.Option<CachedDecision>, ReplayCacheError>;
    put(entry: CachedDecision): Effect.Effect<void, ReplayCacheError>;
  }
>()("live-todo/bench/ReplayCache") {
  /** JSON Lines のファイル。作るときに全部読み、書くたびに 1 行追記する。読めない行があれば作れない（黙って飛ばすと、また課金されるため） */
  static readonly file = (path: string) =>
    Layer.effect(
      ReplayCache,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fail = (cause: unknown) => new ReplayCacheError({ path, cause });
        const entries = new Map<string, CachedDecision>();
        if (yield* fs.exists(path).pipe(Effect.mapError(fail))) {
          const text = yield* fs.readFileString(path).pipe(Effect.mapError(fail));
          for (const line of text.split("\n")) {
            if (line.trim() === "") continue;
            const entry = yield* decodeLine(line).pipe(Effect.mapError(fail));
            entries.set(entry.key, entry);
          }
        }
        return ReplayCache.of({
          get: (key) => Effect.succeed(Option.fromNullishOr(entries.get(key))),
          put: (entry) =>
            fs.writeFileString(path, `${encodeLine(entry)}\n`, { flag: "a" }).pipe(
              Effect.mapError(fail),
              Effect.tap(() => Effect.sync(() => void entries.set(entry.key, entry))),
            ),
        });
      }),
    );
}

/** キーを作る JSON。オブジェクトのキーを並べ替える理由: 同じ中身でも組み立てた順で別のキーになり、また呼んでしまうため */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * 問いの文面（instructions・criteria）までキーに入れる理由: 文面を変えて版を上げ忘れても、古い答えを使わないため。
 * 入力は定義の Schema で JSON の形にしてから入れる（DateTime などを同じ形にそろえる）。
 */
export function decisionKey<S extends QuestionInput, D extends Record<string, TextDecision>>(
  question: DecisionQuestion<S, D>,
  input: S["Type"],
  model: string,
  trial: number,
): string {
  const encoded = Schema.encodeUnknownSync(Schema.toCodecJson(question.input))(input);
  const material = canonicalJson({ role: "Decisions", purpose: question.purpose, version: question.version, model, trial, decisions: question.decisions(input), input: encoded });
  return createHash("sha256").update(material).digest("hex");
}

/**
 * 同じ問い・版・文面・モデル・試行の番号・入力なら、AI を呼ばずに前の答えを返す Decisions。試行の番号をキーに入れる理由:
 * 同じ入力を何回か聞いて答えの揺れを測るとき、2 回目以降もキャッシュから返すと揺れが見えなくなるため。キャッシュから返した呼び出しも台帳に費用 0 で記録する。
 * 届かなかった呼び出し（AiUnreachableError）はキャッシュしない。答えなかった（断られた・形に合わない）はキャッシュする（同じ入力では同じになりやすく、呼び直すと課金されるため）。
 */
export const cachedDecisions = (options: { readonly runId: string; readonly model: string; readonly trial: number }) =>
  Layer.effect(
    Decisions,
    Effect.gen(function* () {
      const inner = yield* Decisions;
      const cache = yield* ReplayCache;
      const ledger = yield* CostLedger;
      return Decisions.of({
        ask: <S extends QuestionInput, D extends Record<string, TextDecision>>(question: DecisionQuestion<S, D>, input: S["Type"]) =>
          Effect.gen(function* () {
            const key = decisionKey(question, input, options.model, options.trial);
            const hit = yield* cache.get(key).pipe(Effect.orDie);
            if (Option.isSome(hit)) {
              yield* ledger
                .record({
                  at: DateTime.formatIso(yield* DateTime.now),
                  runId: options.runId,
                  role: "Decisions",
                  purpose: question.purpose,
                  version: question.version,
                  model: options.model,
                  modelId: hit.value.record.modelId,
                  outcome: "キャッシュから",
                  usage: hit.value.record.usage,
                  usd: 0,
                  basis: null,
                })
                .pipe(Effect.orDie);
              // 自分で書いた答えを読み戻すだけなので、答えの形は書いたときの問いの型のまま
              return { answers: hit.value.answers as DecisionAnswers<D>, record: hit.value.record };
            }
            const result = yield* inner.ask(question, input);
            yield* cache
              .put({ key, purpose: question.purpose, version: question.version, model: options.model, answers: result.answers, record: result.record })
              .pipe(Effect.orDie);
            return result;
          }),
      });
    }),
  );

/** Generation の層の振る舞い（Schema に合わない答えを書き直させる、など）を変えたら上げる。上げないと、変える前の答えがキャッシュから返る */
const GENERATION_LAYER_VERSION = 2;

/** 書き物のキー。指示の文までキーに入れる理由は decisionKey と同じ（版を上げ忘れても古い答えを使わないため） */
export function generationKey<I extends WritingInput, O extends WritingOutput>(writing: Writing<I, O>, input: I["Type"], model: string, trial: number): string {
  const encoded = Schema.encodeUnknownSync(Schema.toCodecJson(writing.input))(input);
  const material = canonicalJson({ role: "Generation", layer: GENERATION_LAYER_VERSION, purpose: writing.purpose, version: writing.version, model, trial, objectName: writing.objectName, instructions: writing.instructions(input), input: encoded });
  return createHash("sha256").update(material).digest("hex");
}

/** 形に合わなかった答え。書けたとして残っていても、出力の Schema に合わなければ同じに扱う */
const isInvalid = (answer: unknown, fitsOutput: (value: unknown) => boolean): boolean =>
  Predicate.isObject(answer) && ((answer["_tag"] === "Unanswered" && answer["reason"] === "Invalid") || (answer["_tag"] === "Answered" && !fitsOutput(answer["value"])));

/** 同じ書き物・版・指示・モデル・試行の番号・入力なら、AI を呼ばずに前の答えを返す Generation（形に合わなかった答えは呼び直す）。キャッシュから返した呼び出しも台帳に費用 0 で記録する */
export const cachedGeneration = (options: { readonly runId: string; readonly model: string; readonly trial: number }) =>
  Layer.effect(
    Generation,
    Effect.gen(function* () {
      const inner = yield* Generation;
      const cache = yield* ReplayCache;
      const ledger = yield* CostLedger;
      return Generation.of({
        write: <I extends WritingInput, O extends WritingOutput>(writing: Writing<I, O>, input: I["Type"]) =>
          Effect.gen(function* () {
            const key = generationKey(writing, input, options.model, options.trial);
            const hit = yield* cache.get(key).pipe(Effect.orDie);
            if (Option.isSome(hit) && !isInvalid(hit.value.answers["output"], Schema.is(writing.output as unknown as Schema.Top))) {
              yield* ledger
                .record({
                  at: DateTime.formatIso(yield* DateTime.now),
                  runId: options.runId,
                  role: "Generation",
                  purpose: writing.purpose,
                  version: writing.version,
                  model: options.model,
                  modelId: hit.value.record.modelId,
                  outcome: "キャッシュから",
                  usage: hit.value.record.usage,
                  usd: 0,
                  basis: null,
                })
                .pipe(Effect.orDie);
              // 自分で書いた答えを読み戻すだけなので、答えの形は書いたときの書き物の型のまま
              return { answer: hit.value.answers["output"] as Answer<O["Type"]>, record: hit.value.record };
            }
            const result = yield* inner.write(writing, input);
            yield* cache
              .put({ key, purpose: writing.purpose, version: writing.version, model: options.model, answers: { output: result.answer }, record: result.record })
              .pipe(Effect.orDie);
            return result;
          }),
      });
    }),
  );
