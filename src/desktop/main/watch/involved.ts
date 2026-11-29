import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import type { Account } from "../../../domain/account/account.js";
import { GitHubClient } from "../../../sources/github/github-adapter.js";
import { type GitHubPullRequestSubject, pullRequestChangesRequested, pullRequestChecksFailing, pullRequestFingerprint } from "../../../sources/github/github-watch.js";
import { DocumentStore } from "../../../store/document-store.js";
import type { Observed } from "../ingest/ingestor.js";
import { GitHubScope } from "../sources/gateway.js";
import { githubClient, isTokenRejected, locatePullRequest, rejectTokenOf } from "../sources/pull-request.js";
import { SecretVault } from "../secrets/secret-vault.js";

/** 自分が関わっている開いている対象 1 つ（revision は一覧で分かる更新の値。変わったら予定より前でも確かめる） */
export type InvolvedEntry = { readonly uri: string; readonly revision: string };

/**
 * 関わっている対象を確かめた結果。fingerprint が null のときは、分からない値がある（GitHub が conflict を計算している など）ので、
 * 事実の行を書き換えない（前に確かめた結果を引き継ぐ）
 */
export type Inspection =
  /** tokenRejected: トークンが通らなかったので分からない（アプリがアカウントをつなぎ直しが要るにする） */
  | { readonly kind: "分からない"; readonly tokenRejected?: true }
  | { readonly kind: "消えた" }
  /** version: 中身の版（PR なら head の commit）。Claude Code に頼んだときから元の項目が変わったかを見るのに使う */
  | { readonly kind: "確かめた"; readonly observed: Observed; readonly fingerprint: string | null; readonly version?: string };

/** 見張りが書く事実の取り込みの種類（通知とは別に見えている、と分かるように） */
export const INVOLVED_STREAM = "関わっている";

const SearchItems = Schema.Struct({ items: Schema.Array(Schema.Struct({ html_url: Schema.String, updated_at: Schema.String })) });
const Pull = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  html_url: Schema.String,
  state: Schema.String,
  merged: Schema.optional(Schema.Boolean),
  mergeable: Schema.NullOr(Schema.Boolean),
  user: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
  head: Schema.Struct({ sha: Schema.String }),
  base: Schema.Struct({ repo: Schema.Struct({ full_name: Schema.String }) }),
});
const CheckRuns = Schema.Struct({ check_runs: Schema.Array(Schema.Struct({ status: Schema.String, conclusion: Schema.NullOr(Schema.String) })) });
const Reviews = Schema.Array(
  Schema.Struct({ user: Schema.NullOr(Schema.Struct({ login: Schema.String })), state: Schema.String, commit_id: Schema.NullOr(Schema.String), submitted_at: Schema.optional(Schema.NullOr(Schema.String)) }),
);

const PULL_URI = /^(github:\/\/[^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)$/;

/** 自分が作った PR と、自分にレビュー依頼が来ている PR。どちらかが取れなければ none（一覧から外れたと取り違えないため） */
export const listInvolved = (origin: string) =>
  Effect.gen(function* () {
    const client = yield* GitHubClient;
    const lists = yield* Effect.all([client.searchMyOpenPullRequests, client.searchReviewRequestedPullRequests]).pipe(Effect.flatMap(Effect.forEach((body) => Schema.decodeUnknownEffect(SearchItems)(body))));
    const byUri = new Map<string, InvolvedEntry>();
    for (const item of lists.flatMap((list) => list.items)) {
      const uri = `${origin}${new URL(item.html_url).pathname}`;
      if (!byUri.has(uri)) byUri.set(uri, { uri, revision: item.updated_at });
    }
    return Option.some([...byUri.values()]);
  }).pipe(Effect.orElseSucceed(() => Option.none<ReadonlyArray<InvolvedEntry>>()));

const STATES = { open: "開いている", closed: "閉じた", merged: "マージ済み" } as const;
const CI = { holds: "失敗した", unknown: "実行中", clear: "通った" } as const;

export const inspectPullRequest = (uri: string): Effect.Effect<Inspection, never, GitHubClient> =>
  Effect.gen(function* () {
    const match = PULL_URI.exec(uri);
    if (match === null) return { kind: "分からない" } as Inspection;
    const [, , owner, repo, number] = match as unknown as [string, string, string, string, string];
    const client = yield* GitHubClient;
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${number}`;
    const raw = yield* client.getPullRequest(apiUrl);
    if (Option.isNone(raw)) return { kind: "消えた" } as Inspection;
    const pull = yield* Schema.decodeUnknownEffect(Pull)(raw.value);
    const repository = pull.base.repo.full_name;
    const runs = yield* client.listCheckRuns(repository, pull.head.sha).pipe(Effect.flatMap(Schema.decodeUnknownEffect(CheckRuns)));
    const reviews = yield* client.listReviews(apiUrl).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Reviews)));
    const now = yield* DateTime.now;
    const state = pull.merged === true ? "merged" : pull.state === "closed" ? "closed" : "open";
    // 閉じた PR の conflict は計算されず、もう意味もないので「なし」にする（計算待ちのまま最後の姿を取りこぼさないため）
    const mergeable = state === "open" ? pull.mergeable : true;
    const subject: GitHubPullRequestSubject = {
      apiUrl,
      number: pull.number,
      title: pull.title,
      repository,
      htmlUrl: pull.html_url,
      headSha: pull.head.sha,
      mergeable,
      checkRuns: runs.check_runs,
      reviews: reviews.flatMap((r) => (r.user === null || r.commit_id === null || r.submitted_at == null ? [] : [{ login: r.user.login, state: r.state, commitId: r.commit_id, submittedAt: r.submitted_at }])),
    };
    const trusted = [
      { key: "種類", value: "PullRequest" },
      { key: "状態", value: STATES[state] },
      { key: "リポジトリ", value: repository },
      { key: "conflict", value: mergeable === false ? "あり" : "なし" },
      { key: "CI の結果", value: subject.checkRuns.length === 0 ? "なし" : CI[pullRequestChecksFailing.evaluate(subject, now)] },
      { key: "変更の依頼", value: pullRequestChangesRequested.evaluate(subject, now) === "holds" ? "あり" : "なし" },
    ];
    const observed: Observed = {
      externalId: uri,
      uri,
      url: pull.html_url,
      stream: INVOLVED_STREAM,
      snapshot: { title: pull.title, author: pull.user?.login ?? null, fact: { trusted, body: "" }, sourceUpdatedAt: null },
    };
    return { kind: "確かめた", observed, fingerprint: mergeable === null ? null : JSON.stringify([state, pullRequestFingerprint(subject)]), version: pull.head.sha } as Inspection;
  }).pipe(Effect.catch((error) => Effect.succeed((isTokenRejected(error) ? { kind: "分からない", tokenRejected: true } : { kind: "分からない" }) as Inspection)));

/** 自分が関わっている対象の一覧と、その確かめ方（Source ごとの provider。テストでは差し替える） */
export class InvolvedProvider extends Context.Service<
  InvolvedProvider,
  { list(account: Account): Effect.Effect<Option.Option<ReadonlyArray<InvolvedEntry>>>; inspect(uri: string): Effect.Effect<Inspection> }
>()("live-todo/desktop/InvolvedProvider") {
  /** トークンを持たないので、一覧は取れず、確かめても分からない（外に問い合わせない） */
  static readonly none = Layer.succeed(InvolvedProvider, InvolvedProvider.of({ list: () => Effect.succeed(Option.none()), inspect: () => Effect.succeed({ kind: "分からない" }) }));

  static readonly live =
    Layer.effect(
      InvolvedProvider,
      Effect.gen(function* () {
        const docs = yield* DocumentStore;
        const vault = yield* SecretVault;
        const locate = locatePullRequest(vault, docs);
        const rejectToken = rejectTokenOf(docs);
        return InvolvedProvider.of({
          list: (account) =>
            Effect.gen(function* () {
              const scope = yield* Schema.decodeUnknownEffect(GitHubScope)(account.scope).pipe(Effect.option);
              const token = Option.isSome(scope) ? yield* vault.get(scope.value.secret) : Option.none();
              if (Option.isNone(token)) return Option.none();
              return yield* listInvolved(account.origin).pipe(Effect.provide(githubClient(token.value)));
            }),
          inspect: (uri) =>
            Effect.gen(function* () {
              const target = yield* locate(uri).pipe(Effect.orElseSucceed(() => null));
              if (target === null) return { kind: "分からない" } as Inspection;
              const inspection = yield* inspectPullRequest(uri).pipe(Effect.provide(githubClient(target.token)));
              if (inspection.kind === "分からない" && inspection.tokenRejected === true) yield* rejectToken(uri);
              return inspection;
            }),
        });
      }),
    );
}
