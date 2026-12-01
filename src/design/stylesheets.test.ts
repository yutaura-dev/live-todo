import { assert, describe, it } from "@effect/vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["src/design", "src/desktop/renderer"];

const cssFilesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? cssFilesUnder(join(dir, entry.name)) : entry.name.endsWith(".css") ? [join(dir, entry.name)] : []));

/** コメントと文字列を除いて、最後に開いたままの括弧の数（0 でなければ、どこかで } が抜けている） */
const unclosedBraces = (css: string) => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "");
  let depth = 0;
  for (const char of code) {
    if (char === "{") depth++;
    if (char === "}") depth--;
  }
  return depth;
};

/** 指定したセレクタだけを持つルールの宣言（同じセレクタのルールが複数あれば、すべてつなげる） */
const declarationsOf = (css: string, selector: string) => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...code.matchAll(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, "g"))].map((match) => match[1]).join("\n");
};

describe("スタイルシートの括弧", () => {
  // } が 1 つ抜けても、ブラウザは CSS Nesting として読み、そのあとのルールを入れ子にしてしまう（エラーにならず、黙って効かなくなる）
  it("どのスタイルシートも、開いた括弧をすべて閉じている", () => {
    const files = ROOTS.flatMap(cssFilesUnder);
    assert.isAbove(files.length, 0);
    assert.deepStrictEqual(
      files.map((path) => [path, unclosedBraces(readFileSync(path, "utf8"))]).filter(([, depth]) => depth !== 0),
      [],
    );
  });
});

describe("アプリの枠のスクロール", () => {
  // 位置の基準がないと、中の position: absolute（読み上げ用に隠した文字など）が画面全体を基準に一覧の奥へ置かれ、
  // ページごとスクロールできてしまう。スクロールするとナビ・一覧・詳細がまとめて上にずれ、下に何もない帯が出る
  it.each([".ui-main", ".ui-inspector"])("スクロールする列 %s は、中の絶対配置の要素の位置の基準になる", (selector) => {
    const screens = readFileSync("src/design/screens.css", "utf8");
    assert.match(declarationsOf(screens, selector), /position:\s*relative/);
  });
});

describe("長い語の折り返し", () => {
  // 事実の題は Slack の本文の書き出しのことがあり、URL のような切れ目のない語が入る。折り返さないと、横の「外す」の列に重なる
  it("事実の題と説明は、切れ目のない長い語でも列の中で折り返す", () => {
    const screens = readFileSync("src/design/screens.css", "utf8");
    assert.match(declarationsOf(screens, ".ui-fact-text"), /overflow-wrap:\s*anywhere/);
  });
});

describe("分かれ道の選択肢の幅", () => {
  // 選択肢の名前は Generation が書く文で長くなる。ボタンは折り返さない（.ui-button の nowrap）ので、そのままだと選択肢の枠ごと右の panel の外へ押し広げる
  it("選択肢を選ぶボタンは、長い名前を折り返す", () => {
    const screens = readFileSync("src/design/screens.css", "utf8");
    assert.match(declarationsOf(screens, ".ui-option-choose"), /white-space:\s*normal/);
  });

  it("選択肢の枠は、中身の幅に押し広げられず panel の幅に収まる", () => {
    const screens = readFileSync("src/design/screens.css", "utf8");
    assert.match(declarationsOf(screens, ".ui-option"), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
});
