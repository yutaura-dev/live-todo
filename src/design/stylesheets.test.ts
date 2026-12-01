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
