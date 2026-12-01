import type { SourceItem } from "./source-item.js";

type Readable = Pick<SourceItem, "uri" | "url"> & { readonly latest: Pick<SourceItem["latest"], "title" | "fact"> };

const PULL_PATH = /github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i;
const REMINDER_HEADING = /Pending review on ([\w.-]+)\/([\w.-]+)/i;
const REMINDER_ENTRY = /^\[#(\d+)\]/gm;

const PR_NUMBER = /#(\d+)|\/pull\/(\d+)/g;

const refOf = (owner: string, repo: string, number: string) => `${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`;
const numberOf = (ref: string) => ref.slice(ref.lastIndexOf("#") + 1);

/** 文に書かれた PR の番号（`#番号`・`/pull/番号` の形だけ。日数・件数のような数字を番号と取り違えないため） */
export const pullRequestNumbersIn = (text: string): ReadonlyArray<string> => [...text.matchAll(PR_NUMBER)].map((match) => (match[1] ?? match[2])!);

/**
 * 事実が指す PR（`owner/repo#番号`）。やらないことにした Task と同じ件かを、AI に聞かずに識別子で決めるために使う（routing.spec の判定 1）。
 * リマインダーの見出しのない [#番号] は読まない: どのリポジトリの番号か分からず、別の PR と取り違えるため。
 * 本文は外の人も書けるが、読み違えても「やらないことにした Task と同じ作業か」を判定 2 で確かめてから持たせるだけなので、新しい依頼が黙って消えることはない
 */
export const pullRequestRefsOf = (item: Readable): ReadonlyArray<string> => {
  const own = PULL_PATH.exec(item.uri) ?? (item.url === null ? null : PULL_PATH.exec(item.url));
  if (own !== null) return [refOf(own[1]!, own[2]!, own[3]!)];
  const heading = REMINDER_HEADING.exec(item.latest.title) ?? REMINDER_HEADING.exec(item.latest.fact.body);
  if (heading === null) return [];
  const numbers = [...item.latest.fact.body.matchAll(REMINDER_ENTRY)].map((match) => match[1]!);
  return [...new Set(numbers)].map((number) => refOf(heading[1]!, heading[2]!, number));
};

/** PR そのものの事実（GitHub の PR の通知・見張り）か */
const isPullRequestItself = (item: Readable) => PULL_PATH.test(item.uri) || (item.url !== null && PULL_PATH.test(item.url));

/**
 * Task が扱う PR。PR そのものの事実の PR と、Task が持つ事実が指す PR のうち Task の題・今の状況に番号が書かれたもの。
 * Task が持つ事実が指す PR をすべて使わない理由: リマインダーには PR がいくつも並ぶので、一度持っただけで並んでいた別の PR まで同じ件になり、一致が次々に広がる
 */
export const taskPullRequestsOf = (task: { readonly title: string; readonly brief: string | null }, facts: ReadonlyArray<Readable>): ReadonlyArray<string> => {
  const mentioned = pullRequestNumbersIn(`${task.title} ${task.brief ?? ""}`);
  const refs = facts.flatMap((fact) => (isPullRequestItself(fact) ? pullRequestRefsOf(fact) : pullRequestRefsOf(fact).filter((ref) => mentioned.includes(numberOf(ref)))));
  return [...new Set(refs)];
};
