import { assert, describe, it } from "@effect/vitest";
import { isSafeTaskId, refusalOf } from "./fix-workspace.js";

describe("直す作業の作業場所", () => {
  it("中身に NUL バイトのあるファイルはバイナリとして断る（git の属性に頼らず、blob をそのまま見る）", () => {
    assert.strictEqual(refusalOf([{ path: "src/a.ts", binary: false, verified: true }, { path: "assets/x.png", binary: true, verified: true }]), "バイナリのファイル（assets/x.png）を変えたので、push する候補にしない");
  });

  it(".gitattributes を変えた commit は断る（属性で、バイナリをテキストに見せかけられないように）", () => {
    assert.strictEqual(refusalOf([{ path: "sub/.gitattributes", binary: false, verified: true }]), ".gitattributes を変えたので、push する候補にしない");
    assert.strictEqual(refusalOf([{ path: "sub/.GitAttributes", binary: false, verified: true }]), ".gitattributes を変えたので、push する候補にしない");
  });

  it("中身を確かめられない項目（入れ子のリポジトリ・読めないファイル）があれば断る（fail closed）", () => {
    assert.strictEqual(refusalOf([{ path: "src/a.ts", binary: false, verified: true }, { path: "nested", binary: false, verified: false }]), "中身を確かめられない項目（nested）があるので、push する候補にしない");
  });

  it("テキストのファイルだけなら断らない", () => {
    assert.strictEqual(refusalOf([{ path: "src/a.ts", binary: false, verified: true }]), null);
  });

  it("パスに使う Task の ID は、英数字とハイフンだけを受け付ける（.. や / で作業場所の外を指させない）", () => {
    assert.isTrue(isSafeTaskId("0b6c2f1e-8d3a-4c1b-9f2e-1a2b3c4d5e6f"));
    assert.isFalse(isSafeTaskId("../etc"));
    assert.isFalse(isSafeTaskId("a/b"));
    assert.isFalse(isSafeTaskId(""));
  });
});
