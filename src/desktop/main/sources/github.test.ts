import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { GitHubClient, type GitHubItem, GitHubRequestError } from "../../../sources/github/github-adapter.js";
import { gitHubClientStub } from "../../../sources/github/test-client.js";
import { fetchGitHubWith, githubObserved, observedChangeOf, viewerOf } from "./github.js";

const item: GitHubItem = {
  externalId: "https://api.github.com/repos/acme/app/pulls/42",
  reason: "review_requested",
  subjectType: "PullRequest",
  title: "Fix login",
  repository: "acme/app",
  htmlUrl: "https://github.com/acme/app/pull/42",
  state: "open",
  updatedAt: "2026-11-28T00:00:00Z",
  author: "alice",
  bodyExcerpt: "見てください",
  requestedReviewers: ["me"],
  requestedTeams: [],
};
const viewer = { login: "me", teams: [] as string[] };

describe("GitHub の通知を、Source を知らない事実の形にする", () => {
  it("通知の対象が GitHub で見つからない（404・410）のは、削除されたとして消す（source-item.spec の消えた理由）", () => {
    assert.deepStrictEqual(observedChangeOf({ kind: "removed", externalId: item.externalId }, "github://me@github.com", viewer), { kind: "removed", externalId: item.externalId, reason: "削除された" });
  });

  it("uri はアカウントの origin に、PR のパスを続けたもの", () => {
    const observed = githubObserved(item, "github://me@github.com", viewer);
    assert.deepStrictEqual({ uri: observed.uri, url: observed.url, externalId: observed.externalId, stream: observed.stream }, {
      uri: "github://me@github.com/acme/app/pull/42",
      url: "https://github.com/acme/app/pull/42",
      externalId: "https://api.github.com/repos/acme/app/pulls/42",
      stream: "通知",
    });
  });

  it("アプリが書く行は、値がなくても書き、状態は Source の言葉で書く。本文は外の人の文として分ける", () => {
    const observed = githubObserved(item, "github://me@github.com", viewer);
    assert.deepStrictEqual(observed.snapshot.fact, {
      trusted: [
        { key: "種類", value: "PullRequest" },
        { key: "状態", value: "開いている" },
        { key: "通知の理由", value: "レビューを頼まれた" },
        { key: "リポジトリ", value: "acme/app" },
        { key: "あなたへのレビュー依頼", value: "あり" },
      ],
      body: "見てください",
    });
    assert.strictEqual(observed.snapshot.author, "alice");
  });

  it("所属するチームへのレビュー依頼も、あなたへのレビュー依頼として書く", () => {
    const observed = githubObserved({ ...item, requestedReviewers: [], requestedTeams: ["acme/web"] }, "github://me@github.com", { login: "me", teams: ["acme/web"] });
    assert.deepStrictEqual(observed.snapshot.fact.trusted.at(-1), { key: "あなたへのレビュー依頼", value: "あり（チーム acme/web）" });
  });

  it("マージされた PR は、マージ済みと書く", () => {
    assert.deepStrictEqual(githubObserved({ ...item, state: "merged", requestedReviewers: [] }, "github://me@github.com", viewer).snapshot.fact.trusted.slice(1, 2), [{ key: "状態", value: "マージ済み" }]);
  });
});

describe("最新のコメントを本文に足す（コメントでの依頼は説明文に書かれないため）", () => {
  const comment = { author: "bob", body: "@me ここ直してもらえますか", createdAt: "2026-11-28T01:00:00Z" };
  const closedLine = (observed: ReturnType<typeof githubObserved>) => observed.snapshot.fact.trusted.find((line) => line.key === "閉じたあとのコメント");
  const merged = { ...item, state: "merged" as const, closedAt: "2026-11-28T00:30:00Z" };

  it("最新のコメントがあれば、説明文に続けて、書いた人ごとに区切って本文に入れる", () => {
    const observed = githubObserved({ ...item, latestComment: comment }, "github://me@github.com", viewer);
    assert.strictEqual(observed.snapshot.fact.body, "alice: 見てください\n---\nbob: @me ここ直してもらえますか");
  });

  it("最新のコメントがなければ、本文は説明文のまま", () => {
    assert.strictEqual(githubObserved(item, "github://me@github.com", viewer).snapshot.fact.body, "見てください");
  });

  it("説明文が空でコメントだけあるときは、コメントだけを本文に入れる", () => {
    const { bodyExcerpt: _, ...withoutBody } = item;
    assert.strictEqual(githubObserved({ ...withoutBody, latestComment: comment }, "github://me@github.com", viewer).snapshot.fact.body, "bob: @me ここ直してもらえますか");
  });

  it("説明文もコメントも長いときは、本文全体を上限に収め、コメントの冒頭は残す", () => {
    const body = githubObserved({ ...item, bodyExcerpt: "あ".repeat(1000), latestComment: { ...comment, body: "い".repeat(1000) } }, "github://me@github.com", viewer).snapshot.fact.body;
    assert.isAtMost(body.length, 1000);
    assert.include(body, "bob: いいい");
  });

  it("閉じたあとにほかの人が書いたコメントがあれば、閉じたあとのコメントをありと書く", () => {
    assert.deepStrictEqual(closedLine(githubObserved({ ...merged, latestComment: comment }, "github://me@github.com", viewer)), { key: "閉じたあとのコメント", value: "あり" });
  });

  it("最新のコメントが閉じる前のものなら、閉じたあとのコメントはなし", () => {
    const closed = { ...item, state: "closed" as const, closedAt: "2026-11-28T02:00:00Z", latestComment: comment };
    assert.deepStrictEqual(closedLine(githubObserved(closed, "github://me@github.com", viewer)), { key: "閉じたあとのコメント", value: "なし" });
  });

  it("閉じたあとのコメントを本人が書いたなら、閉じたあとのコメントはなし（本人がほかの人に頼んだことを、本人への依頼と取り違えないため）", () => {
    assert.deepStrictEqual(closedLine(githubObserved({ ...merged, latestComment: { ...comment, author: "me" } }, "github://me@github.com", viewer)), { key: "閉じたあとのコメント", value: "なし" });
  });

  it("閉じたあとのコメントを bot が書いたなら、閉じたあとのコメントはなし", () => {
    assert.deepStrictEqual(closedLine(githubObserved({ ...merged, latestComment: { ...comment, author: "deploy-bot[bot]" } }, "github://me@github.com", viewer)), { key: "閉じたあとのコメント", value: "なし" });
  });

  it("書いた時刻が分からないコメントは、閉じたあとのものと見る（閉じたあとの依頼を見落とさないため）", () => {
    const { createdAt: _, ...undated } = comment;
    assert.deepStrictEqual(closedLine(githubObserved({ ...merged, latestComment: undated }, "github://me@github.com", viewer)), { key: "閉じたあとのコメント", value: "あり" });
  });

  it("閉じていてコメントがなければ、閉じたあとのコメントはなし", () => {
    assert.deepStrictEqual(closedLine(githubObserved(merged, "github://me@github.com", viewer)), { key: "閉じたあとのコメント", value: "なし" });
  });

  it("開いている PR には、閉じたあとのコメントの行を書かない", () => {
    assert.isUndefined(closedLine(githubObserved({ ...item, latestComment: comment }, "github://me@github.com", viewer)));
  });
});

describe("取り込むときに、通知が指す最新のコメントを取りに行く", () => {
  const PULL_URL = "https://api.github.com/repos/acme/app/pulls/42";
  const COMMENT_URL = "https://api.github.com/repos/acme/app/issues/comments/555";
  const notification = {
    id: "1001",
    reason: "mention",
    updated_at: "2026-11-28T01:00:00Z",
    subject: { title: "Fix login", url: PULL_URL, latest_comment_url: COMMENT_URL, type: "PullRequest" },
    repository: { full_name: "acme/app", html_url: "https://github.com/acme/app" },
  };
  const pull = { state: "closed", merged: true, closed_at: "2026-11-28T00:30:00Z", html_url: "https://github.com/acme/app/pull/42", body: "見てください", user: { login: "alice" } };

  it.effect("コメントの本文と、閉じたあとに書かれたかを事実に書く", () =>
    Effect.gen(function* () {
      const { changes } = yield* fetchGitHubWith({ origin: "github://me@github.com", viewer, cursor: null }).pipe(
        Effect.provideService(
          GitHubClient,
          gitHubClientStub({
            listNotifications: () => Effect.succeed({ notifications: [notification], truncated: false }),
            getSubject: () => Effect.succeed(Option.some(pull)),
            getComment: (url) => Effect.succeed(url === COMMENT_URL ? Option.some({ body: "マージしました。確認お願いします", user: { login: "ito" }, created_at: "2026-11-28T01:00:00Z" }) : Option.none()),
          }),
        ),
      );
      const [change] = changes;
      assert.strictEqual(change?.kind, "upserted");
      if (change?.kind !== "upserted") return;
      assert.strictEqual(change.item.snapshot.fact.body, "alice: 見てください\n---\nito: マージしました。確認お願いします");
      assert.deepInclude(change.item.snapshot.fact.trusted, { key: "閉じたあとのコメント", value: "あり" });
    }));
});

const clientWith = (getViewer: GitHubClient["Service"]["getViewer"]) => GitHubClient.of({ getViewer, listMyTeams: Effect.succeed(["acme/web"]) } as unknown as GitHubClient["Service"]);

describe("トークンの持ち主を確かめる", () => {
  it.effect("通れば、持ち主と所属するチームを返す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* viewerOf, Option.some({ login: "me", teams: ["acme/web"] }));
    }).pipe(Effect.provideService(GitHubClient, clientWith(Effect.succeed({ login: "me" })))));

  it.effect("401 なら、トークンが通らないとして none を返す", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* viewerOf, Option.none());
    }).pipe(Effect.provideService(GitHubClient, clientWith(Effect.fail(new GitHubRequestError({ message: "x", status: 401 }))))));

  it.effect("GitHub に届かなかったら、トークンのせいにせず失敗を返す", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(viewerOf);
      assert.deepStrictEqual(result._tag === "Failure" ? result.failure._tag : result._tag, "GitHubRequestError");
    }).pipe(Effect.provideService(GitHubClient, clientWith(Effect.fail(new GitHubRequestError({ message: "x" }))))));
});
