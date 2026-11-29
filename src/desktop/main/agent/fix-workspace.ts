import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Effect, Layer, Schema } from "effect";
import { ConflictWorkspace } from "../../../core/agent/conflict-workspace.js";

export class FixWorkspaceError extends Schema.TaggedError<FixWorkspaceError>()("FixWorkspaceError", { message: Schema.String }) {}

/** 直す作業の作業場所。headSha は直し始めたときの PR の head（push の前に、ここから動いていないことを確かめる） */
export type PreparedFix = { readonly cwd: string; readonly repository: string; readonly headRef: string; readonly headSha: string };
export type CommittedFix = { readonly commitSha: string; readonly diff: string; readonly files: ReadonlyArray<string> };

export const filesOfDiff = (diff: string) => diff.split("\n").flatMap((line) => /^diff --git a\/.+ b\/(.+)$/.exec(line)?.[1] ?? []);

/** バイナリのファイルを変えた差分か（中身を見て確かめられないので commit しない。読んだものを埋め込んで持ち出させないため） */
export const hasBinaryChange = (diff: string) => diff.split("\n").some((line) => /^Binary files .* differ$/.test(line) || line === "GIT binary patch");

/** パスに使う Task の ID（.. や / で作業場所の外を指させない） */
export const isSafeTaskId = (id: string) => /^[A-Za-z0-9-]+$/.test(id);

/** PR のブランチを取り出した作業場所を用意し、AI が直したあとに手元で commit する（push はしない。ADR-0012） */
export class FixWorkspace extends Context.Service<
  FixWorkspace,
  {
    prepare(taskId: string, pullUrl: string): Effect.Effect<PreparedFix, FixWorkspaceError>;
    commit(prepared: PreparedFix, message: string): Effect.Effect<CommittedFix, FixWorkspaceError>;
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
          prepare: (taskId, pullUrl) =>
            isSafeTaskId(taskId)
              ? conflict.prepare(taskId, pullUrl, { purpose: "fix" }).pipe(
                  Effect.map((p) => ({ cwd: p.cwd, repository: p.repository, headRef: p.headRef, headSha: p.headSha })),
                  Effect.mapError(failed),
                )
              : Effect.fail(new FixWorkspaceError({ message: `Task の ID が不正: ${taskId}` })),
          commit: (prepared, message) =>
            conflict
              .commit(prepared.cwd, [], { anyChanges: true, message, repository: prepared.repository, headRef: prepared.headRef, headSha: prepared.headSha })
              .pipe(
                Effect.mapError(failed),
                Effect.flatMap((c) =>
                  hasBinaryChange(c.diff)
                    ? Effect.fail(new FixWorkspaceError({ message: "バイナリのファイルを変えたので、push する候補にしない" }))
                    : Effect.succeed({ commitSha: c.commitSha, diff: c.diff, files: filesOfDiff(c.diff) }),
                ),
              ),
        });
      }),
    ).pipe(Layer.provide(ConflictWorkspace.layer(root)), Layer.provide(NodeServices.layer));

  /** 作業場所を用意できない（外に問い合わせない） */
  static readonly none = Layer.succeed(
    FixWorkspace,
    FixWorkspace.of({
      prepare: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
      commit: () => Effect.fail(new FixWorkspaceError({ message: "作業場所を用意できない" })),
    }),
  );
}
