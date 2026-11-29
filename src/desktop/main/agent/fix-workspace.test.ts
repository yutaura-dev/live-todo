import { assert, describe, it } from "@effect/vitest";
import { changesOfNumstat, isSafeTaskId } from "./fix-workspace.js";

describe("直す作業の作業場所", () => {
  it("切り詰めていない numstat で、変えたファイルとバイナリの変更を読む（切り詰めた差分の後ろに隠させない）", () => {
    const numstat = ["3\t1\tsrc/a.ts", "-\t-\tassets/x.png", "0\t0\tdocs/{old.md => new.md}"].join("\n");
    assert.deepStrictEqual(changesOfNumstat(numstat), { files: ["src/a.ts", "assets/x.png", "docs/{old.md => new.md}"], binary: true });
    assert.deepStrictEqual(changesOfNumstat("1\t0\tsrc/a.ts\n"), { files: ["src/a.ts"], binary: false });
  });

  it("パスに使う Task の ID は、英数字とハイフンだけを受け付ける（.. や / で作業場所の外を指させない）", () => {
    assert.isTrue(isSafeTaskId("0b6c2f1e-8d3a-4c1b-9f2e-1a2b3c4d5e6f"));
    assert.isFalse(isSafeTaskId("../etc"));
    assert.isFalse(isSafeTaskId("a/b"));
    assert.isFalse(isSafeTaskId(""));
  });
});
