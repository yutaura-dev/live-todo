import type { AiUse } from "../../../domain/ai-settings/ai-settings.js";

/**
 * つなぎ先ごとの認証情報。同じつなぎ先のプラットフォームどうしで使い回す（Azure OpenAI と Microsoft-Decision は同じ Azure のリソース・キー）。
 * secret は SecretVault に預ける名前（開発用の上書きの環境変数 LIVE_TODO_SECRET_<名前> と同じ）。renderer には label と預かっているかだけを渡す
 */
export type Credential = { id: "openai" | "anthropic" | "azure"; label: string; secret: string; endpoint: boolean };

/** 選べるプラットフォーム 1 つ。model が null のもの（Agent）はモデルを選ばない */
export type Platform = {
  id: string;
  label: string;
  credential: Credential | null;
  model: { label: "モデル" | "デプロイメント名"; candidates: ReadonlyArray<string> } | null;
};

const OPENAI: Credential = { id: "openai", label: "OpenAI", secret: "LIVE_TODO_SECRET_LLM_OPENAI_API_KEY", endpoint: false };
const ANTHROPIC: Credential = { id: "anthropic", label: "Anthropic", secret: "LIVE_TODO_SECRET_LLM_ANTHROPIC_API_KEY", endpoint: false };
const AZURE: Credential = { id: "azure", label: "Azure", secret: "LIVE_TODO_SECRET_LLM_AZURE_OPENAI_API_KEY", endpoint: true };

/**
 * 会社の PC には、会社が許可したものだけを設定する（charter の前提と制約）。ここに足すのは、つなぐ実装があるものだけ。
 * id は保存した設定に残るので変えない（OpenAI の Decisions が openai-decisions なのは、プラットフォームとモデルを分ける前からの名前のため）
 */
export const AI_PLATFORMS: Record<AiUse, ReadonlyArray<Platform>> = {
  decisions: [
    { id: "openai-decisions", label: "OpenAI", credential: OPENAI, model: { label: "モデル", candidates: ["gpt-6-luna"] } },
    // Azure の手順書の例がモデル名と同じデプロイメント名なので、同じ名前を候補にする
    { id: "azure-openai", label: "Azure OpenAI", credential: AZURE, model: { label: "デプロイメント名", candidates: ["gpt-6-luna"] } },
    // Foundry で deploy したときの既定のデプロイメント名
    { id: "microsoft-decision", label: "Microsoft-Decision（Microsoft Foundry）", credential: AZURE, model: { label: "デプロイメント名", candidates: ["Decision-1.1"] } },
  ],
  generation: [
    { id: "anthropic", label: "Anthropic", credential: ANTHROPIC, model: { label: "モデル", candidates: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"] } },
    { id: "openai", label: "OpenAI", credential: OPENAI, model: { label: "モデル", candidates: ["gpt-5-mini"] } },
    { id: "azure-openai", label: "Azure OpenAI", credential: AZURE, model: { label: "デプロイメント名", candidates: [] } },
  ],
  agent: [{ id: "claude-code", label: "Claude Code", credential: null, model: null }],
};

export const platformOf = (use: AiUse, id: string) => AI_PLATFORMS[use].find((platform) => platform.id === id);

// API キーを送る先なので、Azure のホストだけを受け付ける（パスは付けず、API のパスはつなぐ側で足す）
const AZURE_ENDPOINT = /^https:\/\/[a-z0-9][a-z0-9-]*\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/;
export const isAzureEndpoint = (endpoint: string) => AZURE_ENDPOINT.test(endpoint);
/** 画面で入れたエンドポイントの前後の空白と、末尾の / を落とす（ポータルからの貼り付けに付いてくるため） */
export const normalizeEndpoint = (endpoint: string) => endpoint.trim().replace(/\/+$/, "");

export const AZURE_ENDPOINT_MISSING = "Azure のエンドポイントを入れてください";
export const AZURE_ENDPOINT_INVALID = "Azure のエンドポイント（https://<リソース名>.openai.azure.com など）を入れてください";
