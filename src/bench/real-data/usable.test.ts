import { assert, describe, it } from "@effect/vitest";
import { usableForBenchmark } from "./usable.js";

const item = (overrides: Partial<Parameters<typeof usableForBenchmark>[0]> = {}) => ({
  source: "github:personal",
  externalId: "acme/app#1",
  url: "https://github.com/YutaUra/dotfiles/pull/1",
  title: "chore: update flake",
  author: "renovate[bot]",
  texts: ["本文"],
  ...overrides,
});

describe("ベンチマークに使ってよい実データ", () => {
  it("個人のリポジトリの PR は使う", () => {
    assert.isTrue(usableForBenchmark(item()));
  });

  it("irodas のデータは使う", () => {
    assert.isTrue(usableForBenchmark(item({ source: "notion:irodas:inbox", url: "https://www.notion.so/irodas/page", externalId: "page-1" })));
  });

  it("quipper の組織のリポジトリのものは使わない", () => {
    assert.isFalse(usableForBenchmark(item({ url: "https://github.com/quipper/monorepo/pull/123", externalId: "quipper/monorepo#123" })));
  });

  it("URL が個人のものでも、本文に quipper が出てくるものは使わない（会社の issue へのリンクなど）", () => {
    assert.isFalse(usableForBenchmark(item({ texts: ["関連: https://github.com/quipper/monorepo/issues/1"] })));
  });

  it("送り主・題名に quipper が出てくるものも使わない（会社のメール・通知など）", () => {
    assert.isFalse(usableForBenchmark(item({ source: "gmail:mail:threads", author: "someone@quipper.com" })));
    assert.isFalse(usableForBenchmark(item({ title: "[Quipper] 週次のお知らせ" })));
  });
});
