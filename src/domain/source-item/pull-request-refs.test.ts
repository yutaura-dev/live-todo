import { assert, describe, it } from "@effect/vitest";
import { pullRequestNumbersIn, pullRequestRefsOf, taskPullRequestsOf } from "./pull-request-refs.js";

const item = (input: { uri: string; url?: string | null; title: string; author?: string | null; body?: string }) => ({
  uri: input.uri,
  url: input.url ?? null,
  latest: { title: input.title, author: input.author ?? null, fact: { trusted: [], body: input.body ?? "" } },
});

describe("事実が指す PR（やらないことにした Task と同じ件かを、AI に聞かずに決める識別子）", () => {
  it("PR そのものの事実は、その PR を指す", () => {
    const pr = item({ uri: "github://me@github.com/Acme/App/pull/42", url: "https://github.com/Acme/App/pull/42", title: "Fix login" });
    assert.deepStrictEqual(pullRequestRefsOf(pr), ["acme/app#42"]);
  });

  it("Slack に届く GitHub のレビューのリマインダーは、並んだ PR をすべて指す", () => {
    const reminder = item({
      uri: "slack://acme.slack.com/conversations/C1/1.2",
      title: "#dev: Pending review on acme/app · Manage reminder",
      author: "GitHub",
      body: "GitHub: Pending review on acme/app · Manage reminder\n\n[#42] Fix login (alice)\n2 days stale · Waiting on @me\n[#7] Add tests (bob)\n1 day stale",
    });
    assert.deepStrictEqual(pullRequestRefsOf(reminder), ["acme/app#42", "acme/app#7"]);
  });

  it("リマインダーの見出しがない会話の [#番号] は、どのリポジトリか分からないので PR とみなさない", () => {
    const chat = item({ uri: "slack://acme.slack.com/conversations/C1/1.3", title: "#dev: 雑談", body: "[#42] これ見ました？" });
    assert.deepStrictEqual(pullRequestRefsOf(chat), []);
  });

  it("Issue や PR 以外の事実は、何も指さない", () => {
    const issue = item({ uri: "github://me@github.com/acme/app/issues/7", url: "https://github.com/acme/app/issues/7", title: "ログインできない" });
    assert.deepStrictEqual(pullRequestRefsOf(issue), []);
  });
});

describe("文に書かれた PR の番号", () => {
  it("#番号と pull/番号だけを拾い、日数や件数の数字は拾わない", () => {
    assert.deepStrictEqual(pullRequestNumbersIn("PR #42 をレビューする（2 days stale・3 件）https://github.com/acme/app/pull/7"), ["42", "7"]);
  });
});

describe("Task が扱う PR（リマインダーに並んでいただけの別の PR は入れない）", () => {
  const pr = item({ uri: "github://me@github.com/acme/app/pull/42", title: "Fix login" });
  const reminder = item({ uri: "slack://acme.slack.com/conversations/C1/1.2", title: "#dev: Pending review on acme/app · Manage reminder", body: "[#42] Fix login\n[#7] Add tests" });

  it("PR そのものの事実の PR は、Task の題に番号がなくても扱う", () => {
    assert.deepStrictEqual(taskPullRequestsOf({ title: "ログインを直す", brief: null }, [pr, reminder]), ["acme/app#42"]);
  });

  it("リマインダーに並んだ PR は、Task の題・今の状況に番号が書かれたものだけ扱う", () => {
    assert.deepStrictEqual(taskPullRequestsOf({ title: "PR #42 をレビューして返す", brief: "あなたのレビュー待ち" }, [reminder]), ["acme/app#42"]);
  });

  it("題にも今の状況にも番号がなく、PR そのものの事実もなければ、何も扱わない", () => {
    assert.deepStrictEqual(taskPullRequestsOf({ title: "レビューを返す", brief: null }, [reminder]), []);
  });
});

