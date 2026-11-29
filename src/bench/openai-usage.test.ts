import { assert, describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { CostEntry } from "./cost-ledger.js";
import { OpenAiUsage, reconcileDecisions, type UsageBucket, usageCostUsd } from "./openai-usage.js";

const decisionsPrice = { inputUsdPerMTok: 0.1, cachedInputUsdPerMTok: 0.01, cacheWrite30mUsdPerMTok: 0.125, cacheWrite12hUsdPerMTok: 0.25, outputUsdPerMTok: 0 };

// 2026-11-28 に GET /v1/organization/usage/decisions で返った形（数値はテスト用に置き換えた）
const result = (overrides: Record<string, number> = {}) => ({
  object: "organization.usage.decisions.result",
  input_tokens: 10000,
  input_uncached_tokens: 6000,
  input_cached_tokens: 4000,
  input_cache_write_tokens: 2000,
  input_cache_write_30m_tokens: 1000,
  input_cache_write_12h_tokens: 1000,
  output_tokens: 50,
  num_model_requests: 3,
  model: null,
  project_id: null,
  api_key_id: null,
  ...overrides,
});

const DAY = 86_400;
const NOV_27 = 1_795_737_600; // 2026-11-27T00:00:00Z
const bucket = (start: number, results: ReadonlyArray<ReturnType<typeof result>>) => ({ object: "bucket", start_time: start, end_time: start + DAY, results });

describe("OpenAI の使用量から費用を出す", () => {
  it("キャッシュに当たった入力・30 分と 12 時間の書き込み・それ以外の入力・出力を、それぞれの単価で数える", () => {
    // それ以外 4000 × 0.1 + 当たった 4000 × 0.01 + 30 分 1000 × 0.125 + 12 時間 1000 × 0.25 + 出力 0 = 815（100 万トークンあたり）
    assert.closeTo(usageCostUsd(result(), decisionsPrice), 0.000815, 1e-12);
  });
});

type Recorded = { url: string; authorization: string | undefined };

const respondWith = (pages: ReadonlyArray<{ status: number; body: unknown }>) => {
  const requests: Recorded[] = [];
  const http = HttpClient.make((request, url) => {
    requests.push({ url: url.toString(), authorization: request.headers["authorization"] });
    const page = pages[requests.length - 1] ?? { status: 500, body: {} };
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(JSON.stringify(page.body), { status: page.status, headers: { "content-type": "application/json" } })));
  });
  return { http, requests };
};

const fetchDecisions = (http: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    return yield* (yield* OpenAiUsage).decisions({ startTime: NOV_27, endTime: NOV_27 + 2 * DAY });
  }).pipe(Effect.provide(OpenAiUsage.layer(Redacted.make("sk-admin-test"))), Effect.provideService(HttpClient.HttpClient, http));

describe("OpenAI の使用量を読む", () => {
  it.effect("期間の日ごとの使用量を、ページをたどってすべて読む", () => {
    const fake = respondWith([
      { status: 200, body: { object: "page", data: [bucket(NOV_27, [result()])], has_more: true, next_page: "page_2" } },
      { status: 200, body: { object: "page", data: [bucket(NOV_27 + DAY, [])], has_more: false, next_page: null } },
    ]);
    return Effect.gen(function* () {
      const buckets = yield* fetchDecisions(fake.http);

      assert.deepStrictEqual(buckets.map((b) => [b.start_time, b.results.length]), [[NOV_27, 1], [NOV_27 + DAY, 0]]);
      const [first, second] = fake.requests.map((r) => new URL(r.url));
      assert.strictEqual(first?.pathname, "/v1/organization/usage/decisions");
      assert.deepStrictEqual([first?.searchParams.get("start_time"), first?.searchParams.get("end_time"), first?.searchParams.get("bucket_width")], [String(NOV_27), String(NOV_27 + 2 * DAY), "1d"]);
      assert.strictEqual(second?.searchParams.get("page"), "page_2");
      assert.strictEqual(fake.requests[0]?.authorization, "Bearer sk-admin-test");
    });
  });

  it.effect("200 以外が返ったら OpenAiUsageError にする（状態コードを持つ）", () => {
    const fake = respondWith([{ status: 401, body: { error: { message: "invalid key" } } }]);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(fetchDecisions(fake.http));

      assert.deepStrictEqual({ tag: error._tag, status: error.status }, { tag: "OpenAiUsageError", status: 401 });
    });
  });

  it.effect("読めない形が返ったら OpenAiUsageError にする（0 件として扱わない）", () => {
    const fake = respondWith([{ status: 200, body: { object: "page", data: [{ start_time: "x" }] } }]);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(fetchDecisions(fake.http));

      assert.deepStrictEqual({ tag: error._tag, status: error.status }, { tag: "OpenAiUsageError", status: 200 });
    });
  });
});

const entry = (at: string, usd: number | null, overrides: Partial<CostEntry> = {}): CostEntry => ({
  at,
  runId: "run-1",
  role: "Decisions",
  purpose: "routing.fact-belongs-to-task",
  version: 1,
  model: "gpt-6-luna",
  modelId: null,
  outcome: "届いた",
  usage: { inputTokens: 1000, outputTokens: 2, cacheReadTokens: null, cacheWriteTokens: null },
  usd,
  basis: "キャッシュの内訳なし",
  ...overrides,
});

describe("台帳と OpenAI の使用量を日ごとに並べる", () => {
  it("UTC の日ごとに、台帳の呼んだ回数・費用と、OpenAI のリクエスト数・費用を並べる（OpenAI の側はベンチマーク以外も含む）", () => {
    const buckets: ReadonlyArray<UsageBucket> = [bucket(NOV_27, [result(), result({ num_model_requests: 2 })]), bucket(NOV_27 + DAY, [])];
    const rows = reconcileDecisions(
      [
        entry("2026-11-27T10:00:00.000Z", 0.0001),
        entry("2026-11-27T23:59:59.000Z", 0.0002),
        entry("2026-11-27T12:00:00.000Z", 0.5, { role: "Generation" }),
        entry("2026-11-29T01:00:00.000Z", null),
      ],
      buckets,
      decisionsPrice,
    );

    assert.deepStrictEqual(
      rows.map((row) => ({ ...row, ledgerUsd: Math.round(row.ledgerUsd * 1e7) / 1e7, openAiUsd: Math.round(row.openAiUsd * 1e7) / 1e7 })),
      [
        { day: "2026-11-27", ledgerCalls: 2, ledgerUsd: 0.0003, openAiRequests: 5, openAiUsd: 0.00163 },
        { day: "2026-11-28", ledgerCalls: 0, ledgerUsd: 0, openAiRequests: 0, openAiUsd: 0 },
        { day: "2026-11-29", ledgerCalls: 1, ledgerUsd: 0, openAiRequests: 0, openAiUsd: 0 },
      ],
    );
  });
});
