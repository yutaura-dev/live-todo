import { DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { BODY_EXCERPT_LENGTH, GitHubClient, type GitHubItem, GitHubResponseError, makeGitHubAdapter } from "../../../sources/github/github-adapter.js";
import { GitHubClientLive } from "../../../sources/github/github-client-live.js";
import type { SourceChange } from "../../../core/sync/source-change.js";
import type { Observed, ObservedChange } from "../ingest/ingestor.js";

const STATES: Record<GitHubItem["state"], string> = { open: "開いている", closed: "閉じた", merged: "マージ済み", unknown: "分からない" };
const REASONS: Record<string, string> = {
  review_requested: "レビューを頼まれた",
  assign: "担当にされた",
  mention: "メンションされた",
  team_mention: "チームがメンションされた",
  author: "自分が作った",
  comment: "コメントがついた",
  ci_activity: "CI の結果",
  state_change: "状態が変わった",
  subscribed: "ウォッチしている",
};

export type GitHubViewer = { login: string; teams: ReadonlyArray<string> };

const reviewRequest = (item: GitHubItem, viewer: GitHubViewer) => {
  if (item.requestedReviewers === undefined && item.requestedTeams === undefined) return "なし";
  if ((item.requestedReviewers ?? []).includes(viewer.login)) return "あり";
  const team = (item.requestedTeams ?? []).find((t) => viewer.teams.includes(t));
  return team === undefined ? "なし" : `あり（チーム ${team}）`;
};

const epochOf = (iso: string) => Option.match(DateTime.make(iso), { onNone: () => null, onSome: DateTime.toEpochMillis });

const isBot = (login: string) => login.endsWith("[bot]");

/**
 * 閉じたあとに、ほかの人が書いたコメントか。本人や bot のコメントは数えない（本人がほかの人に頼んだこと・bot の通知を、本人への依頼と取り違えないため）。
 * 閉じた時刻か書いた時刻が読めなければ、閉じたあとと見る（閉じたあとの依頼を見落とすより、閉じる前の依頼を判定に読ませるほうが害が小さいため）
 */
const commentedAfterClose = (item: GitHubItem, viewer: GitHubViewer) => {
  const comment = item.latestComment;
  if (comment === undefined || comment.author === viewer.login || isBot(comment.author)) return false;
  const closed = item.closedAt === undefined ? null : epochOf(item.closedAt);
  const written = comment.createdAt === undefined ? null : epochOf(comment.createdAt);
  return closed === null || written === null || written >= closed;
};

/**
 * 先に最新のコメントの分を取る（判定に効くのは最新の依頼のほうが多いため）。
 * コメントがなければ説明文のまま返し、前から取り込んでいる事実の本文を変えない（取り込み直すのは新しい通知が来た件だけなので、一斉には変わらない）
 */
const COMMENT_SHARE = BODY_EXCERPT_LENGTH / 2;
const bodyOf = (item: GitHubItem) => {
  const description = item.bodyExcerpt ?? "";
  const comment = item.latestComment;
  if (comment === undefined) return description;
  const commentPart = `${comment.author}: ${comment.body}`.slice(0, description === "" ? BODY_EXCERPT_LENGTH : COMMENT_SHARE);
  if (description === "") return commentPart;
  const separator = "\n---\n";
  const head = `${item.author ?? "unknown"}: `;
  const room = Math.max(0, BODY_EXCERPT_LENGTH - commentPart.length - separator.length - head.length);
  return `${head}${description.slice(0, room)}${separator}${commentPart}`;
};

/** GitHub の 1 件を、Source を知らない事実の形にする。自分に関わる結論（レビュー依頼があるか）はアプリが決めて 1 行で書く */
export function githubObserved(item: GitHubItem, origin: string, viewer: GitHubViewer): Observed {
  const closed = item.state === "merged" || item.state === "closed";
  const path = item.htmlUrl.replace(/^https:\/\/github\.com/, "");
  return {
    externalId: item.externalId,
    uri: `${origin}${path}`,
    url: item.htmlUrl,
    stream: "通知",
    snapshot: {
      title: item.title,
      author: item.author ?? null,
      fact: {
        trusted: [
          { key: "種類", value: item.subjectType },
          { key: "状態", value: STATES[item.state] },
          { key: "通知の理由", value: REASONS[item.reason] ?? item.reason },
          { key: "リポジトリ", value: item.repository },
          { key: "あなたへのレビュー依頼", value: reviewRequest(item, viewer) },
          ...(closed ? [{ key: "閉じたあとのコメント", value: commentedAfterClose(item, viewer) ? "あり" : "なし" }] : []),
        ],
        body: bodyOf(item),
      },
      sourceUpdatedAt: item.updatedAt,
    },
  };
}

const Viewer = Schema.Struct({ login: Schema.String });

const clientLayer = (token: string) => GitHubClientLive({ token: Redacted.make(token) }).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * トークンの持ち主を確かめる（つなぐときの認証の確かめ）。401 なら none。
 * ネットワーク・回数の上限・5xx は失敗のまま返す（none に潰すと、トークンは正しいのに、入れ直すよう案内してしまうため）
 */
export const viewerOf = Effect.gen(function* () {
  const client = yield* GitHubClient;
  const login = yield* client.getViewer.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Viewer)),
    Effect.mapError((error) => (error._tag === "SchemaError" ? new GitHubResponseError({ message: "自分のアカウントの形が想定と違う" }) : error)),
  );
  // チームはトークンに read:org がないと取れない。取れなくても、つなぐことはできる
  const teams = yield* client.listMyTeams.pipe(Effect.orElseSucceed(() => []));
  return Option.some<GitHubViewer>({ login: login.login, teams });
}).pipe(Effect.catchTag("GitHubRequestError", (error) => (error.status === 401 ? Effect.succeed(Option.none<GitHubViewer>()) : Effect.fail(error))));

export const githubViewer = (token: string) => viewerOf.pipe(Effect.provide(clientLayer(token)));

/** Adapter が消えたとするのは、通知の対象が GitHub で見つからない（404・410）ときだけなので、削除されたとする */
export const observedChangeOf = (change: SourceChange<GitHubItem>, origin: string, viewer: GitHubViewer): ObservedChange =>
  change.kind === "upserted" ? { kind: "upserted", item: githubObserved(change.item, origin, viewer) } : { kind: "removed", externalId: change.externalId, reason: "削除された" };

/** GitHub の通知を、カーソルから先の変化として取る（Adapter はそのまま使う） */
const RepositoryList = Schema.Array(Schema.Struct({ full_name: Schema.String }));

/** トークンで見えるリポジトリの名前（取り込む範囲を決めるときに、当てはまる数を見せるため）。取れなければ none */
export const githubRepositories = (token: string) =>
  Effect.gen(function* () {
    const listed = yield* (yield* GitHubClient).listMyRepositories;
    return Option.map(Schema.decodeUnknownOption(RepositoryList)(listed.repositories), (list) => list.map((repository) => repository.full_name));
  }).pipe(Effect.provide(clientLayer(token)), Effect.orElseSucceed(() => Option.none<ReadonlyArray<string>>()));

/** repositories: 取り込むリポジトリの形（owner/repo・owner/*）。なければ、自分が関わるものすべて */
export const fetchGitHubWith = (input: { origin: string; viewer: GitHubViewer; cursor: unknown; repositories?: ReadonlyArray<string> | undefined }) =>
  Effect.gen(function* () {
    const adapter = yield* makeGitHubAdapter({ initialLookbackDays: 7, fetchLatestComment: true, ...(input.repositories === undefined ? {} : { repositoryFilter: { include: input.repositories } }) });
    const result = yield* adapter.fetchChanges((input.cursor ?? null) as never);
    const changes = result.changes.map((change) => observedChangeOf(change, input.origin, input.viewer));
    return { changes, nextCursor: result.nextCursor as unknown };
  });

export const fetchGitHub = (input: { token: string; origin: string; viewer: GitHubViewer; cursor: unknown; repositories?: ReadonlyArray<string> | undefined }) =>
  fetchGitHubWith(input).pipe(Effect.provide(clientLayer(input.token)));
