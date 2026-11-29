import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Effect, Layer, Schema } from "effect";
import { ConflictWorkspace } from "../../../core/agent/conflict-workspace.js";

export class FixWorkspaceError extends Schema.TaggedError<FixWorkspaceError>()("FixWorkspaceError", { message: Schema.String }) {}

/** 直す作業の作業場所。headSha は直し始めたときの PR の head（push の前に、ここから動いていないことを確かめる） */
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

/** PR のブランチを取り出した作業場所を用意し、AI が直したあとに手元で commit する（push はしない。ADR-0012） */
export class FixWorkspace extends Context.Service<
  FixWorkspace,
  {
    prepare(taskId: string, pullUrl: string, runId: string): Effect.Effect<PreparedFix, FixWorkspaceError>;
    commit(prepared: PreparedFix, message: string): Effect.Effect<CommittedFix, FixWorkspaceError>;
    /** 承認されたあとだけ呼ぶ。PR のブランチが直し始めたときの head のままなら、承認した commit を名指しで push する（force はしない） */
    push(fix: PreparedFix & { readonly commitSha: string }, token: string): Effect.Effect<void, FixWorkspaceError>;
  }
>()("live-todo/desktop/FixWorkspace") {
  /**
   * 古いアプリの作業場所（ConflictWorkspace）を使う。git のデータを作業場所の外に分け、AI が触れていない取り直した git のデータで commit する（ADR-0012）。
   * PR の情報と clone は、利用者の gh のログインで取る（AI には渡さない）
   */
  static readonly live = (root: string) =>
    Layer.effect(
      FixWorkspace,
      Effect.gen(function* () {
        const conflict = yield* ConflictWorkspace;
        const failed = (error: { message: string }) => new FixWorkspaceError({ message: error.message });
        return FixWorkspace.of({
          prepare: (taskId, pullUrl, runId) =>
            isSafeTaskId(taskId) && isSafeTaskId(runId)
              ? conflict.prepare(taskId, pullUrl, { purpose: "fix", runId }).pipe(
                  Effect.map((p) => ({ cwd: p.cwd, repository: p.repository, headRef: p.headRef, headSha: p.headSha })),
                  Effect.mapError(failed),
                )
              : Effect.fail(new FixWorkspaceError({ message: `Task か作業の ID が不正: ${taskId} / ${runId}` })),
          commit: (prepared, message) =>
            conflict
              .commit(prepared.cwd, [], { anyChanges: true, message, repository: prepared.repository, headRef: prepared.headRef, headSha: prepared.headSha })
              .pipe(
                Effect.mapError(failed),
                Effect.flatMap((c) => {
                  // 変えたものを確かめられないなら、push する候補にしない（fail closed）
                  if (c.changed === undefined) return Effect.fail(new FixWorkspaceError({ message: "変えたファイルを確かめられない" }));
                  const refusal = refusalOf(c.changed);
                  if (refusal !== null) return Effect.fail(new FixWorkspaceError({ message: refusal }));
                  return Effect.succeed({ commitSha: c.commitSha, diff: c.diff, files: c.changed.map((file) => file.path) });
                }),
              ),
          push: (fix, token) => conflict.push(fix.cwd, fix.repository, fix.headRef, fix.headSha, fix.commitSha, token).pipe(Effect.mapError(failed)),
        });
      }),
    ).pipe(Layer.provide(ConflictWorkspace.layer(root)), Layer.provide(NodeServices.layer));

  /** 作業場所を用意できない（外に問い合わせない） */
  static readonly none = Layer.succeed(
    FixWorkspace,
    FixWorkspace.of({
      prepare: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
      commit: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
      push: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
    }),
  );
}
