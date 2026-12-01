import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { conflictWorkspaceCommands, gitEnv, isSafeRef, trustedGitArgs } from "../../../core/agent/conflict-resolution.js";
import { ConflictWorkspace } from "../../../core/agent/conflict-workspace.js";

export class FixWorkspaceError extends Schema.TaggedError<FixWorkspaceError>()("FixWorkspaceError", { message: Schema.String }) {}

/** 取り出したリポジトリ。sha は取り出したときの commit（push・PR の前に、ここから作ったことを確かめる） */
export const Checkout = Schema.Struct({
  taskId: Schema.String,
  repository: Schema.String,
  cwd: Schema.String,
  /** 取り出したブランチ（PR なら PR のブランチ、それ以外は新しい PR のベース） */
  ref: Schema.String,
  sha: Schema.String,
  pullRequest: Schema.NullOr(Schema.Number),
});
export type Checkout = typeof Checkout.Type;
/** push するときに要るもの（前の版の直す作業の記録も、この形で読む） */
export type PreparedFix = { readonly cwd: string; readonly repository: string; readonly headRef: string; readonly headSha: string };
export type CommittedFix = { readonly commitSha: string; readonly diff: string; readonly files: ReadonlyArray<string> };

/** push する候補にしない理由（なければ null）。中身を確かめられない項目・バイナリ・.gitattributes の変更は、確かめられない・確かめをすり抜けられるので断る */
export const refusalOf = (changed: ReadonlyArray<{ path: string; binary: boolean; verified: boolean }>): string | null => {
  const unverified = changed.filter((file) => !file.verified).map((file) => file.path);
  if (unverified.length > 0) return `中身を確かめられない項目（${unverified.join(", ")}）があるので、push する候補にしない`;
  // macOS のファイルの名前は大文字と小文字を区別しないので、最後の名前を小文字にして比べる
  if (changed.some((file) => (file.path.split("/").at(-1) ?? "").toLowerCase() === ".gitattributes")) return ".gitattributes を変えたので、push する候補にしない";
  const binary = changed.filter((file) => file.binary).map((file) => file.path);
  return binary.length > 0 ? `バイナリのファイル（${binary.join(", ")}）を変えたので、push する候補にしない` : null;
};

/** パスに使う Task の ID（.. や / で作業場所の外を指させない） */
export const isSafeTaskId = (id: string) => /^[A-Za-z0-9-]+$/.test(id);
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const isSafeRepository = (repository: string) => REPOSITORY.test(repository) && !repository.split("/").some((part) => part === "." || part === "..");

/** 取り出したリポジトリの置き場所（Claude Code が作業する、Task の作業場所の中） */
export const checkoutDirOf = (root: string, taskId: string, repository: string) => `${root}/${taskId}/repos/${repository}`;
/**
 * git のデータは作業場所の外（<root>/.git-data/…）に置く。中に置くと、承認待ちのあいだに設定を仕込まれ、承認後の push（トークンを渡す）がそれで動くため。
 * 前の版の PR を直す作業の作業場所は、承認待ちの push を書き込めるよう今までの置き場所のまま
 */
export const gitDataOf = (root: string) => (cwd: string) => {
  const inRoot = cwd.startsWith(`${root}/`) ? cwd.slice(root.length + 1) : null;
  return inRoot !== null && /^[^/]+\/repos\//.test(inRoot) ? `${root}/.git-data/${inRoot}` : cwd;
};
/** 新しく作る PR のブランチ（作業ごとに分ける） */
export const newBranchOf = (runId: string) => `live-todo/${runId.split("-")[0]}`;
/** draft の PR を作る gh api の引数。-f は値を文字列のまま送る（@ で始まる値をファイルとして読ませない） */
export const pullRequestArgs = (pull: { repository: string; head: string; base: string; title: string; body: string }) => [
  "api",
  "--method",
  "POST",
  `repos/${pull.repository}/pulls`,
  "-f",
  `title=${pull.title}`,
  "-f",
  `head=${pull.head}`,
  "-f",
  `base=${pull.base}`,
  "-f",
  `body=${pull.body}`,
  "-F",
  "draft=true",
];

const PullInfo = Schema.Struct({ headRefName: Schema.String, headRefOid: Schema.String, isCrossRepository: Schema.Boolean });
const RepoInfo = Schema.Struct({ defaultBranchRef: Schema.Struct({ name: Schema.String }) });
const CreatedPull = Schema.Struct({ html_url: Schema.String });
const NO_CHANGE = "AI が何も変更しなかった";

/**
 * Task の作業場所（ADR-0027）。リポジトリを取り出し、Claude Code が直したあとに手元で commit する。
 * push・PR は、承認されたあとだけアプリが行う（ADR-0012）。取り出し・commit は利用者の gh の認証で行い、AI には渡さない
 */
export class FixWorkspace extends Context.Service<
  FixWorkspace,
  {
    /** Task の作業場所（Claude Code が動く場所。会話はここに結び付く） */
    pathOf(taskId: string): string;
    /** リポジトリ（ブランチ・PR のブランチ・デフォルトブランチ）を Task の作業場所に取り出す */
    checkout(taskId: string, target: { repository: string; ref: string | null; pullRequest: number | null }): Effect.Effect<Checkout, FixWorkspaceError>;
    /** AI が触れていない取り直した git のデータで、作業ツリーの変更を commit する。変更がなければ none */
    commit(checkout: Checkout, message: string): Effect.Effect<Option.Option<CommittedFix>, FixWorkspaceError>;
    /** 承認されたあとだけ呼ぶ。PR のブランチが取り出したときの head のままなら、承認した commit を名指しで push する（force はしない） */
    push(fix: PreparedFix & { readonly commitSha: string }, token: string): Effect.Effect<void, FixWorkspaceError>;
    /** 承認されたあとだけ呼ぶ。承認した commit を新しいブランチに push し、draft の PR を作る。作った PR の URL を返す */
    openPullRequest(fix: PreparedFix & { readonly commitSha: string }, pull: { branch: string; title: string; body: string }, token: string): Effect.Effect<string, FixWorkspaceError>;
  }
>()("live-todo/desktop/FixWorkspace") {
  /**
   * git のデータは作業場所の外（gitDataOf）に分け、commit は AI が触れていない取り直した git のデータで行う。
   * root は Task の作業場所を並べる場所（agent-work）
   */
  static readonly live = (root: string) =>
    Layer.effect(
      FixWorkspace,
      Effect.gen(function* () {
        const conflict = yield* ConflictWorkspace;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fs = yield* FileSystem.FileSystem;
        const failed = (error: { message: string }) => new FixWorkspaceError({ message: error.message });
        const fail = (message: string) => () => new FixWorkspaceError({ message });
        const env = () => gitEnv(process.env);
        const text = (command: string, args: ReadonlyArray<string>, message: string, extra: Record<string, string> = {}) =>
          spawner.string(ChildProcess.make(command, [...args], { env: { ...env(), ...extra }, extendEnv: false })).pipe(Effect.mapError(fail(message)));
        const exitCode = (command: string, args: ReadonlyArray<string>, message: string) =>
          spawner.exitCode(ChildProcess.make(command, [...args], { env: env(), extendEnv: false })).pipe(Effect.mapError(fail(message)));
        const json = <A>(schema: Schema.Codec<A, unknown>, raw: string, message: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(raw).pipe(Effect.mapError(fail(message)));

        const checkout = Effect.fn("FixWorkspace.checkout")(function* (taskId: string, target: { repository: string; ref: string | null; pullRequest: number | null }) {
          if (!isSafeTaskId(taskId)) return yield* new FixWorkspaceError({ message: `Task の ID が不正: ${taskId}` });
          if (!isSafeRepository(target.repository)) return yield* new FixWorkspaceError({ message: `リポジトリの名前が不正: ${target.repository}` });
          let ref: string;
          let expected: string | null = null;
          if (target.pullRequest !== null) {
            const info = yield* json(PullInfo, yield* text("gh", ["pr", "view", String(target.pullRequest), "-R", target.repository, "--json", "headRefName,headRefOid,isCrossRepository"], "PR の情報を取れない"), "PR の情報を読めない");
            // fork からの PR は、元のリポジトリに push しても PR のブランチは変わらない
            if (info.isCrossRepository) return yield* new FixWorkspaceError({ message: "fork からの PR は取り出せない" });
            ref = info.headRefName;
            expected = info.headRefOid;
          } else if (target.ref !== null) {
            ref = target.ref;
          } else {
            ref = (yield* json(RepoInfo, yield* text("gh", ["repo", "view", target.repository, "--json", "defaultBranchRef"], "リポジトリの情報を取れない"), "リポジトリの情報を読めない")).defaultBranchRef.name;
          }
          if (!isSafeRef(ref)) return yield* new FixWorkspaceError({ message: "ブランチ名に使えない文字がある" });
          const dir = checkoutDirOf(root, taskId, target.repository);
          const data = gitDataOf(root)(dir);
          const gitDir = `${data}.git`;
          // 前の取り出しの git のデータを持ち越さない。同じものを頼まれたときに取り出し直さないかは GitHubReader が決める
          for (const path of [dir, gitDir, `${data}-trusted.git`]) yield* fs.remove(path, { recursive: true }).pipe(Effect.ignore);
          for (const parent of [dir, data]) yield* fs.makeDirectory(parent.slice(0, parent.lastIndexOf("/")), { recursive: true }).pipe(Effect.mapError(fail("作業場所を作れない")));
          const commands = conflictWorkspaceCommands({ repository: target.repository, dir, gitDir, headRef: ref, baseRef: ref });
          for (const [command, args] of [commands.clone, commands.checkout]) {
            const code = yield* exitCode(command, args, `${target.repository} を取り出せない`);
            if (code !== 0) return yield* new FixWorkspaceError({ message: `${target.repository} の ${ref} を取り出せない（終了コード ${code}）` });
          }
          const sha = (yield* text("git", trustedGitArgs(gitDir, dir, ["rev-parse", "HEAD"]), "取り出した commit を読めない")).trim();
          if (expected !== null && sha !== expected) return yield* new FixWorkspaceError({ message: "PR のブランチが取り出しの途中で進んだ。もう一度取り出してください" });
          return { taskId, repository: target.repository, cwd: dir, ref, sha, pullRequest: target.pullRequest } satisfies Checkout;
        });

        const commit = (checkout: Checkout, message: string) =>
          conflict.commit(checkout.cwd, [], { anyChanges: true, message, repository: checkout.repository, headRef: checkout.ref, headSha: checkout.sha, bySha: true }).pipe(
            Effect.map(Option.some),
            Effect.catch((error) => (error.message === NO_CHANGE ? Effect.succeed(Option.none()) : Effect.fail(failed(error)))),
            Effect.flatMap((committed) => {
              if (Option.isNone(committed)) return Effect.succeed(Option.none<CommittedFix>());
              const c = committed.value;
              // 変えたものを確かめられないなら、push する候補にしない（fail closed）
              if (c.changed === undefined) return Effect.fail(new FixWorkspaceError({ message: "変えたファイルを確かめられない" }));
              const refusal = refusalOf(c.changed);
              if (refusal !== null) return Effect.fail(new FixWorkspaceError({ message: refusal }));
              return Effect.succeed(Option.some({ commitSha: c.commitSha, diff: c.diff, files: c.changed.map((file) => file.path) }));
            }),
          );

        const openPullRequest = Effect.fn("FixWorkspace.openPullRequest")(function* (fix: PreparedFix & { readonly commitSha: string }, pull: { branch: string; title: string; body: string }, token: string) {
          yield* conflict.pushNewBranch(fix.cwd, fix.repository, pull.branch, fix.headSha, fix.commitSha, token).pipe(Effect.mapError(failed));
          // gh の設定は空のフォルダを指させる（利用者の gh の alias などで別の動きをさせない）。トークンは環境変数で渡す（プロセスの一覧に出さない）
          const isolation = `${root}/no-credentials`;
          yield* fs.makeDirectory(isolation, { recursive: true }).pipe(Effect.ignore);
          const raw = yield* text("gh", pullRequestArgs({ repository: fix.repository, head: pull.branch, base: fix.headRef, title: pull.title, body: pull.body }), "PR を作れない（ブランチは push した）", {
            GH_TOKEN: token,
            GH_CONFIG_DIR: isolation,
            GH_PROMPT_DISABLED: "1",
          });
          return (yield* json(CreatedPull, raw, "作った PR を読めない（ブランチは push した）")).html_url;
        });

        return FixWorkspace.of({
          pathOf: (taskId) => `${root}/${taskId}`,
          checkout,
          commit,
          push: (fix, token) => conflict.push(fix.cwd, fix.repository, fix.headRef, fix.headSha, fix.commitSha, token).pipe(Effect.mapError(failed)),
          openPullRequest,
        });
      }),
    ).pipe(Layer.provide(ConflictWorkspace.layer(root, { gitDataOf: gitDataOf(root) })), Layer.provide(NodeServices.layer));

  /** 作業場所を用意できない（外に問い合わせない） */
  static readonly none = Layer.succeed(
    FixWorkspace,
    FixWorkspace.of({
      pathOf: (taskId) => `/nonexistent/live-todo/${taskId}`,
      checkout: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
      commit: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
      push: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
      openPullRequest: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
    }),
  );
}
