import { Context, Effect, Exit, Layer, Schema } from "effect";
import { LanguageModel } from "effect/ai";
import { type Answer, answered, fromAiError, unanswered } from "../shared/answer.js";
import { AiUnreachableError } from "../shared/errors.js";
import type { CallRecord, Usage } from "../shared/record.js";
import type { Writing, WritingInput, WritingOutput } from "./writing.js";

export interface GenerationResult<A> {
  readonly answer: Answer<A>;
  readonly record: CallRecord;
}

/** AI 設定の Generation（文章を伴う Structured Output）。書けなかったら Answer の値で、届かなかったら AiUnreachableError で返す */
export class Generation extends Context.Service<
  Generation,
  {
    write<I extends WritingInput, O extends WritingOutput>(writing: Writing<I, O>, input: I["Type"]): Effect.Effect<GenerationResult<O["Type"]>, AiUnreachableError>;
  }
>()("live-todo/llm/generation/Generation") {}

const recordOf = (
  writing: { readonly purpose: string; readonly version: number },
  answer: Answer<unknown>,
  usage: Usage,
): CallRecord => ({
  role: "Generation",
  purpose: writing.purpose,
  version: writing.version,
  modelId: null,
  answers: { output: answer._tag === "Answered" ? { _tag: "Answered", probabilities: {} } : { _tag: "Unanswered", reason: answer.reason } },
  usage,
});

/** effect/ai の LanguageModel で Generation を提供する。provider（Anthropic・OpenAI・Azure など）は LanguageModel を提供する側で決める */
export const generationFromModel = Layer.effect(
  Generation,
  Effect.gen(function* () {
    const model = yield* LanguageModel.LanguageModel;
    const write = <I extends WritingInput, O extends WritingOutput>(writing: Writing<I, O>, input: I["Type"]): Effect.Effect<GenerationResult<O["Type"]>, AiUnreachableError> =>
      Effect.gen(function* () {
        // 入力は定義の Schema でエンコードしてから渡す（DateTime などを JSON の形にそろえる）。失敗するのは定義の誤りなので die にする
        const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(writing.input))(input).pipe(Effect.orDie);
        const response = yield* model.generateObject({
          objectName: writing.objectName,
          schema: writing.output,
          prompt: [
            { role: "system", content: writing.instructions(input) },
            { role: "user", content: JSON.stringify(encoded) },
          ],
        });
        const usage: Usage = {
          inputTokens: response.usage.inputTokens.total ?? null,
          outputTokens: response.usage.outputTokens.total ?? null,
          cacheReadTokens: response.usage.inputTokens.cacheRead ?? null,
          cacheWriteTokens: response.usage.inputTokens.cacheWrite ?? null,
        };
        // provider によっては、出力の Schema に合わない値（数のはずの欄が null など）をそのまま返すので、ここで確かめる
        const valid = Exit.isSuccess(Schema.encodeUnknownExit(Schema.toCodecJson(writing.output))(response.value));
        const answer: Answer<O["Type"]> = valid ? answered(response.value as O["Type"]) : unanswered("Invalid");
        return { answer, record: recordOf(writing, answer, usage) };
      }).pipe(
        Effect.catchTag("AiError", (error) => {
          const classified = fromAiError(error);
          if (classified._tag === "Unreachable") {
            return Effect.fail(new AiUnreachableError({ role: "Generation", purpose: writing.purpose, reason: classified.reason }));
          }
          return Effect.succeed({ answer: classified, record: recordOf(writing, classified, { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null }) });
        }),
      ) as Effect.Effect<GenerationResult<O["Type"]>, AiUnreachableError>;

    // 形に合わない答えは、同じ依頼でも次は合うことが多いので 1 回だけ書き直させる（何度も繰り返すと費用がかさむため 1 回まで）
    const writeWithRetry = <I extends WritingInput, O extends WritingOutput>(writing: Writing<I, O>, input: I["Type"]) =>
      Effect.gen(function* () {
        const first = yield* write(writing, input);
        if (first.answer._tag === "Answered" || first.answer.reason !== "Invalid") return first;
        const second = yield* write(writing, input);
        return { answer: second.answer, record: { ...second.record, usage: addUsage(first.record.usage, second.record.usage) } };
      });
    return Generation.of({ write: writeWithRetry });
  }),
);

const sum = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** 2 回呼んだ費用をまとめて数えるため、両方の使用量を足す */
export function addUsage(a: Usage, b: Usage): Usage {
  return { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens), cacheReadTokens: sum(a.cacheReadTokens, b.cacheReadTokens), cacheWriteTokens: sum(a.cacheWriteTokens, b.cacheWriteTokens) };
}
