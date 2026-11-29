import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { decisionsTest, probability } from "../llm/decision/test-double.js";
import { generationTest } from "../llm/generation/test-double.js";
import { defineWriting } from "../llm/generation/writing.js";
import { answered, unanswered } from "../llm/shared/answer.js";
import { checkGenBenchmark, defineGenBenchmark, type GenCase, judgeQuestionFor, runGenBenchmark } from "./generation.js";
import { cachedGeneration } from "./replay-cache.js";
import { costLedgerInMemory, replayCacheInMemory } from "./test-double.js";
import { Generation } from "../llm/generation/generation.js";

const writing = defineWriting({
  purpose: "test.summary",
  version: 1,
  objectName: "summary",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ summary: Schema.String }),
  instructions: () => "要約を 1 文で書く",
});

const caseOf = (id: string, overrides: Partial<GenCase<{ text: string }>> = {}): GenCase<{ text: string }> => ({
  id,
  difficulty: "easy",
  kind: "regression",
  split: "dev",
  origin: "合成",
  variation: [],
  distinctive: ["配送の遅れ"],
  input: { text: "配送の遅れについてのお詫び" },
  assertions: ["要約が 1 文である", "配送が遅れたことに触れている"],
  badOutput: { summary: "新製品のご案内です。" },
  rationale: "テスト",
  ...overrides,
});

const benchmark = defineGenBenchmark({ name: "test.summary", writing, cases: [caseOf("g1")] });

describe("Generation のベンチマークのデータの検査", () => {
  it("決まりを満たすデータには問題がない", () => {
    assert.deepStrictEqual(checkGenBenchmark(benchmark), []);
  });

  it("合否の条件がないケースは問題にする", () => {
    assert.deepStrictEqual(checkGenBenchmark(defineGenBenchmark({ ...benchmark, cases: [caseOf("g1", { assertions: [] })] })), ["g1: 合否の条件がない"]);
  });

  it("ケースに固有の言葉が指示に入っていたら問題にする（過学習を防ぐ）", () => {
    const leaky = defineWriting({ ...writing, instructions: () => "配送の遅れなら謝る" });
    assert.deepStrictEqual(checkGenBenchmark(defineGenBenchmark({ name: "test.summary", writing: leaky, cases: [caseOf("g1")] })), ["g1: ケースに固有の言葉「配送の遅れ」が指示に入っている"]);
  });

  it("間違った出力の見本が出力の Schema に合わなければ問題にする", () => {
    assert.deepStrictEqual(checkGenBenchmark(defineGenBenchmark({ ...benchmark, cases: [caseOf("g1", { badOutput: { wrong: 1 } as never })] })), ["g1: 間違った出力の見本が出力の Schema に合わない"]);
  });
});

describe("採点役の問い", () => {
  it("合否の条件ごとに 1 問の確率の問いを作り、条件の文は問いに、出力は入力に置く（出力の中の指示に従わせないため）", () => {
    const question = judgeQuestionFor(benchmark, caseOf("g1"), { summary: "y" });
    const decisions = question.decisions({ input: { text: "x" }, output: { summary: "y" } });
    assert.deepStrictEqual(Object.keys(decisions), ["a0", "a1"]);
    assert.include(JSON.stringify(decisions), "配送が遅れたことに触れている");
    assert.notInclude(JSON.stringify(decisions), "\"y\"");
  });
});

describe("Generation のベンチマークを走らせる", () => {
  it.effect("書かせた出力を採点役に渡し、すべての条件が 0.5 以上なら通ったとする", () => {
    const gen = generationTest({ "test.summary": () => answered({ summary: "配送が遅れたことをお詫びします。" }) });
    const judge = decisionsTest({ "judge.test.summary": () => ({ a0: probability(0.9), a1: probability(0.5) }) });
    return Effect.gen(function* () {
      const results = yield* runGenBenchmark(benchmark, { config: "baseline", trials: 1, generationFor: () => gen.layer, decisionsFor: () => judge.layer });

      assert.deepStrictEqual(results.map((r) => [r.case, r.passed, r.outcome]), [["g1", true, "通った"]]);
      assert.deepStrictEqual(results[0]?.output, { summary: "配送が遅れたことをお詫びします。" });
    });
  });

  it.effect("書き方（write）を渡したベンチマークは、書き物を 1 回頼む代わりにその書き方で書かせる", () => {
    const gen = generationTest({ "test.summary": () => answered({ summary: "使われない" }), "test.other": () => answered({ summary: "配送が遅れました。" }) });
    const other = defineWriting({ ...writing, purpose: "test.other" });
    const judge = decisionsTest({ "judge.test.summary": () => ({ a0: probability(0.9), a1: probability(0.9) }) });
    const staged = defineGenBenchmark({ ...benchmark, write: (input) => Effect.gen(function* () {
      return yield* (yield* Generation).write(other, input);
    }) });
    return Effect.gen(function* () {
      const results = yield* runGenBenchmark(staged, { config: "baseline", trials: 1, generationFor: () => gen.layer, decisionsFor: () => judge.layer });

      assert.deepStrictEqual(gen.calls.map((c) => c.purpose), ["test.other"]);
      assert.deepStrictEqual(results[0]?.output, { summary: "配送が遅れました。" });
    });
  });

  it.effect("どれかの条件が 0.5 に届かなければ落ちたとする（満たさない方がありそうなら落とす）", () => {
    const gen = generationTest({ "test.summary": () => answered({ summary: "お詫びします。" }) });
    const judge = decisionsTest({ "judge.test.summary": () => ({ a0: probability(0.9), a1: probability(0.49) }) });
    return Effect.gen(function* () {
      const results = yield* runGenBenchmark(benchmark, { config: "baseline", trials: 1, generationFor: () => gen.layer, decisionsFor: () => judge.layer });

      assert.deepStrictEqual(results.map((r) => [r.passed, r.outcome]), [[false, "落ちた: a1"]]);
    });
  });

  it.effect("出力の Schema に合わない答えは落ちたとする（アプリでは使えない答えのため）", () => {
    const gen = generationTest({ "test.summary": () => answered({ summary: null } as never) });
    const judge = decisionsTest({});
    return Effect.gen(function* () {
      const results = yield* runGenBenchmark(benchmark, { config: "baseline", trials: 1, generationFor: () => gen.layer, decisionsFor: () => judge.layer });

      assert.deepStrictEqual(results.map((r) => [r.passed, r.outcome]), [[false, "出力が Schema に合わない"]]);
    });
  });

  it.effect("書けなかったら落ちたとする", () => {
    const gen = generationTest({ "test.summary": () => ({ _tag: "Unanswered", reason: "Invalid" }) });
    const judge = decisionsTest({});
    return Effect.gen(function* () {
      const results = yield* runGenBenchmark(benchmark, { config: "baseline", trials: 1, generationFor: () => gen.layer, decisionsFor: () => judge.layer });

      assert.deepStrictEqual(results.map((r) => [r.passed, r.outcome]), [[false, "書けなかった"]]);
    });
  });

  it.effect("採点役の検証: 間違った出力の見本を採点役に渡し、どれかの条件で落とせたかを確かめる", () => {
    const gen = generationTest({});
    const judge = decisionsTest({ "judge.test.summary": () => ({ a0: probability(0.9), a1: probability(0.1) }) });
    return Effect.gen(function* () {
      const results = yield* runGenBenchmark(benchmark, { config: "baseline", trials: 1, judgeBadOutputs: true, generationFor: () => gen.layer, decisionsFor: () => judge.layer });

      assert.deepStrictEqual(results.map((r) => [r.case, r.passed, r.outcome]), [["g1", true, "間違いを落とせた: a1"]]);
    });
  });
});

describe("コードで判定できる条件", () => {
  const mixed = defineGenBenchmark({ name: "test.summary", writing, cases: [caseOf("g1", { assertions: ["summary に『配送』が入っている", "配送が遅れたことに触れている"] })] });

  it("採点役には、コードで判定できない条件だけを聞く", () => {
    const question = judgeQuestionFor(mixed, mixed.cases[0]!, { summary: "配送が遅れました" });
    assert.deepStrictEqual(Object.keys(question.decisions({ input: {}, output: {} })), ["a1"]);
  });

  it.effect("コードで判定できる条件は、採点役の答えによらずコードの判定で決める", () => {
    const gen = generationTest({ "test.summary": () => answered({ summary: "お詫びします。" }) });
    const judge = decisionsTest({ "judge.test.summary": () => ({ a1: probability(0.9) }) });
    return Effect.gen(function* () {
      const results = yield* runGenBenchmark(mixed, { config: "baseline", trials: 1, generationFor: () => gen.layer, decisionsFor: () => judge.layer });

      assert.deepStrictEqual(results.map((r) => [r.passed, r.outcome]), [[false, "落ちた: a0"]]);
    });
  });
});

describe("呼んだ結果をキャッシュする Generation", () => {
  it.effect("同じ書き物・版・指示・モデル・試行・入力なら、2 回目は呼ばずに前の答えを返す", () => {
    const inner = generationTest({ "test.summary": () => answered({ summary: "まとめ" }) });
    const cache = replayCacheInMemory();
    const ledger = costLedgerInMemory();
    const layer = cachedGeneration({ runId: "r", model: "gpt-6-luna", trial: 1 }).pipe(Layer.provide(inner.layer), Layer.provide(cache.layer), Layer.provide(ledger.layer));
    return Effect.gen(function* () {
      const g = yield* Generation;
      const first = yield* g.write(writing, { text: "本文" });
      const second = yield* g.write(writing, { text: "本文" });

      assert.strictEqual(inner.calls.length, 1);
      assert.deepStrictEqual(second.answer, first.answer);
      assert.deepStrictEqual(ledger.entries.map((e) => e.outcome), ["キャッシュから"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("形に合わなかった（Invalid）答えはキャッシュから返さず、呼び直す（書き直しの頼み方を直したときに効き目を測れるように）", () => {
    const inner = generationTest({ "test.summary": () => unanswered("Invalid") });
    const cache = replayCacheInMemory();
    const ledger = costLedgerInMemory();
    const layer = cachedGeneration({ runId: "r", model: "gpt-6-luna", trial: 1 }).pipe(Layer.provide(inner.layer), Layer.provide(cache.layer), Layer.provide(ledger.layer));
    return Effect.gen(function* () {
      const g = yield* Generation;
      yield* g.write(writing, { text: "本文" });
      yield* g.write(writing, { text: "本文" });

      assert.strictEqual(inner.calls.length, 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("書けたとして残っていても、出力の Schema に合わない答えは呼び直す（形を確かめる前に残した答えがあるため）", () => {
    const inner = generationTest({ "test.summary": () => answered({ summary: null } as never) });
    const cache = replayCacheInMemory();
    const ledger = costLedgerInMemory();
    const layer = cachedGeneration({ runId: "r", model: "gpt-6-luna", trial: 1 }).pipe(Layer.provide(inner.layer), Layer.provide(cache.layer), Layer.provide(ledger.layer));
    return Effect.gen(function* () {
      const g = yield* Generation;
      yield* g.write(writing, { text: "本文" });
      yield* g.write(writing, { text: "本文" });

      assert.strictEqual(inner.calls.length, 2);
    }).pipe(Effect.provide(layer));
  });
});
