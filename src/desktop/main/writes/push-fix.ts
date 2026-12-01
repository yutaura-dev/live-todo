import { Effect, Option, Schema } from "effect";
import { GitHubClient } from "../../../sources/github/github-adapter.js";
import type { Inspection } from "./write-provider.js";

/** 直した内容を PR のブランチに push する（Claude Code が PR のブランチを取り出して直したときに、アプリが計画に足す。Generation の計画には書かせない） */
export const PUSH_OPERATION = {
  name: "github.push",
  label: "直した内容を PR のブランチに push する",
  level: "外への書き込み（本番）",
  description: "Claude Code が直した commit を、PR のブランチに push する",
} as const;

/** 直した内容で draft の PR を作る（PR のブランチではないところを直したとき。新しいブランチに push してから PR を作る。ADR-0027） */
export const OPEN_PULL_REQUEST_OPERATION = {
  name: "github.pull_request.draft",
  label: "直した内容で draft の PR を作る",
  level: "外への書き込み（下書き）",
  description: "Claude Code が直した commit を新しいブランチに push し、draft の PR を作る",
} as const;

export type FixRecord = { readonly cwd: string; readonly repository: string; readonly headRef: string; readonly headSha: string; readonly commitSha: string; readonly files: ReadonlyArray<string> };

const Pull = Schema.Struct({ state: Schema.String, merged: Schema.optional(Schema.Boolean), title: Schema.String, number: Schema.Number, head: Schema.Struct({ sha: Schema.String }) });

/** GitHub に PR の今の head を問い合わせて、push してよいかを確かめる。問い合わせられなければ書き込めない（fail closed） */
export const inspectPush = (fix: FixRecord & { readonly diff: string }, apiUrl: string): Effect.Effect<Inspection, never, GitHubClient> =>
  Effect.gen(function* () {
    const raw = yield* (yield* GitHubClient).getPullRequest(apiUrl);
    if (Option.isNone(raw)) return { ready: "書き込めない", version: null, summary: "push する", reason: "PR が見つかりません" } as Inspection;
    const pull = yield* Schema.decodeUnknownEffect(Pull)(raw.value);
    return pushInspection(fix, { title: pull.title, number: pull.number, head: pull.head.sha, open: pull.state === "open" && pull.merged !== true });
  }).pipe(Effect.orElseSucceed(() => ({ ready: "書き込めない", version: null, summary: "push する", reason: "GitHub に問い合わせられませんでした" }) as Inspection));

/** push してよいか。直し始めたときの head から PR のブランチが動いていたら、上書きしないよう書き込めないにする（force はしない） */
export const pushInspection = (fix: FixRecord & { readonly diff: string }, pull: { title: string; number: number; head: string; open: boolean }): Inspection => {
  const summary = `「${pull.title}」（${fix.repository}#${pull.number}）の ${fix.headRef} に、直した commit ${fix.commitSha.slice(0, 7)} を push する（${fix.files.join(", ")}）`;
  const detail = fix.diff;
  if (!pull.open) return { ready: "書き込めない", version: pull.head, summary, reason: "PR がもう開いていません", detail };
  if (pull.head !== fix.headSha) return { ready: "書き込めない", version: pull.head, summary, reason: "直し始めたあとに PR のブランチが進みました。もう一度直してください", detail };
  return { ready: "書き込める", version: pull.head, summary, reason: null, detail };
};
