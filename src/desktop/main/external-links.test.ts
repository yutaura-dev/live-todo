import { assert, describe, it } from "vitest";
import { isAllowedExternalUrl } from "./external-links.js";

describe("画面から既定のブラウザで開いてよいリンク", () => {
  it("GitHub のトークンを作るページは開く", () => {
    assert.isTrue(isAllowedExternalUrl("https://github.com/settings/personal-access-tokens/new"));
    assert.isTrue(isAllowedExternalUrl("https://github.com/settings/tokens/new"));
  });

  it("ほかのページ・https でないもの・よく似たホストは開かない", () => {
    assert.isFalse(isAllowedExternalUrl("https://github.com/acme/app"));
    assert.isFalse(isAllowedExternalUrl("http://github.com/settings/tokens/new"));
    assert.isFalse(isAllowedExternalUrl("https://github.com.evil.example/settings/tokens/new"));
    assert.isFalse(isAllowedExternalUrl("file:///etc/passwd"));
    assert.isFalse(isAllowedExternalUrl("not a url"));
  });
});
