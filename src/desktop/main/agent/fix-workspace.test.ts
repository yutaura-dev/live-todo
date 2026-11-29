import { assert, describe, it } from "@effect/vitest";
import { filesOfDiff, hasBinaryChange, isSafeTaskId } from "./fix-workspace.js";

describe("直す作業の作業場所", () => {
  it("差分から、変えたファイルの一覧を読む（名前を変えたものは新しい名前で）", () => {
    const diff = ["diff --git a/src/a.ts b/src/a.ts", "index 1..2 100644", "+x", "diff --git a/old.md b/docs/new.md", "similarity index 90%"].join("\n");
    assert.deepStrictEqual(filesOfDiff(diff), ["src/a.ts", "docs/new.md"]);
  });

  it("バイナリのファイルを変えた差分は見分ける（読んだものを埋め込んで持ち出させないため、commit しない）", () => {
    assert.isTrue(hasBinaryChange("diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ"));
    assert.isTrue(hasBinaryChange("diff --git a/x b/x\nGIT binary patch\nliteral 10"));
    assert.isFalse(hasBinaryChange("diff --git a/a.ts b/a.ts\n+const binary = 1"));
  });

  it("パスに使う Task の ID は、英数字とハイフンだけを受け付ける（.. や / で作業場所の外を指させない）", () => {
    assert.isTrue(isSafeTaskId("0b6c2f1e-8d3a-4c1b-9f2e-1a2b3c4d5e6f"));
    assert.isFalse(isSafeTaskId("../etc"));
    assert.isFalse(isSafeTaskId("a/b"));
    assert.isFalse(isSafeTaskId(""));
  });
});
