import { assert, describe, it } from "@effect/vitest";
import { providerOf } from "./provider.js";

describe("providerOf（ベンチマークで呼ぶ AI のつなぎ先）", () => {
  it("既定は OpenAI で、OpenAI の鍵を使う", () => {
    assert.deepStrictEqual(providerOf({}), { ok: true, value: { secret: "llm.openai.api_key", apiUrl: undefined, model: "gpt-6-luna", deployment: "gpt-6-luna", cacheModel: "gpt-6-luna", decisions: { kind: "same", priceModel: "gpt-6-luna", cacheModel: "gpt-6-luna" } } });
  });

  it("Azure OpenAI は、エンドポイントの /openai/v1 に、Azure の鍵とデプロイメント名で呼び、キャッシュを OpenAI と分ける", () => {
    assert.deepStrictEqual(providerOf({ provider: "azure", "azure-endpoint": "https://example-res.openai.azure.com", "azure-deployment": "luna-dev" }), {
      ok: true,
      value: { secret: "llm.azure_openai.api_key", apiUrl: "https://example-res.openai.azure.com/openai/v1", model: "gpt-6-luna", deployment: "luna-dev", cacheModel: "azure:luna-dev", decisions: { kind: "same", priceModel: "gpt-6-luna", cacheModel: "azure:luna-dev" } },
    });
  });

  it("Azure のホストでないエンドポイントには鍵を送らない（つなぎ先にしない）", () => {
    assert.isFalse(providerOf({ provider: "azure", "azure-endpoint": "https://evil.example.com" }).ok);
    assert.isFalse(providerOf({ provider: "azure" }).ok);
  });
});

describe("providerOf の Decisions（Microsoft-Decision）", () => {
  it("--decisions microsoft-decision なら、Decisions だけを同じ Azure のリソースの Microsoft-Decision で呼び、単価とキャッシュはデプロイメント名で分ける", () => {
    const provider = providerOf({ provider: "azure", "azure-endpoint": "https://example-res.openai.azure.com", decisions: "microsoft-decision" });
    assert.deepStrictEqual(provider.ok ? provider.value.decisions : null, { kind: "microsoft-decision", endpoint: "https://example-res.openai.azure.com", deployment: "Decision-1.1", priceModel: "Decision-1.1", cacheModel: "microsoft-decision:Decision-1.1" });
  });

  it("Microsoft-Decision は Azure のときだけ使える", () => {
    assert.isFalse(providerOf({ decisions: "microsoft-decision" }).ok);
  });

  it("指定しなければ、Decisions も書き物と同じモデルで呼ぶ", () => {
    const provider = providerOf({});
    assert.deepStrictEqual(provider.ok ? provider.value.decisions : null, { kind: "same", priceModel: "gpt-6-luna", cacheModel: "gpt-6-luna" });
  });
});
