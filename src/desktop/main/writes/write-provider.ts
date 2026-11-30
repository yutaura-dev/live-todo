import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { GitHubClient, type GitHubClientError } from "../../../sources/github/github-adapter.js";
import { DocumentStore } from "../../../store/document-store.js";
import { githubClient, isTokenRejected, locatePullRequest, rejectTokenOf } from "../sources/pull-request.js";
import { agentRuns } from "../agent/agent-runs.js";
import { FixWorkspace } from "../agent/fix-workspace.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { inspectPush, PUSH_OPERATION } from "./push-fix.js";

/** 書き込む前に確かめた、今の姿（版・書き込める状態・見せる説明） */
export type Inspection = { ready: "書き込める" | "書き込めない"; version: string | null; summary: string; reason: string | null; detail?: string | null };
/** 書けたか分からない: 書き込み先に届いたかもしれないが、応答を受け取れなかった・読めなかった（断られたとは分からないので、やり直さずに外を確かめる。write.spec） */
export type WriteOutcome = { ok: true } | { ok: false; kind: "権限が足りない" | "書き込み先のエラー" | "書けたか分からない"; message: string };

/** 書き込める操作（Generation の計画の catalog に渡す。ここにないものは計画に書かせない） */
export const WRITE_OPERATIONS = [{ name: "github.merge", label: "PR を merge する", level: "外への書き込み（本番）", description: 'PR を merge する。subjectUri は PR の uri、paramsJson は {"method":"squash"|"merge"|"rebase"}' }] as const;

const MergeParams = Schema.Struct({ method: Schema.Literals(["squash", "merge", "rebase"]) });
const decodeMergeParams = Schema.decodeUnknownOption(MergeParams);
const PARAMS: Record<string, (params: unknown) => Option.Option<unknown>> = { "github.merge": decodeMergeParams };

/** 操作ごとの中身を、その操作の形で読む（計画は LLM の出力なので、形に合わなければ書き込まない。知らない操作も読めない） */
export const paramsOf = (operation: string, params: unknown): Option.Option<unknown> => PARAMS[operation]?.(params) ?? Option.none();

/** merge のリクエストで起きたエラーを読む。GitHub が 4xx で答えたときだけ断られたとし、それ以外は merge できたか分からないとする */
export const mergeOutcomeOf = (error: GitHubClientError): WriteOutcome => {
  if (error._tag === "GitHubRateLimitedError") return { ok: false, kind: "書き込み先のエラー", message: "GitHub のレート制限で merge できませんでした。時間をおいてから、もう一度頼んでください" };
  if (error.status === 401 || error.status === 403) return { ok: false, kind: "権限が足りない", message: "merge する権限がありません。リポジトリの権限を確かめてください" };
  if (error.status !== undefined && error.status >= 400 && error.status < 500) return { ok: false, kind: "書き込み先のエラー", message: "GitHub が merge を断りました。GitHub の画面から確かめてください" };
  return { ok: false, kind: "書けたか分からない", message: "GitHub からの応答を受け取れず、merge できたか分かりません。GitHub の画面で確かめてください" };
};

/** 外へ書き込む口（Source ごとの provider）。承認されたものだけを渡す（呼ぶのは WriteService だけ） */
export class WriteProvider extends Context.Service<
  WriteProvider,
  {
    inspect(subjectUri: string, operation: string, params: unknown): Effect.Effect<Inspection>;
    execute(subjectUri: string, operation: string, params: unknown, version: string | null): Effect.Effect<WriteOutcome>;
  }
>()("live-todo/desktop/WriteProvider") {
  /** client はテストで GitHub に問い合わせないための差し替え口（渡さなければ本物の GitHub に問い合わせる） */
  static readonly live = (options: { readonly client?: (token: Redacted.Redacted<string>) => Layer.Layer<GitHubClient> } = {}) =>
    Layer.effect(
      WriteProvider,
      Effect.gen(function* () {
        const docs = yield* DocumentStore;
        const workspace = yield* FixWorkspace;
        const locate = locatePullRequest(yield* SecretVault, docs);
        const rejectToken = rejectTokenOf(docs);
        const RunRef = Schema.Struct({ runId: Schema.String });
        /** push する直した結果。頼んだ PR を直した、終わった作業のものだけ（ほかの PR を直した結果を push させない） */
        const fixOf = (subjectUri: string, params: unknown) =>
          Effect.gen(function* () {
            const ref = yield* Schema.decodeUnknownEffect(RunRef)(params).pipe(Effect.option);
            if (Option.isNone(ref)) return null;
            const run = yield* agentRuns.find(ref.value.runId).pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isNone(run) || run.value.status !== "終わった" || run.value.subjectUri !== subjectUri || run.value.fix === undefined) return null;
            return run.value.fix;
          }).pipe(Effect.provideService(DocumentStore, docs));
        const client = options.client ?? githubClient;
        const Pull = Schema.Struct({ state: Schema.String, merged: Schema.optional(Schema.Boolean), head: Schema.Struct({ sha: Schema.String }), title: Schema.String });

        const inspect = (subjectUri: string, operation: string, params: unknown): Effect.Effect<Inspection> =>
          Effect.gen(function* () {
            if (operation === PUSH_OPERATION.name) {
              const fix = yield* fixOf(subjectUri, params);
              const target = yield* locate(subjectUri);
              if (fix === null) return { ready: "書き込めない", version: null, summary: "push する", reason: "push する直した結果が見つかりません" } as Inspection;
              if (target === null) return { ready: "書き込めない", version: null, summary: "push する", reason: "この PR のアカウントがつながっていません" } as Inspection;
              return yield* inspectPush(fix, target.apiUrl).pipe(Effect.provide(client(target.token)));
            }
            if (operation !== "github.merge") return { ready: "書き込めない", version: null, summary: operation, reason: "この操作には、まだ対応していません" } as Inspection;
            const target = yield* locate(subjectUri);
            if (target === null) return { ready: "書き込めない", version: null, summary: "merge する", reason: "この PR のアカウントがつながっていません" } as Inspection;
            const decoded = decodeMergeParams(params);
            if (Option.isNone(decoded)) return { ready: "書き込めない", version: null, summary: "merge する", reason: "書き込む中身を読めません" } as Inspection;
            const { method } = decoded.value;
            return yield* Effect.gen(function* () {
              const raw = yield* (yield* GitHubClient).getPullRequest(target.apiUrl);
              if (Option.isNone(raw)) return { ready: "書き込めない", version: null, summary: "merge する", reason: "PR が見つかりません" } as Inspection;
              const pull = yield* Schema.decodeUnknownEffect(Pull)(raw.value);
              const open = pull.state === "open" && pull.merged !== true;
              return {
                ready: open ? "書き込める" : "書き込めない",
                version: pull.head.sha,
                summary: `「${pull.title}」（${target.repository}#${target.number}）を ${method} で merge する`,
                reason: open ? null : "PR がもう開いていません",
              } as Inspection;
            }).pipe(Effect.provide(client(target.token)), Effect.orElseSucceed(() => ({ ready: "書き込めない", version: null, summary: "merge する", reason: "GitHub に問い合わせられませんでした" }) as Inspection));
          });

        const execute = (subjectUri: string, operation: string, params: unknown, version: string | null): Effect.Effect<WriteOutcome> =>
          Effect.gen(function* () {
            const target = yield* locate(subjectUri);
            if (operation === PUSH_OPERATION.name) {
              const fix = yield* fixOf(subjectUri, params);
              // 承認したときの版（PR の head）が、直し始めたときの head と同じときだけ push する
              if (fix === null || target === null || version !== fix.headSha) return { ok: false, kind: "書き込み先のエラー", message: "push する直した結果が見つかりません" } as WriteOutcome;
              return yield* workspace.push(fix, Redacted.value(target.token)).pipe(
                Effect.as({ ok: true } as WriteOutcome),
                Effect.catch((error) => Effect.succeed({ ok: false, kind: "書き込み先のエラー", message: error.message } as WriteOutcome)),
              );
            }
            if (operation !== "github.merge" || target === null || version === null) return { ok: false, kind: "書き込み先のエラー", message: "書き込み先が見つかりません" } as WriteOutcome;
            const decoded = decodeMergeParams(params);
            if (Option.isNone(decoded)) return { ok: false, kind: "書き込み先のエラー", message: "書き込む中身を読めません" } as WriteOutcome;
            const { method } = decoded.value;
            return yield* Effect.gen(function* () {
              return yield* (yield* GitHubClient).mergePullRequest({ repository: target.repository, number: target.number, sha: version, method });
            }).pipe(
              Effect.as({ ok: true } as WriteOutcome),
              Effect.tapError((error) => (isTokenRejected(error) ? rejectToken(subjectUri) : Effect.void)),
              Effect.catch((error) => Effect.succeed(mergeOutcomeOf(error))),
              Effect.provide(client(target.token)),
            );
          });

        return WriteProvider.of({ inspect, execute });
      }),
    );
}
