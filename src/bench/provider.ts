/**
 * ベンチマークで呼ぶ AI のつなぎ先。OpenAI か Azure OpenAI（アプリの AI 設定で選べるのと同じ）。
 * 単価は model（gpt-6-luna）で引き、Azure はデプロイメント名で呼ぶ。キャッシュのキーは Azure と OpenAI で分ける（同じモデルでも別の場所の答えを混ぜないため）。
 * Decisions だけを、同じ Azure のリソースの Microsoft-Decision で呼べる（アプリの Decisions がそれで動いていて、アプリと同じ答えで測るため）
 */
export type DecisionsProvider =
  | { readonly kind: "same"; readonly priceModel: string; readonly cacheModel: string }
  | { readonly kind: "microsoft-decision"; readonly endpoint: string; readonly deployment: string; readonly priceModel: string; readonly cacheModel: string };

export type Provider = {
  /** SecretStore の鍵の名前（環境変数 LIVE_TODO_SECRET_<名前>） */
  readonly secret: string;
  /** OpenAI の API の URL（OpenAI のときは既定のまま undefined） */
  readonly apiUrl: string | undefined;
  readonly model: string;
  readonly deployment: string;
  readonly cacheModel: string;
  readonly decisions: DecisionsProvider;
};

const MODEL = "gpt-6-luna";
const MICROSOFT_DECISION_DEPLOYMENT = "Decision-1.1";
// API キーを送る先なので、Azure のホストだけを受け付ける（アプリの AI 設定と同じ決まり。src/desktop/main/ai/catalog.ts）
const AZURE_ENDPOINT = /^https:\/\/[a-z0-9][a-z0-9-]*\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/;

type Flags = {
  readonly provider?: string | undefined;
  readonly "azure-endpoint"?: string | undefined;
  readonly "azure-deployment"?: string | undefined;
  readonly decisions?: string | undefined;
  readonly "decisions-deployment"?: string | undefined;
};

export function providerOf(flags: Flags): { ok: true; value: Provider } | { ok: false; message: string } {
  if (flags.decisions !== undefined && flags.decisions !== "microsoft-decision") return { ok: false, message: `Decisions のつなぎ先は microsoft-decision だけ: ${flags.decisions}` };
  if (flags.provider === undefined || flags.provider === "openai") {
    if (flags.decisions !== undefined) return { ok: false, message: "Microsoft-Decision は --provider azure のときだけ使える（同じ Azure のリソースとキーで呼ぶため）" };
    return { ok: true, value: { secret: "llm.openai.api_key", apiUrl: undefined, model: MODEL, deployment: MODEL, cacheModel: MODEL, decisions: { kind: "same", priceModel: MODEL, cacheModel: MODEL } } };
  }
  if (flags.provider !== "azure") return { ok: false, message: `つなぎ先は openai か azure: ${flags.provider}` };
  const endpoint = flags["azure-endpoint"];
  if (endpoint === undefined || !AZURE_ENDPOINT.test(endpoint)) return { ok: false, message: "--azure-endpoint に Azure のエンドポイント（https://<リソース名>.openai.azure.com など）を渡してください" };
  const deployment = flags["azure-deployment"] ?? MODEL;
  const cacheModel = `azure:${deployment}`;
  const decisionsDeployment = flags["decisions-deployment"] ?? MICROSOFT_DECISION_DEPLOYMENT;
  const decisions: DecisionsProvider =
    flags.decisions === "microsoft-decision"
      ? { kind: "microsoft-decision", endpoint, deployment: decisionsDeployment, priceModel: decisionsDeployment, cacheModel: `microsoft-decision:${decisionsDeployment}` }
      : { kind: "same", priceModel: MODEL, cacheModel };
  return { ok: true, value: { secret: "llm.azure_openai.api_key", apiUrl: `${endpoint}/openai/v1`, model: MODEL, deployment, cacheModel, decisions } };
}
