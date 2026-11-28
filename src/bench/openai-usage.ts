import { Context, DateTime, Effect, Layer, Option, type Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { CostEntry } from "./cost-ledger.js";
import type { Price } from "./pricing.js";

// OpenAI の使用量の API（admin キーで読む）。2026-11-28 に GET /v1/organization/usage/decisions を読んで確かめた形のうち、費用に要る項目だけを持つ

export const UsageResult = Schema.Struct({
  input_tokens: Schema.Number,
  input_cached_tokens: Schema.Number,
  input_cache_write_30m_tokens: Schema.Number,
  input_cache_write_12h_tokens: Schema.Number,
  output_tokens: Schema.Number,
  num_model_requests: Schema.Number,
});
export type UsageResult = typeof UsageResult.Type;

export const UsageBucket = Schema.Struct({ start_time: Schema.Number, end_time: Schema.Number, results: Schema.Array(UsageResult) });
export type UsageBucket = typeof UsageBucket.Type;

const UsagePage = Schema.Struct({ data: Schema.Array(UsageBucket), has_more: Schema.Boolean, next_page: Schema.optional(Schema.NullOr(Schema.String)) });
type UsagePage = typeof UsagePage.Type;
const decodePage = Schema.decodeUnknownOption(UsagePage);

export class OpenAiUsageError extends Schema.TaggedError<OpenAiUsageError>()("OpenAiUsageError", {
  /** 状態コード（届かなかったときは null） */
  status: Schema.NullOr(Schema.Number),
  description: Schema.String,
}) {}

const PER_TOKENS = 1_000_000;

/**
 * 使用量の 1 行の費用。input_uncached_tokens を使わず合計から引く理由: uncached にキャッシュへの書き込みが含まれるかが
 * 文書から読み取れず、書き込みを二重に数えるおそれがあるため。
 */
export function usageCostUsd(result: UsageResult, price: Price): number {
  const writes = result.input_cache_write_30m_tokens + result.input_cache_write_12h_tokens;
  const plain = result.input_tokens - result.input_cached_tokens - writes;
  const input =
    plain * price.inputUsdPerMTok +
    result.input_cached_tokens * price.cachedInputUsdPerMTok +
    result.input_cache_write_30m_tokens * price.cacheWrite30mUsdPerMTok +
    result.input_cache_write_12h_tokens * price.cacheWrite12hUsdPerMTok;
  return (input + result.output_tokens * price.outputUsdPerMTok) / PER_TOKENS;
}

const USAGE_URL = "https://api.openai.com/v1/organization/usage/decisions";

/** OpenAI の使用量（日ごと）。startTime・endTime は UNIX 秒 */
export class OpenAiUsage extends Context.Service<
  OpenAiUsage,
  { decisions(range: { startTime: number; endTime: number }): Effect.Effect<ReadonlyArray<UsageBucket>, OpenAiUsageError> }
>()("live-todo/bench/OpenAiUsage") {
  static readonly layer = (adminKey: Redacted.Redacted) =>
    Layer.effect(
      OpenAiUsage,
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        const readPage = (range: { startTime: number; endTime: number }, page: string | null): Effect.Effect<UsagePage, OpenAiUsageError> =>
          Effect.gen(function* () {
            const params: Record<string, string> = { start_time: String(range.startTime), end_time: String(range.endTime), bucket_width: "1d" };
            if (page !== null) params.page = page;
            const request = HttpClientRequest.get(USAGE_URL).pipe(
              HttpClientRequest.setUrlParams(params),
              HttpClientRequest.bearerToken(adminKey),
              HttpClientRequest.acceptJson,
            );
            // 失敗をリクエストごと持ち越さない理由: エラーにリクエストを残すと、admin キーがログに出るおそれがあるため
            const response = yield* client
              .execute(request)
              .pipe(Effect.mapError(() => new OpenAiUsageError({ status: null, description: "OpenAI の使用量の API に接続できなかった" })));
            const body = yield* response.json.pipe(Effect.orElseSucceed(() => undefined));
            if (response.status < 200 || response.status >= 300) {
              return yield* new OpenAiUsageError({ status: response.status, description: `HTTP ${response.status}` });
            }
            return yield* Option.match(decodePage(body), {
              onNone: () => Effect.fail(new OpenAiUsageError({ status: response.status, description: "使用量の応答が読めない形だった" })),
              onSome: Effect.succeed,
            });
          });
        const decisions = Effect.fnUntraced(function* (range: { startTime: number; endTime: number }) {
          const buckets: UsageBucket[] = [];
          let page: string | null = null;
          do {
            const read: UsagePage = yield* readPage(range, page);
            buckets.push(...read.data);
            page = read.has_more ? (read.next_page ?? null) : null;
          } while (page !== null);
          return buckets;
        });
        return OpenAiUsage.of({ decisions });
      }),
    );
}

export type DecisionsReconciliation = {
  /** UTC の日（YYYY-MM-DD） */
  readonly day: string;
  readonly ledgerCalls: number;
  /** 台帳の費用の合計（キャッシュの書き込みを含まない概算） */
  readonly ledgerUsd: number;
  /** OpenAI の側の数（同じ組織のベンチマーク以外の利用も含む） */
  readonly openAiRequests: number;
  readonly openAiUsd: number;
};

const dayOfEpochSeconds = (seconds: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(seconds * 1000));
const dayOfIso = (iso: string) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(iso));

/** 台帳の Decisions の呼び出しと、OpenAI の Decisions の使用量を、UTC の日ごとに並べる（日の順） */
export function reconcileDecisions(entries: ReadonlyArray<CostEntry>, buckets: ReadonlyArray<UsageBucket>, price: Price): ReadonlyArray<DecisionsReconciliation> {
  const rows = new Map<string, { ledgerCalls: number; ledgerUsd: number; openAiRequests: number; openAiUsd: number }>();
  const rowOf = (day: string) => {
    const row = rows.get(day) ?? { ledgerCalls: 0, ledgerUsd: 0, openAiRequests: 0, openAiUsd: 0 };
    rows.set(day, row);
    return row;
  };
  for (const entry of entries) {
    if (entry.role !== "Decisions") continue;
    const row = rowOf(dayOfIso(entry.at));
    row.ledgerCalls += 1;
    row.ledgerUsd += entry.usd ?? 0;
  }
  for (const bucket of buckets) {
    const row = rowOf(dayOfEpochSeconds(bucket.start_time));
    for (const result of bucket.results) {
      row.openAiRequests += result.num_model_requests;
      row.openAiUsd += usageCostUsd(result, price);
    }
  }
  return [...rows].sort(([a], [b]) => a.localeCompare(b)).map(([day, row]) => ({ day, ...row }));
}
