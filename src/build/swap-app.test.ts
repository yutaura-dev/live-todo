import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { swapApp } from "./swap-app.js";

const inTemp = <A, E>(body: (dir: string, fs: FileSystem.FileSystem) => Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      return yield* body(dir, fs);
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

const app = (fs: FileSystem.FileSystem, path: string, version: string) =>
  Effect.gen(function* () {
    yield* fs.makeDirectory(`${path}/Contents`, { recursive: true });
    yield* fs.writeFileString(`${path}/Contents/version`, version);
  });

describe("ローカルでビルドした .app を、開いているアプリを上書きせずに入れ替える", () => {
  it.effect("新しい .app を今の場所へ移し、今の .app は退避の場所へ移す（開いているアプリは古い中身のまま動き続ける）", () =>
    inTemp((dir, fs) =>
      Effect.gen(function* () {
        yield* app(fs, `${dir}/next/live-todo.app`, "new");
        yield* app(fs, `${dir}/current/live-todo.app`, "old");
        yield* swapApp({ next: `${dir}/next/live-todo.app`, current: `${dir}/current/live-todo.app`, previous: `${dir}/previous/live-todo.app` });
        assert.deepStrictEqual(
          [yield* fs.readFileString(`${dir}/current/live-todo.app/Contents/version`), yield* fs.readFileString(`${dir}/previous/live-todo.app/Contents/version`), yield* fs.exists(`${dir}/next/live-todo.app`)],
          ["new", "old", false],
        );
      })));

  it.effect("前に退避した .app は、次に入れ替えるときに消す（退避は 1 つだけ残す）", () =>
    inTemp((dir, fs) =>
      Effect.gen(function* () {
        yield* app(fs, `${dir}/previous/live-todo.app`, "older");
        yield* app(fs, `${dir}/current/live-todo.app`, "old");
        yield* app(fs, `${dir}/next/live-todo.app`, "new");
        yield* swapApp({ next: `${dir}/next/live-todo.app`, current: `${dir}/current/live-todo.app`, previous: `${dir}/previous/live-todo.app` });
        assert.strictEqual(yield* fs.readFileString(`${dir}/previous/live-todo.app/Contents/version`), "old");
      })));

  it.effect("まだ .app がなければ、新しい .app を置くだけにする", () =>
    inTemp((dir, fs) =>
      Effect.gen(function* () {
        yield* app(fs, `${dir}/next/live-todo.app`, "new");
        yield* swapApp({ next: `${dir}/next/live-todo.app`, current: `${dir}/current/mac-arm64/live-todo.app`, previous: `${dir}/previous/live-todo.app` });
        assert.strictEqual(yield* fs.readFileString(`${dir}/current/mac-arm64/live-todo.app/Contents/version`), "new");
      })));

  it.effect("新しい .app がなければ、今の .app に触らずに止める", () =>
    inTemp((dir, fs) =>
      Effect.gen(function* () {
        yield* app(fs, `${dir}/current/live-todo.app`, "old");
        const failed = yield* swapApp({ next: `${dir}/next/live-todo.app`, current: `${dir}/current/live-todo.app`, previous: `${dir}/previous/live-todo.app` }).pipe(Effect.flip);
        assert.deepStrictEqual([failed._tag, yield* fs.readFileString(`${dir}/current/live-todo.app/Contents/version`)], ["NoBuiltAppError", "old"]);
      })));
});
