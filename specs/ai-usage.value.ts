/**
 * AI の使用量の記録（設定の画面で、AI にかかった費用の概算と内訳として並べる 1 行）。
 * Decisions と Generation を呼ぶたびに、その日（この Mac の暦の日）・使い道・用途（問い・書き物の ID）・プラットフォーム・モデルの行に、回数とトークン数を足していく。
 * Agent（Claude Code）は数えない（アプリが API を呼ぶのではなく、claude コマンドのログインで動くため。費用はそちらで見る）。
 * 呼ぶたびに 1 行足さない理由: 振り分けで日に数千回呼ぶので、行を増やさず集計で持つ（画面で見せるのも集計だけ）。
 * 届かなかった呼び出し（認証・上限・通信）は数えない（provider が課金しないため）。形に合わず書き直させた Generation は、2 回分のトークンを 1 回に足す。
 * 金額は持たない（見せるときに、そのときの単価表で数える）。単価を直したら、前の日の分も直した単価で数え直されるが、概算なのでそれでよい。
 * 400 日より前の行は捨てる（先月・今月を見比べるのに足りる長さ）。見せるためだけのもので、AI を呼ぶか・どれを呼ぶかを変えない。入力・出力の中身は持たない（本文を残さない）。
 */
export type AiUsage = {
  /** 呼んだ日（この Mac の暦の日。YYYY-MM-DD） */
  day: string;
  /** 使い道（Agent は数えない） */
  use: "Decisions" | "Generation";
  /** 用途（問い・書き物の ID。routing.fact-belongs-to-task など） */
  purpose: string;
  /** プラットフォーム（AI 設定で選んだもの。openai-decisions・anthropic など） */
  platform: string;
  /** モデル（AI 設定で選んだ・入れた名前。Azure ではデプロイメント名） */
  model: string;
  /** 呼んだ回数（届いたものだけ） */
  calls: number;
  /** そのうち、provider がトークン数を返さず数えられなかった回数（費用に入らない） */
  uncountedCalls: number;
  /** 入力のトークン数（キャッシュを読んだ・書いた分も含めた合計） */
  inputTokens: number;
  outputTokens: number;
  /** キャッシュを読んだ・書いたトークン数（provider が分けて返したときだけ足す。返さなければ、その回の入力はキャッシュなしとして数える） */
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export const invariants = {
  "日がある": (usage: AiUsage) => /^\d{4}-\d{2}-\d{2}$/.test(usage.day),
  "数は 0 以上の整数": (usage: AiUsage) =>
    [usage.calls, usage.uncountedCalls, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].every((n) => Number.isInteger(n) && n >= 0),
  "1 回以上呼んだ行だけがある": (usage: AiUsage) => usage.calls >= 1,
  "数えられなかった回数は、呼んだ回数を超えない": (usage: AiUsage) => usage.uncountedCalls <= usage.calls,
  "キャッシュの分は、入力の合計を超えない": (usage: AiUsage) => usage.cacheReadTokens + usage.cacheWriteTokens <= usage.inputTokens,
};

export const examples = {
  valid: {
    振り分けの判定: { day: "2026-12-01", use: "Decisions", purpose: "routing.fact-belongs-to-task", platform: "openai-decisions", model: "gpt-6-luna", calls: 1840, uncountedCalls: 0, inputTokens: 2_210_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    計画を書く: { day: "2026-12-01", use: "Generation", purpose: "plan.draft", platform: "anthropic", model: "claude-sonnet-5-5", calls: 42, uncountedCalls: 0, inputTokens: 180_000, outputTokens: 61_000, cacheReadTokens: 90_000, cacheWriteTokens: 12_000 },
    数えられない回がある: { day: "2026-12-01", use: "Generation", purpose: "task.draft", platform: "azure-openai", model: "my-deploy", calls: 3, uncountedCalls: 1, inputTokens: 4_000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0 },
  },
  invalid: {
    日がない: { day: "", use: "Decisions", purpose: "priority.level", platform: "openai-decisions", model: "gpt-6-luna", calls: 1, uncountedCalls: 0, inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    呼んでいない: { day: "2026-12-01", use: "Decisions", purpose: "priority.level", platform: "openai-decisions", model: "gpt-6-luna", calls: 0, uncountedCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    数えられない回が多すぎる: { day: "2026-12-01", use: "Generation", purpose: "task.draft", platform: "anthropic", model: "claude-sonnet-5-5", calls: 1, uncountedCalls: 2, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    キャッシュが入力より多い: { day: "2026-12-01", use: "Generation", purpose: "plan.draft", platform: "anthropic", model: "claude-sonnet-5-5", calls: 1, uncountedCalls: 0, inputTokens: 100, outputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 20 },
    トークン数が整数でない: { day: "2026-12-01", use: "Decisions", purpose: "priority.level", platform: "openai-decisions", model: "gpt-6-luna", calls: 1, uncountedCalls: 0, inputTokens: 1.5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  },
} satisfies { valid: Record<string, AiUsage>; invalid: Record<string, AiUsage> };

