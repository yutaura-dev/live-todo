import { Context, Effect, Layer, Schema } from "effect";
import { FileSystem } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  conflictWorkspaceCommands,
  gitEnv,
  gitPushEnv,
  trustedCommitCommands,
  trustedCommitBySha,
  hasConflictMarkers,
  isSafeRef,
  trustedGitArgs,
  unexpectedChanges,
  changedEntriesOf,
  workspaceDirOf,
} from "./conflict-resolution.js";
import { truncateDiff } from "./pull-request-context.js";

export class ConflictWorkspaceError extends Schema.TaggedError<ConflictWorkspaceError>()("ConflictWorkspaceError", {
  message: Schema.String,
}) {}

export type PreparedMerge = {
  cwd: string;
  repository: string;
  headRef: string;
  baseRef: string;
  /** 直し始めたときの PR の head。push の前に、これから動いていないことを確かめる */
  headSha: string;
  conflicted: ReadonlyArray<string>;
  /** AI にコマンドを任せるときに使う、認証情報のない gh の設定の場所（空のフォルダ） */
  isolationDir: string;
  /** sandbox の中でパッケージマネージャーが書いてよいキャッシュの場所 */
  cacheDir: string;
};

const PullInfo = Schema.Struct({
  headRefName: Schema.String,
  baseRefName: Schema.String,
  headRefOid: Schema.String,
  isCrossRepository: Schema.Boolean,
});

/** コンフリクトを直す作業場所。clone・merge・commit・push はアプリが行い、AI にはファイルの編集だけをさせる */
export class ConflictWorkspace extends Context.Service<ConflictWorkspace, {
  /** purpose が fix なら、PR のブランチを取り出すだけ（ベースは merge しない）。runId を渡すと、作業場所を作業ごとに分ける */
  prepare(taskId: number | string, pullUrl: string, options?: { purpose?: "conflict" | "fix"; runId?: string }): Effect.Effect<PreparedMerge, ConflictWorkspaceError>;
  /** 印が残っていないこと・ほかのファイルを変えていないことを確かめて、手元で commit する。差分は PR のブランチから見た変化 */
  /** anyChanges なら、コンフリクトの確かめをせず、作業ツリーの変更をすべて commit する（AI に修正させたとき） */
  commit(
    cwd: string,
    conflicted: ReadonlyArray<string>,
    options?: { anyChanges?: boolean; message?: string; repository?: string; headRef?: string; headSha?: string; bySha?: boolean },
  ): Effect.Effect<{ commitSha: string; diff: string; changed?: ReadonlyArray<{ path: string; binary: boolean; verified: boolean }> }, ConflictWorkspaceError>;
  /** ユーザーが承認したあとだけ呼ぶ。PR のブランチが直し始めたときから動いていたら push しない（force はしない） */
  /** commitSha: 承認画面で見せた commit。その commit を名指しで push する */
  push(cwd: string, repository: string, headRef: string, expectedHeadSha: string, commitSha: string, token: string): Effect.Effect<void, ConflictWorkspaceError>;
  /** ユーザーが承認したあとだけ呼ぶ。承認した commit を、まだない新しいブランチに push する（PR を作るため。あるブランチは上書きしない） */
  pushNewBranch(cwd: string, repository: string, branch: string, expectedParentSha: string, commitSha: string, token: string): Effect.Effect<void, ConflictWorkspaceError>;
}>()("live-todo/core/agent/ConflictWorkspace") {
  /** gitDataOf: 作業ツリーから git のデータの置き場所を決める（AI が書ける場所の外に分けるため。渡さなければ作業ツリーの隣） */
  static readonly layer = (root: string, options: { gitDataOf?: (cwd: string) => string } = {}) =>
    Layer.effect(
      ConflictWorkspace,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fs = yield* FileSystem.FileSystem;
        const fail = (message: string) => () => new ConflictWorkspaceError({ message });
        const text = (command: string, args: ReadonlyArray<string>, message: string, env?: Record<string, string>) =>
          spawner.string(ChildProcess.make(command, [...args], env === undefined ? {} : { env, extendEnv: false })).pipe(Effect.mapError(fail(message)));
        // アプリが git を動かす環境。秘密情報やトークンを渡さない
        const baseEnv = gitEnv(process.env);
        const exitCode = (command: string, args: ReadonlyArray<string>, message: string) =>
          spawner.exitCode(ChildProcess.make(command, [...args], { env: gitEnv(process.env), extendEnv: false })).pipe(Effect.mapError(fail(message)));

        // git のデータは作業ディレクトリの外に置く（AI は作業ディレクトリの中しか触れない）
        const dataOf = options.gitDataOf ?? ((cwd: string) => cwd);
        const gitDirOf = (cwd: string) => `${dataOf(cwd)}.git`;
        // AI（Bash を使える）に修正させたあとは、AI が触れていない取り直した git のデータを使う
        const trustedGitDirOf = (cwd: string) => `${dataOf(cwd)}-trusted.git`;
        const gitDirFor = (cwd: string) => fs.exists(trustedGitDirOf(cwd)).pipe(Effect.orElseSucceed(() => false), Effect.map((trusted) => (trusted ? trustedGitDirOf(cwd) : gitDirOf(cwd))));
        const git = (cwd: string, args: ReadonlyArray<string>, message: string, env: Record<string, string> = baseEnv) =>
          Effect.flatMap(gitDirFor(cwd), (gitDir) => text("git", trustedGitArgs(gitDir, cwd, args), message, env));

        const prepare = Effect.fn("ConflictWorkspace.prepare")(function* (taskId: number | string, pullUrl: string, options?: { purpose?: "conflict" | "fix"; runId?: string }) {
          // パスに使うので、文字列の ID は英数字とハイフンだけを受け付ける
          if (typeof taskId === "string" && !/^[A-Za-z0-9-]+$/.test(taskId)) return yield* new ConflictWorkspaceError({ message: `Task の ID が不正: ${taskId}` });
          if (options?.runId !== undefined && !/^[A-Za-z0-9-]+$/.test(options.runId)) return yield* new ConflictWorkspaceError({ message: `作業の ID が不正: ${options.runId}` });
          const purpose = options?.purpose ?? "conflict";
          const repository = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/\d+$/.exec(pullUrl)?.[1];
          if (repository === undefined) return yield* new ConflictWorkspaceError({ message: `GitHub の PR の URL ではない: ${pullUrl}` });
          const info = yield* text("gh", ["pr", "view", pullUrl, "--json", "headRefName,baseRefName,headRefOid,isCrossRepository"], "PR の情報を取れない").pipe(
            Effect.flatMap((raw) => Schema.decodeUnknownEffect(Schema.fromJsonString(PullInfo))(raw).pipe(Effect.mapError(fail("PR の情報を読めない")))),
          );
          // fork からの PR は、元のリポジトリに push しても PR のブランチは変わらない
          if (info.isCrossRepository) return yield* new ConflictWorkspaceError({ message: "fork からの PR は、アプリでは直せない" });
          if (!isSafeRef(info.headRefName) || !isSafeRef(info.baseRefName)) {
            return yield* new ConflictWorkspaceError({ message: "ブランチ名に使えない文字がある" });
          }

          const dir = workspaceDirOf(root, taskId, purpose, options?.runId);
          const isolationDir = `${root}/task-${taskId}/no-credentials`;
          const cacheDir = `${root}/task-${taskId}/package-cache`;
          yield* fs.makeDirectory(isolationDir, { recursive: true }).pipe(Effect.mapError(fail("作業場所を作れない")));
          yield* fs.makeDirectory(cacheDir, { recursive: true }).pipe(Effect.mapError(fail("作業場所を作れない")));
          yield* fs.remove(dir, { recursive: true }).pipe(Effect.ignore);
          yield* fs.remove(gitDirOf(dir), { recursive: true }).pipe(Effect.ignore);
          yield* fs.remove(trustedGitDirOf(dir), { recursive: true }).pipe(Effect.ignore);
          const commands = conflictWorkspaceCommands({ repository, dir, gitDir: gitDirOf(dir), headRef: info.headRefName, baseRef: info.baseRefName });
          for (const [command, args] of [commands.clone, commands.checkout]) {
            const code = yield* exitCode(command, args, `${repository} を用意できない`);
            if (code !== 0) return yield* new ConflictWorkspaceError({ message: `${repository} を用意できない（終了コード ${code}）` });
          }
          const head = (yield* git(dir, ["rev-parse", "HEAD"], "PR のブランチの commit を読めない")).trim();
          if (head !== info.headRefOid) return yield* new ConflictWorkspaceError({ message: "PR のブランチが取得の途中で進んだ。もう一度直してください" });

          if (purpose === "fix") {
            return { cwd: dir, repository, headRef: info.headRefName, baseRef: info.baseRefName, headSha: head, conflicted: [], isolationDir, cacheDir } satisfies PreparedMerge;
          }
          // コンフリクトがあると終了コードは 1 になる。それ以外の失敗は、コンフリクトしたファイルの一覧で見分ける
          yield* exitCode(commands.merge[0], commands.merge[1], `${info.baseRefName} を merge できない`);
          const conflicted = (yield* git(dir, ["diff", "--name-only", "--diff-filter=U"], "コンフリクトしたファイルを読めない"))
            .split("\n")
            .filter((line) => line !== "");
          return { cwd: dir, repository, headRef: info.headRefName, baseRef: info.baseRefName, headSha: head, conflicted, isolationDir, cacheDir } satisfies PreparedMerge;
        });

        const commit = Effect.fn("ConflictWorkspace.commit")(function* (
          cwd: string,
          conflicted: ReadonlyArray<string>,
          options?: { anyChanges?: boolean; message?: string; repository?: string; headRef?: string; headSha?: string; bySha?: boolean },
        ) {
          if (options?.anyChanges === true) {
            if (options.repository === undefined || options.headRef === undefined || options.headSha === undefined) {
              return yield* new ConflictWorkspaceError({ message: "commit する PR のブランチが分からない" });
            }
            const trustedGitDir = trustedGitDirOf(cwd);
            yield* fs.remove(trustedGitDir, { recursive: true }).pipe(Effect.ignore);
            if (options.bySha === true) {
              const bySha = trustedCommitBySha({ repository: options.repository, trustedGitDir, workTree: cwd, headSha: options.headSha, message: options.message ?? "修正" });
              yield* text(bySha.init[0], bySha.init[1], "取り出したときの commit を取り直せない", baseEnv);
              yield* text(bySha.fetch[0], bySha.fetch[1], "取り出したときの commit を取り直せない", baseEnv);
              yield* text(bySha.setHead[0], bySha.setHead[1], "取り出したときの commit を取り直せない", baseEnv);
            }
            const commands = trustedCommitCommands({
              repository: options.repository,
              trustedGitDir,
              workTree: cwd,
              headRef: options.headRef,
              headSha: options.headSha,
              message: options.message ?? "修正",
            });
            if (options.bySha !== true) yield* text(commands.clone[0], commands.clone[1], "PR のブランチを取り直せない", baseEnv);
            yield* text(commands.readTree[0], commands.readTree[1], "PR のブランチを読み込めない", baseEnv);
            yield* text(commands.add[0], commands.add[1], "変更を登録できない", baseEnv);
            const staged = yield* git(cwd, ["diff", "--cached", "--name-only"], "変更を読めない");
            if (staged.trim() === "") return yield* new ConflictWorkspaceError({ message: "AI が何も変更しなかった" });
            yield* text(commands.commit[0], commands.commit[1], "commit できない", baseEnv);
            const commitSha = (yield* git(cwd, ["rev-parse", "HEAD"], "commit を読めない")).trim();
            // --text: リポジトリの .gitattributes がテキストを -diff にしていても、承認する人に中身を隠させない
            const diff = yield* git(cwd, ["diff", "--text", "--no-ext-diff", "--no-textconv", "HEAD^1", "HEAD"], "差分を読めない");
            // 見せる差分は切り詰めるので、変えたファイルは切り詰めずに一覧で返す。バイナリかは git の属性（AI が書き換えられる）に頼らず、
            // commit した blob の中身をそのまま見て、NUL バイトがあるかで決める
            const entries = changedEntriesOf(yield* git(cwd, ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", "HEAD^1", "HEAD"], "変えたファイルを読めない"));
            const gitDir = yield* gitDirFor(cwd);
            const changed: Array<{ path: string; binary: boolean; verified: boolean }> = [];
            for (const { path, kind } of entries) {
              // 消したファイルは HEAD に blob がないので、中身を持ち出す心配はない
              if (kind === "deleted") {
                changed.push({ path, binary: false, verified: true });
                continue;
              }
              // 読めないものを空のテキストとみなすと、確かめずに通してしまう（fail open）ので、確かめられないものとして返す
              const readable = kind === "blob" && (yield* exitCode("git", trustedGitArgs(gitDir, cwd, ["cat-file", "-e", `HEAD:${path}`]), "変えたファイルを読めない").pipe(Effect.orElseSucceed(() => 1))) === 0;
              const content = readable ? yield* git(cwd, ["cat-file", "-p", `HEAD:${path}`], "変えたファイルを読めない").pipe(Effect.option) : undefined;
              const verified = content !== undefined && content._tag === "Some";
              changed.push({ path, binary: verified ? content.value.includes("\0") : false, verified });
            }
            return { commitSha, diff: truncateDiff(diff), changed };
          }
          for (const path of conflicted) {
            const content = yield* fs.readFileString(`${cwd}/${path}`).pipe(Effect.orElseSucceed(() => ""));
            if (hasConflictMarkers(content)) return yield* new ConflictWorkspaceError({ message: `コンフリクトの印が残っている: ${path}` });
          }
          const unexpected = unexpectedChanges(yield* git(cwd, ["status", "--porcelain"], "変更を読めない"), conflicted);
          if (unexpected.length > 0) {
            return yield* new ConflictWorkspaceError({ message: `コンフリクトしていないファイルが変わっている: ${unexpected.join(", ")}` });
          }
          if (conflicted.length > 0) yield* git(cwd, ["add", "--", ...conflicted], "直したファイルを登録できない");
          yield* git(cwd, ["commit", "--no-verify", "--no-edit"], "commit できない");
          const commitSha = (yield* git(cwd, ["rev-parse", "HEAD"], "commit を読めない")).trim();
          const diff = yield* git(cwd, ["diff", "--no-ext-diff", "--no-textconv", "HEAD^1", "HEAD", "--", ...conflicted], "差分を読めない");
          return { commitSha, diff: truncateDiff(diff) };
        });

        const push = Effect.fn("ConflictWorkspace.push")(function* (cwd: string, repository: string, headRef: string, expectedHeadSha: string, commitSha: string, token: string) {
          // 承認した commit が、直し始めたときの PR の head にベースを取り込んだものかを確かめる
          const parent = (yield* git(cwd, ["rev-parse", `${commitSha}^1`], "承認した commit が見つからない。もう一度直してください")).trim();
          if (parent !== expectedHeadSha) return yield* new ConflictWorkspaceError({ message: "承認した commit が、直し始めたときの PR のブランチから作られていない" });
          // origin ではなく URL を指す（設定の書き換えで、トークンを別の宛先に送らせない）
          const url = `https://github.com/${repository}.git`;
          const env = { ...baseEnv, ...gitPushEnv(token) };
          const remote = (yield* git(cwd, ["ls-remote", url, `refs/heads/${headRef}`], "PR のブランチを確かめられない", env)).split(/\s/)[0];
          if (remote !== expectedHeadSha) {
            return yield* new ConflictWorkspaceError({ message: "直し始めたあとに PR のブランチへ commit が足された。もう一度直してください" });
          }
          const code = yield* spawner
            .exitCode(ChildProcess.make("git", trustedGitArgs(yield* gitDirFor(cwd), cwd, ["push", "--no-verify", url, `${commitSha}:refs/heads/${headRef}`]), { env, extendEnv: false }))
            .pipe(Effect.mapError(fail("push できない")));
          if (code !== 0) return yield* new ConflictWorkspaceError({ message: `push できない（終了コード ${code}）。トークンに PR のブランチへ書き込む権限があるか確かめてください` });
        });

        const pushNewBranch = Effect.fn("ConflictWorkspace.pushNewBranch")(function* (cwd: string, repository: string, branch: string, expectedParentSha: string, commitSha: string, token: string) {
          if (!isSafeRef(branch)) return yield* new ConflictWorkspaceError({ message: "ブランチ名に使えない文字がある" });
          const parent = (yield* git(cwd, ["rev-parse", `${commitSha}^1`], "承認した commit が見つからない。もう一度頼んでください")).trim();
          if (parent !== expectedParentSha) return yield* new ConflictWorkspaceError({ message: "承認した commit が、取り出したときの commit から作られていない" });
          const url = `https://github.com/${repository}.git`;
          const env = { ...baseEnv, ...gitPushEnv(token) };
          const remote = (yield* git(cwd, ["ls-remote", url, `refs/heads/${branch}`], "ブランチを確かめられない", env)).trim();
          if (remote !== "") return yield* new ConflictWorkspaceError({ message: `${branch} はもうあるので、上書きしない` });
          const code = yield* spawner
            .exitCode(ChildProcess.make("git", trustedGitArgs(yield* gitDirFor(cwd), cwd, ["push", "--no-verify", url, `${commitSha}:refs/heads/${branch}`]), { env, extendEnv: false }))
            .pipe(Effect.mapError(fail("push できない")));
          if (code !== 0) return yield* new ConflictWorkspaceError({ message: `push できない（終了コード ${code}）。トークンにリポジトリへ書き込む権限があるか確かめてください` });
        });

        return ConflictWorkspace.of({ prepare, commit, push, pushNewBranch });
      }),
    );
}
