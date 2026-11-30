import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { AiError, LanguageModel } from "effect/ai";
import { answered, unanswered } from "../shared/answer.js";
import { Generation, generationFromModel } from "./generation.js";
import { defineWriting } from "./writing.js";

const writing = defineWriting({
  purpose: "test.summary",
  version: 2,
  objectName: "summary",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ summary: Schema.String }),
  instructions: () => "要約を 1 文で書く",
});

type ReportedUsage = { total: number; cacheRead: number; cacheWrite: number | undefined; output: number };

function modelReplying(reply: () => Effect.Effect<string, AiError.AiError>, usage?: ReportedUsage) {
  const prompts: LanguageModel.ProviderOptions["prompt"][] = [];
  const model = Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) => {
        prompts.push(options.prompt);
        return reply().pipe(
          Effect.map((text) => [
            { type: "text" as const, text },
            ...(usage === undefined
              ? []
              : [
                  {
                    type: "finish" as const,
                    reason: "stop" as const,
                    usage: {
                      inputTokens: { uncached: usage.total - usage.cacheRead, total: usage.total, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite },
                      outputTokens: { total: usage.output, text: usage.output, reasoning: 0 },
                    },
                  },
                ]),
          ]),
        );
      },
      streamText: () => {
        throw new Error("使わない");
      },
    }),
  );
  return { prompts, layer: generationFromModel.pipe(Layer.provide(model)) };
}

const run = Effect.gen(function* () {
  return yield* (yield* Generation).write(writing, { text: "外の人が書いた本文" });
});

describe("Generation（Structured Output で、決まった形の文章を書く）", () => {
  it.effect("出力の Schema に合わない答えが返ったら、1 回だけ書き直させる", () => {
    let calls = 0;
    const fake = modelReplying(() => Effect.sync(() => (++calls === 1 ? JSON.stringify({ summary: null }) : JSON.stringify({ summary: "まとめ" }))));
    return Effect.gen(function* () {
      const result = yield* run;
      assert.deepStrictEqual(result.answer, answered({ summary: "まとめ" }));
      assert.strictEqual(calls, 2);
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("書き直しを頼むときは、前の答えと、どの欄が形に合わなかったかを添える（同じ依頼を繰り返すと同じ答えが返るため）", () => {
    let calls = 0;
    const fake = modelReplying(() => Effect.sync(() => (++calls === 1 ? JSON.stringify({ summary: null }) : JSON.stringify({ summary: "まとめ" }))));
    return Effect.gen(function* () {
      yield* run;
      const [first, second] = fake.prompts.map((prompt) => JSON.stringify(prompt));
      assert.isFalse(first!.includes('[\\"summary\\"]'));
      assert.isTrue(second!.includes('[\\"summary\\"]'));
      assert.isTrue(second!.includes('{\\"summary\\":null}'));
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("書き直しても Schema に合わなければ、書けなかった（Invalid）にする（使えない答えをアプリに渡さないため）", () => {
    const fake = modelReplying(() => Effect.succeed(JSON.stringify({ summary: null })));
    return Effect.gen(function* () {
      const result = yield* run;
      assert.deepStrictEqual(result.answer, unanswered("Invalid"));
      assert.strictEqual(fake.prompts.length, 2);
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("出力の Schema に合う答えを返し、書き物の ID と版を記録する", () => {
    const fake = modelReplying(() => Effect.succeed(JSON.stringify({ summary: "まとめ" })));
    return Effect.gen(function* () {
      const result = yield* run;
      assert.deepStrictEqual(result.answer, answered({ summary: "まとめ" }));
      assert.deepStrictEqual({ role: result.record.role, purpose: result.record.purpose, version: result.record.version }, { role: "Generation", purpose: "test.summary", version: 2 });
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("入力・出力のトークン数に加えて、キャッシュを読んだ・書いたトークン数を記録する（費用の計算で単価が違うため）", () => {
    const fake = modelReplying(() => Effect.succeed(JSON.stringify({ summary: "まとめ" })), { total: 3000, cacheRead: 2048, cacheWrite: 512, output: 40 });
    return Effect.gen(function* () {
      const result = yield* run;
      assert.deepStrictEqual(result.record.usage, { inputTokens: 3000, outputTokens: 40, cacheReadTokens: 2048, cacheWriteTokens: 512 });
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("キャッシュに書いたトークン数を provider が返さなければ、0 ではなく分からない（null）にする", () => {
    const fake = modelReplying(() => Effect.succeed(JSON.stringify({ summary: "まとめ" })), { total: 3000, cacheRead: 0, cacheWrite: undefined, output: 40 });
    return Effect.gen(function* () {
      const result = yield* run;
      assert.deepStrictEqual(result.record.usage, { inputTokens: 3000, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: null });
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("指示は system に、入力は user に分けて渡す（外の人が書いた文を指示と取り違えないため）", () => {
    const fake = modelReplying(() => Effect.succeed(JSON.stringify({ summary: "まとめ" })));
    return Effect.gen(function* () {
      yield* run;
      const messages = fake.prompts[0]!.content;
      assert.strictEqual(messages[0]?.role, "system");
      assert.include(JSON.stringify(messages[0]), "要約を 1 文で書く");
      assert.notInclude(JSON.stringify(messages[0]), "外の人が書いた本文");
      assert.include(JSON.stringify(messages.at(-1)), "外の人が書いた本文");
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("出力の形に合わなければ、答えなかった（Invalid）にする", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* run).answer, unanswered("Invalid"));
    }).pipe(Effect.provide(modelReplying(() => Effect.succeed(JSON.stringify({ wrong: 1 }))).layer)));

  it.effect("内容のせいで断られたら、答えなかった（Refused）にする", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* run).answer, unanswered("Refused"));
    }).pipe(
      Effect.provide(
        modelReplying(() => Effect.fail(new AiError.AiError({ module: "test", method: "generate", reason: new AiError.ContentPolicyError({ description: "x" }) }))).layer,
      ),
    ));

  it.effect("AI に届かなかったら、AiUnreachableError で失敗する", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(run);
      assert.deepStrictEqual({ role: error.role, reason: error.reason }, { role: "Generation", reason: "Network" });
    }).pipe(
      Effect.provide(
        modelReplying(() =>
          Effect.fail(new AiError.AiError({ module: "test", method: "generate", reason: new AiError.NetworkError({ reason: "TransportError", method: "POST", url: "https://example.test" }) })),
        ).layer,
      ),
    ));

  it.effect("AI がリクエストを断ったら、provider が返した理由を AiUnreachableError に残す（設定画面で何を直せばよいかを見せるため）", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(run);
      assert.deepStrictEqual({ reason: error.reason, detail: error.detail }, { reason: "Request", detail: "Unsupported parameter: 'text.format'" });
    }).pipe(
      Effect.provide(
        modelReplying(() =>
          Effect.fail(new AiError.AiError({ module: "test", method: "generate", reason: new AiError.InvalidRequestError({ description: "Unsupported parameter: 'text.format'" }) })),
        ).layer,
      ),
    ));
});
