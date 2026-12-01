import { assert, describe, it } from "@effect/vitest";
import { checkoutDirOf, gitDataOf, isSafeTaskId, newBranchOf, pullRequestArgs, refusalOf } from "./fix-workspace.js";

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

  it("取り出したリポジトリは、Task の作業場所の repos/owner/repo に置く（Claude Code が作業する場所の中）", () => {
    assert.strictEqual(checkoutDirOf("/data/agent-work", "t1", "acme/app"), "/data/agent-work/t1/repos/acme/app");
  });

  it("新しく作る PR のブランチは、作業ごとに分けた live-todo/ の下にする（ほかのブランチを上書きしない）", () => {
    assert.strictEqual(newBranchOf("0b6c2f1e-8d3a-4c1b-9f2e-1a2b3c4d5e6f"), "live-todo/0b6c2f1e");
  });

  it("PR は draft で作り、題・本文はコマンドの引数ではなく値として渡す（gh に解釈させない）", () => {
    const args = pullRequestArgs({ repository: "acme/app", head: "live-todo/0b6c2f1e", base: "main", title: "-X DELETE", body: "@file" });
    assert.deepStrictEqual(args.slice(0, 4), ["api", "--method", "POST", "repos/acme/app/pulls"]);
    assert.includeMembers(args, ["title=-X DELETE", "head=live-todo/0b6c2f1e", "base=main", "body=@file", "draft=true"]);
    // -f は文字列のまま送る（@ で始まる値をファイルとして読ませない）。draft だけ真偽値で送る
    assert.strictEqual(args[args.indexOf("body=@file") - 1], "-f");
    assert.strictEqual(args[args.indexOf("draft=true") - 1], "-F");
  });

  it("取り出したリポジトリの git のデータは、作業場所の外（.git-data）に置く（Claude Code に書き換えさせず、push に使う設定を仕込ませない）", () => {
    const cwd = checkoutDirOf("/data/agent-work", "t1", "acme/app");
    assert.strictEqual(gitDataOf("/data/agent-work")(cwd), "/data/agent-work/.git-data/t1/repos/acme/app");
    assert.isFalse(gitDataOf("/data/agent-work")(cwd).startsWith("/data/agent-work/t1/"));
  });

  it("前の版の PR を直す作業の作業場所は、今までの置き場所のまま（承認待ちの push を書き込めるように）", () => {
    assert.strictEqual(gitDataOf("/data/agent-work")("/data/agent-work/task-t1/fix-r1"), "/data/agent-work/task-t1/fix-r1");
  });
});
