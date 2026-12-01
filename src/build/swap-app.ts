import { Effect, FileSystem, Schema } from "effect";

export class NoBuiltAppError extends Schema.TaggedError<NoBuiltAppError>()("NoBuiltAppError", { path: Schema.String }) {}

/**
 * ローカルでビルドした .app（next）を、アプリを開く場所（current）へ入れ替える。今の .app は previous へ移し、前に移したものは消す。
 * 今の .app に上書きしない理由: 開いているアプリは、あとから読む Helper や app.asar の中身が入れ替わると、古い版と新しい版が混ざって落ちることがあるため。
 * 場所ごと移せば、開いているアプリは移した先の古い中身を読み続け、開き直すと新しい版になる。前の .app をすぐ消さないのも、開いているアプリがまだ読むため
 */
export const swapApp = (paths: { next: string; current: string; previous: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dirname = (path: string) => path.slice(0, path.lastIndexOf("/"));
    if (!(yield* fs.exists(paths.next))) return yield* new NoBuiltAppError({ path: paths.next });
    if (yield* fs.exists(paths.previous)) yield* fs.remove(paths.previous, { recursive: true });
    if (yield* fs.exists(paths.current)) {
      yield* fs.makeDirectory(dirname(paths.previous), { recursive: true });
      yield* fs.rename(paths.current, paths.previous);
    }
    yield* fs.makeDirectory(dirname(paths.current), { recursive: true });
    yield* fs.rename(paths.next, paths.current);
  });
