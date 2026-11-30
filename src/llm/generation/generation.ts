import { Cause, Context, Effect, Exit, Layer, Schema } from "effect";
import { LanguageModel } from "effect/ai";
import { type Answer, answered, fromAiError, unanswered } from "../shared/answer.js";
import { AiUnreachableError, detailOf } from "../shared/errors.js";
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
    type Rejected = { readonly value: unknown; readonly issue: string };
    type Attempt<A> = GenerationResult<A> & { readonly rejected: Rejected | null };
    const write = <I extends WritingInput, O extends WritingOutput>(writing: Writing<I, O>, input: I["Type"], correction: Rejected | null): Effect.Effect<Attempt<O["Type"]>, AiUnreachableError> =>
      Effect.gen(function* () {
        // 入力は定義の Schema でエンコードしてから渡す（DateTime などを JSON の形にそろえる）。失敗するのは定義の誤りなので die にする
        const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(writing.input))(input).pipe(Effect.orDie);
        const response = yield* model.generateObject({
          objectName: writing.objectName,
          schema: writing.output,
          prompt: [
            { role: "system", content: writing.instructions(input) },
            { role: "user", content: JSON.stringify(encoded) },
            ...(correction === null
              ? []
              : [
                  { role: "assistant" as const, content: typeof correction.value === "string" ? correction.value : JSON.stringify(correction.value) },
                  { role: "user" as const, content: `この答えは出力の形に合いませんでした（${correction.issue}）。同じ依頼に、出力の形に合わせて答え直してください。` },
                ]),
          ],
        });
        const usage: Usage = {
          inputTokens: response.usage.inputTokens.total ?? null,
          outputTokens: response.usage.outputTokens.total ?? null,
          cacheReadTokens: response.usage.inputTokens.cacheRead ?? null,
          cacheWriteTokens: response.usage.inputTokens.cacheWrite ?? null,
        };
        // provider によっては、出力の Schema に合わない値（数のはずの欄が null など）をそのまま返すので、ここで確かめる
        const checked = Schema.encodeUnknownExit(Schema.toCodecJson(writing.output))(response.value);
        const answer: Answer<O["Type"]> = Exit.isSuccess(checked) ? answered(response.value as O["Type"]) : unanswered("Invalid");
        const rejected = Exit.isFailure(checked) ? { value: response.value, issue: issueOf(checked.cause) } : null;
        return { answer, record: recordOf(writing, answer, usage), rejected };
      }).pipe(
        Effect.catchTag("AiError", (error) => {
          const classified = fromAiError(error);
          if (classified._tag === "Unreachable") {
            return Effect.fail(new AiUnreachableError({ role: "Generation", purpose: writing.purpose, reason: classified.reason, ...detailOf(error) }));
          }
          const rejected = error.reason._tag === "StructuredOutputError" ? { value: error.reason.responseText, issue: error.reason.description } : null;
          return Effect.succeed({ answer: classified, record: recordOf(writing, classified, { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null }), rejected });
        }),
      ) as Effect.Effect<Attempt<O["Type"]>, AiUnreachableError>;

    // 形に合わない答えは 1 回だけ書き直させる（何度も繰り返すと費用がかさむため 1 回まで）。同じ依頼を繰り返すと同じ答えが返ることが多いので、前の答えとどの欄が合わなかったかを添える
    const writeWithRetry = <I extends WritingInput, O extends WritingOutput>(writing: Writing<I, O>, input: I["Type"]): Effect.Effect<GenerationResult<O["Type"]>, AiUnreachableError> =>
      Effect.gen(function* () {
        const first = yield* write(writing, input, null);
        if (first.answer._tag === "Answered" || first.answer.reason !== "Invalid") return { answer: first.answer, record: first.record };
        const second = yield* write(writing, input, first.rejected);
        return { answer: second.answer, record: { ...second.record, usage: addUsage(first.record.usage, second.record.usage) } };
      });
    return Generation.of({ write: writeWithRetry });
  }),
);

const issueOf = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

const sum = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** 2 回呼んだ費用をまとめて数えるため、両方の使用量を足す */
export function addUsage(a: Usage, b: Usage): Usage {
  return { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens), cacheReadTokens: sum(a.cacheReadTokens, b.cacheReadTokens), cacheWriteTokens: sum(a.cacheWriteTokens, b.cacheWriteTokens) };
}
