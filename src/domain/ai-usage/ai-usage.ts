import { DateTime, Schema } from "effect";
import { costOf, type PriceTable } from "../../llm/shared/pricing.js";
import type { Usage } from "../../llm/shared/record.js";

// specs/ai-usage.value.ts の AiUsage と、ai-settings.spec の判断表「1 行の費用をどう見せるか」「期間の合計の出し方」

const Count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

export const AiUsageUse = Schema.Literals(["Decisions", "Generation"]);
export type AiUsageUse = typeof AiUsageUse.Type;

export const AiUsage = Schema.Struct({
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  use: AiUsageUse,
  purpose: Schema.String,
  platform: Schema.String,
  model: Schema.String,
  calls: Count,
  uncountedCalls: Count,
  inputTokens: Count,
  outputTokens: Count,
  cacheReadTokens: Count,
  cacheWriteTokens: Count,
});
export type AiUsage = typeof AiUsage.Type;

export type Call = { readonly day: string; readonly use: AiUsageUse; readonly purpose: string; readonly platform: string; readonly model: string; readonly usage: Usage };

/** 1 行を見分ける鍵（日・使い道・用途・プラットフォーム・モデル） */
export const usageKey = (row: Pick<AiUsage, "day" | "use" | "purpose" | "platform" | "model">) => JSON.stringify([row.day, row.use, row.purpose, row.platform, row.model]);

/**
 * 1 回の呼び出しを行に足す。トークン数が分からなければ、数えられなかった回として数えるだけにする（0 トークンとして足すと、かからなかったように見えるため）。
 * キャッシュの内訳が片方でも分からなければ、その回のキャッシュは足さない（入力がキャッシュなしの単価で数えられ、少なく見積もらない）
 */
export function addCall(row: AiUsage | undefined, call: Call): AiUsage {
  const base: AiUsage = row ?? { day: call.day, use: call.use, purpose: call.purpose, platform: call.platform, model: call.model, calls: 0, uncountedCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = call.usage;
  if (inputTokens === null || outputTokens === null) return { ...base, calls: base.calls + 1, uncountedCalls: base.uncountedCalls + 1 };
  const cacheKnown = cacheReadTokens !== null && cacheWriteTokens !== null;
  return {
    ...base,
    calls: base.calls + 1,
    inputTokens: base.inputTokens + inputTokens,
    outputTokens: base.outputTokens + outputTokens,
    cacheReadTokens: base.cacheReadTokens + (cacheKnown ? cacheReadTokens : 0),
    cacheWriteTokens: base.cacheWriteTokens + (cacheKnown ? cacheWriteTokens : 0),
  };
}

export const AiCostPeriod = Schema.Literals(["今日", "過去 7 日", "今月", "先月"]);
export type AiCostPeriod = typeof AiCostPeriod.Type;

const dayOf = (day: string) => DateTime.makeUnsafe(`${day}T00:00:00Z`);
const formatDay = (date: DateTime.Utc) => DateTime.formatIsoDateUtc(date);

/** 期間の始めと終わりの日（どちらも含む）。today はこの Mac の暦の日 */
export function periodRange(period: AiCostPeriod, today: string): { from: string; to: string } {
  const now = dayOf(today);
  const monthStart = DateTime.startOf(now, "month");
  switch (period) {
    case "今日":
      return { from: today, to: today };
    case "過去 7 日":
      return { from: formatDay(DateTime.subtract(now, { days: 6 })), to: today };
    case "今月":
      return { from: formatDay(monthStart), to: today };
    case "先月":
      return { from: formatDay(DateTime.subtract(monthStart, { months: 1 })), to: formatDay(DateTime.subtract(monthStart, { days: 1 })) };
  }
}

/** 行を捨てる境目（この日より前の行を捨てる。先月・今月を見比べるのに足りる長さ） */
export const KEEP_DAYS = 400;
export const oldestKeptDay = (today: string) => formatDay(DateTime.subtract(dayOf(today), { days: KEEP_DAYS - 1 }));

export type CostRow = Omit<AiUsage, "day"> & {
  /** 単価表にないモデルなら null（0 にしない） */
  readonly usd: number | null;
};
export type UseCost = { readonly use: AiUsageUse; readonly calls: number; readonly usd: number; readonly excludesUnpriced: boolean; readonly rows: ReadonlyArray<CostRow> };
export type CostSummary = { readonly from: string; readonly to: string; readonly totalUsd: number; readonly excludesUnpriced: boolean; readonly uses: ReadonlyArray<UseCost> };

const USES: ReadonlyArray<AiUsageUse> = ["Decisions", "Generation"];

/** 期間の行を、使い道 → 用途・モデルの行にまとめ、単価表で金額を出す（日をまたいだ同じ用途・モデルは 1 行にする） */
export function summarizeCosts(rows: ReadonlyArray<AiUsage>, range: { from: string; to: string }, prices: PriceTable): CostSummary {
  const merged = new Map<string, Omit<AiUsage, "day">>();
  for (const row of rows) {
    if (row.day < range.from || row.day > range.to) continue;
    const { day: _day, ...rest } = row;
    const key = usageKey({ ...row, day: "" });
    const current = merged.get(key);
    merged.set(
      key,
      current === undefined
        ? rest
        : {
            ...current,
            calls: current.calls + row.calls,
            uncountedCalls: current.uncountedCalls + row.uncountedCalls,
            inputTokens: current.inputTokens + row.inputTokens,
            outputTokens: current.outputTokens + row.outputTokens,
            cacheReadTokens: current.cacheReadTokens + row.cacheReadTokens,
            cacheWriteTokens: current.cacheWriteTokens + row.cacheWriteTokens,
          },
    );
  }
  const priced: Array<CostRow> = [...merged.values()].map((row) => {
    const price = prices[row.use][row.model];
    // 行のトークン数は数えられた回だけの合計なので、そのまま数えれば「数えた回の金額」になる
    const usd = price === undefined ? null : costOf({ inputTokens: row.inputTokens, outputTokens: row.outputTokens, cacheReadTokens: row.cacheReadTokens, cacheWriteTokens: row.cacheWriteTokens }, price).usd;
    return { ...row, usd };
  });
  const uses = USES.map((use): UseCost => {
    const own = priced.filter((row) => row.use === use).sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
    return {
      use,
      calls: own.reduce((sum, row) => sum + row.calls, 0),
      usd: own.reduce((sum, row) => sum + (row.usd ?? 0), 0),
      excludesUnpriced: own.some((row) => row.usd === null),
      rows: own,
    };
  });
  return { ...range, totalUsd: uses.reduce((sum, use) => sum + use.usd, 0), excludesUnpriced: uses.some((use) => use.excludesUnpriced), uses };
}
