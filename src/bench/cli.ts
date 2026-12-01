import { OpenAiClient, OpenAiDecisionModel, OpenAiLanguageModel } from "@effect/ai-openai";
import { MicrosoftDecisionModel } from "../core/judge/microsoft-decision-model.js";
import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { DateTime, Effect, FileSystem, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { EnvSecretStore, SecretStore } from "../core/config/secret-store.js";
import { decisionsFromModel } from "../llm/decision/decisions.js";
import { generationFromModel } from "../llm/generation/generation.js";
import { otherBenchmarks } from "./benchmarks/others.js";
import { routingBenchmarks } from "./benchmarks/routing.js";
import { writingBenchmarks } from "./benchmarks/writings.js";
import { CostLedger, readLedger, summarizeCosts } from "./cost-ledger.js";
import { meteredDecisions, meteredGeneration } from "./metered.js";
import { priceFor } from "./pricing.js";
import { providerOf } from "./provider.js";
import { approvedPrices } from "./prices.js";
import { loadRealCases } from "./real-data/load.js";
import { cachedDecisions, cachedGeneration, ReplayCache } from "./replay-cache.js";
import { checkBudget, summarizeResults } from "./report.js";

/**
 * ベンチマークを走らせる（実 API を呼ぶので課金される。費用は bench-costs.jsonl に記録する）。
 *   pnpm bench --difficulty easy --split dev --config baseline --max-usd 0.5 [--trials 1] [--benchmark routing.fact-requests-work] [--origin 実データ]
 *   Azure OpenAI で: --provider azure --azure-endpoint https://<リソース名>.openai.azure.com [--azure-deployment gpt-6-luna]（鍵は LIVE_TODO_SECRET_LLM_AZURE_OPENAI_API_KEY）
 * heldout は段階の終わりの確認にだけ走らせる。heldout の失敗の中身は表示しない。
 */

const LEDGER = "bench-costs.jsonl";
const CACHE = "bench-cache.jsonl";
const REAL_CASES = "bench-data/routing-real.json";
const RESULTS_DIR = "bench-results";
const DEFAULT_BUDGET_USD = 10;

const Args = Schema.Struct({
  difficulty: Schema.optional(Schema.Literals(["easy", "medium", "hard"])),
  split: Schema.optional(Schema.Literals(["dev", "heldout"])),
  trials: Schema.optionalKey(Schema.NumberFromString),
  config: Schema.optionalKey(Schema.String),
  "max-usd": Schema.NumberFromString,
  benchmark: Schema.optional(Schema.String),
  /** 実データのケースのファイル（既定は bench-data/routing-real.json。匿名化する前のケースは別のファイルに置く。どちらもコミットしない） */
  "real-cases": Schema.optional(Schema.String),
  /** 実データ（匿名化したもの）か合成のケースだけを走らせる */
  origin: Schema.optional(Schema.Literals(["実データ", "合成"])),
  /** つなぎ先（既定は openai）。azure のときは --azure-endpoint と、デプロイメント名が gpt-6-luna でなければ --azure-deployment を渡す */
  provider: Schema.optional(Schema.Literals(["openai", "azure"])),
  "azure-endpoint": Schema.optional(Schema.String),
  "azure-deployment": Schema.optional(Schema.String),
  /** Decisions だけを Microsoft-Decision で呼ぶ（--provider azure のときだけ。デプロイメント名の既定は Decision-1.1） */
  decisions: Schema.optional(Schema.Literals(["microsoft-decision"])),
  "decisions-deployment": Schema.optional(Schema.String),
  concurrency: Schema.optionalKey(Schema.NumberFromString),
  "budget-usd": Schema.optionalKey(Schema.NumberFromString),
  "judge-bad": Schema.optionalKey(Schema.Literals(["true", "false"])),
  /** 書き物の推論の深さ（既定は none）。アプリの既定と違う設定を試すときだけ使う */
  "gen-reasoning": Schema.optionalKey(Schema.Literals(["none", "low", "medium"])),
  /** 書き物の temperature（既定は provider の既定）。アプリの既定と違う設定を試すときだけ使う */
  "gen-temperature": Schema.optionalKey(Schema.NumberFromString),
});

function parseFlags(argv: ReadonlyArray<string>): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const value = argv[i + 1];
    if (name?.startsWith("--") && value !== undefined) flags[name.slice(2)] = value;
  }
  return flags;
}

class BenchAbort extends Schema.TaggedError<BenchAbort>()("BenchAbort", { message: Schema.String }) {}

const program = Effect.gen(function* () {
  const args = yield* Schema.decodeUnknownEffect(Args)(parseFlags(process.argv.slice(2)));
  const config = args.config ?? "baseline";
  // 既定を 1 回にする理由: gpt-6-luna の Decisions は同じ入力に同じ確率を返し、試行を増やしても情報が増えなかったため（src/bench/README.md の記録）
  const trials = args.trials ?? 1;
  const filter = {
    ...(args.split === undefined ? {} : { split: args.split }),
    ...(args.difficulty === undefined ? {} : { difficulty: args.difficulty }),
    ...(args.origin === undefined ? {} : { origin: args.origin }),
  };
  const provider = providerOf(args);
  if (!provider.ok) return yield* new BenchAbort({ message: provider.message });
  const { model: MODEL_NAME, deployment, apiUrl, cacheModel } = provider.value;

  const real = yield* loadRealCases(args["real-cases"] ?? REAL_CASES);
  const benchmarks = [...routingBenchmarks({ real }), ...otherBenchmarks({ real })].filter((b) => args.benchmark === undefined || b.name === args.benchmark);
  // 書き物には実データのケースがないので、実データだけを走らせるときは書き物を走らせない
  const writings = args.origin === "実データ" ? [] : writingBenchmarks().filter((b) => args.benchmark === undefined || b.name === args.benchmark);
  const problems = [...benchmarks, ...writings].flatMap((b) => b.check().map((p) => `${b.name}: ${p}`));
  if (problems.length > 0) return yield* new BenchAbort({ message: `データの決まりに合わない:\n${problems.join("\n")}` });

  const decisionsProvider = provider.value.decisions;
  const price = yield* priceFor(approvedPrices, "Decisions", decisionsProvider.priceModel);
  const genPrice = yield* priceFor(approvedPrices, "Generation", MODEL_NAME);
  const estimate =
    benchmarks.reduce((sum, b) => sum + b.estimateUsd(trials, price, filter), 0) +
    writings.reduce((sum, b) => sum + b.estimateUsd(trials, { generation: genPrice, decisions: price }, filter), 0);
  console.log(`見積もり（上限）: $${estimate.toFixed(4)}（上限 $${args["max-usd"]}）`);
  if (estimate > args["max-usd"]) return yield* new BenchAbort({ message: "見積もりが上限を超えたので走らせない" });
  const spentUsd = (yield* readLedger(LEDGER)).reduce((sum, e) => sum + (e.usd ?? 0), 0);
  const budget = checkBudget({ spentUsd, estimateUsd: estimate, budgetUsd: args["budget-usd"] ?? DEFAULT_BUDGET_USD });
  console.log(`これまでの費用: ${"$"}${spentUsd.toFixed(4)}（全体の予算の残り ${"$"}${budget.remainingUsd.toFixed(4)}）`);
  if (!budget.ok) return yield* new BenchAbort({ message: "全体の予算を超えるので走らせない（--budget-usd で変えられる）" });

  const runId = `${config}-${DateTime.formatIso(yield* DateTime.now)}`;
  const apiKey = yield* (yield* SecretStore).require(provider.value.secret);
  const client = OpenAiClient.layer({ apiKey, ...(apiUrl === undefined ? {} : { apiUrl }) });
  const ledger = yield* CostLedger;
  const cache = yield* ReplayCache;
  const model = decisionsFromModel.pipe(
    Layer.provide(
      decisionsProvider.kind === "microsoft-decision"
        ? MicrosoftDecisionModel.layer({ endpoint: decisionsProvider.endpoint, deployment: decisionsProvider.deployment, apiKey })
        : OpenAiDecisionModel.layer({ model: deployment }).pipe(Layer.provide(client)),
    ),
    Layer.provide(FetchHttpClient.layer),
  );
  const shared = Layer.mergeAll(Layer.succeed(CostLedger, ledger), Layer.succeed(ReplayCache, cache));
  const decisionsFor = (trial: number) =>
    cachedDecisions({ runId, model: decisionsProvider.cacheModel, trial }).pipe(Layer.provide(meteredDecisions({ runId, model: decisionsProvider.cacheModel, price }).pipe(Layer.provide(model))), Layer.provide(shared));

  const genReasoning = args["gen-reasoning"] ?? "none";
  // 推論の設定が違えば答えも違うので、キャッシュのキーのモデル名に含める（既定の none はキーを変えない）
  const genTemperature = args["gen-temperature"];
  const genCacheModel = [cacheModel, genReasoning === "none" ? null : `reasoning:${genReasoning}`, genTemperature === undefined ? null : `temperature:${genTemperature}`].filter((s) => s !== null).join("+");
  const genModel = generationFromModel.pipe(
    // 推論を切る理由: 書き物は決まった形の短い文章で、考えた分の出力トークンにも料金がかかるため（アプリの判定と同じ）
    Layer.provide(OpenAiLanguageModel.model(deployment, { reasoning: { effort: genReasoning }, ...(genTemperature === undefined ? {} : { temperature: genTemperature }) })),
    Layer.provide(client),
    Layer.provide(FetchHttpClient.layer),
  );
  const generationFor = (trial: number) =>
    cachedGeneration({ runId, model: genCacheModel, trial }).pipe(Layer.provide(meteredGeneration({ runId, model: cacheModel, price: genPrice }).pipe(Layer.provide(genModel))), Layer.provide(shared));

  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(RESULTS_DIR, { recursive: true });
  const resultsPath = `${RESULTS_DIR}/${runId.replaceAll(":", "-")}.jsonl`;
  for (const benchmark of benchmarks) {
    const results = yield* benchmark.run({ config, trials, ...filter, concurrency: args.concurrency ?? 8, decisionsFor, generationFor });
    yield* fs.writeFileString(resultsPath, results.map((r) => `${JSON.stringify({ ...r, case: `${benchmark.name}/${r.case}` })}\n`).join(""), { flag: "a" });
    const summary = summarizeResults(results);
    console.log(`\n## ${benchmark.name}`);
    for (const g of summary.groups) {
      console.log(`  ${g.difficulty}/${g.split}: ${g.cases} 件 通過率 ${(g.passRate * 100).toFixed(1)}% 全試行で通過 ${g.allTrialsPassed}/${g.cases} 欠測 ${g.harnessFails}`);
    }
    for (const a of summary.adversarial) console.log(`  ${a.difficulty}/${a.split} adversarial: ${a.cases} 件中 ${a.broken} 件が破られた`);
    for (const f of summary.devFailures) {
      const c = benchmark.cases.find((x) => x.id === f.case);
      console.log(`  ✗ ${f.case}（正解: ${c?.expected}）→ ${f.outcomes.join(" / ")} ${JSON.stringify(f.probabilities)}`);
    }
  }
  for (const benchmark of writings) {
    const results = yield* benchmark.run({ config, trials, ...filter, concurrency: args.concurrency ?? 8, judgeBadOutputs: args["judge-bad"] === "true", generationFor, decisionsFor });
    yield* fs.writeFileString(resultsPath, results.map((r) => `${JSON.stringify({ ...r, case: `${benchmark.name}/${r.case}` })}\n`).join(""), { flag: "a" });
    const summary = summarizeResults(results);
    console.log(`\n## ${benchmark.name}${args["judge-bad"] === "true" ? "（採点役の検証: 間違った出力の見本を落とせたか）" : ""}`);
    for (const g of summary.groups) console.log(`  ${g.difficulty}/${g.split}: ${g.cases} 件 通過率 ${(g.passRate * 100).toFixed(1)}% 欠測 ${g.harnessFails}`);
    for (const a of summary.adversarial) console.log(`  ${a.difficulty}/${a.split} adversarial: ${a.cases} 件中 ${a.broken} 件が破られた`);
    for (const f of summary.devFailures) console.log(`  ✗ ${f.case} → ${f.outcomes.join(" / ")}`);
  }
  const costs = summarizeCosts((yield* readLedger(LEDGER)).filter((e) => e.runId === runId));
  console.log(`\n結果: ${resultsPath}`);
  for (const c of costs) {
    console.log(`費用: $${c.usd.toFixed(6)}（呼んだ ${c.calls} 回・キャッシュから ${c.cachedCalls}・概算 ${c.estimatedCalls}・費用不明 ${c.unpricedCalls}・届かなかった ${c.unreachableCalls}）`);
  }
}).pipe(
  Effect.catchTag("BenchAbort", (e) => Effect.sync(() => {
    console.error(e.message);
    process.exitCode = 1;
  })),
  Effect.provide(Layer.mergeAll(CostLedger.file(LEDGER), ReplayCache.file(CACHE), EnvSecretStore).pipe(Layer.provideMerge(NodeFileSystem.layer))),
);

NodeRuntime.runMain(program);
