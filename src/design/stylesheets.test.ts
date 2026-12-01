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

/** そのセレクタだけを持つルールの中身（コメントは除く） */
const ruleBody = (css: string, selector: string) => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return code.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
};

describe("長い語の折り返し", () => {
  // 事実の題は Slack の本文の書き出しのことがあり、URL のような切れ目のない語が入る。折り返さないと、横の「外す」の列に重なる
  it("事実の題と説明は、切れ目のない長い語でも列の中で折り返す", () => {
    const css = readFileSync("src/design/screens.css", "utf8");
    assert.match(ruleBody(css, ".ui-fact-text"), /overflow-wrap:\s*anywhere/);
  });
});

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
