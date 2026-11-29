import type { AiUse, Choice } from "../../../domain/ai-settings/ai-settings.js";

/**
 * 選べる AI 1 つ。キーはプロバイダごとに 1 つ預かる（同じプロバイダを選んだ使い道は、同じキーを使う）。
 * secret.name は SecretVault に預ける名前（開発用の上書きの環境変数 LIVE_TODO_SECRET_<名前> と同じ）。renderer には provider と預かっているかだけを渡す
 */
export type AiOption = { id: string; label: string; choice: Choice; secret: { name: string; provider: string } | null };

const OPENAI_KEY = { name: "LIVE_TODO_SECRET_LLM_OPENAI_API_KEY", provider: "OpenAI" };
const ANTHROPIC_KEY = { name: "LIVE_TODO_SECRET_LLM_ANTHROPIC_API_KEY", provider: "Anthropic" };

/** 会社の PC には、会社が許可したものだけを設定する（charter の前提と制約）。ここに足すのは、つなぐ実装があるものだけ */
export const AI_OPTIONS: Record<AiUse, ReadonlyArray<AiOption>> = {
  decisions: [{ id: "openai-decisions", label: "OpenAI Decisions（gpt-6-luna）", choice: { provider: "openai-decisions", model: "gpt-6-luna" }, secret: OPENAI_KEY }],
  generation: [
    { id: "claude-sonnet", label: "Claude Sonnet 5.5", choice: { provider: "anthropic", model: "claude-sonnet-5-5" }, secret: ANTHROPIC_KEY },
    { id: "claude-haiku", label: "Claude Haiku 5.5", choice: { provider: "anthropic", model: "claude-haiku-5-5" }, secret: ANTHROPIC_KEY },
    { id: "openai-gpt-mini", label: "OpenAI GPT-5 mini", choice: { provider: "openai", model: "gpt-5-mini" }, secret: OPENAI_KEY },
  ],
  agent: [{ id: "claude-code", label: "Claude Code", choice: { provider: "claude-code", model: null }, secret: null }],
};

export const optionOf = (use: AiUse, id: string) => AI_OPTIONS[use].find((option) => option.id === id);
export const optionFor = (use: AiUse, choice: Choice | null) =>
  choice === null ? undefined : AI_OPTIONS[use].find((option) => option.choice.provider === choice.provider && option.choice.model === choice.model);
