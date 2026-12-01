import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { Task } from "../../../domain/task/task.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { TaskStore } from "../../../store/task-store.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { accounts } from "../sources/account-service.js";
import { GitHubScope } from "../sources/gateway.js";
import { Checkout, FixWorkspace } from "./fix-workspace.js";
import { type Accept, GitHubReader, GitHubReadError } from "./mcp-endpoint.js";

/** 取り出したリポジトリの記録（Task×リポジトリごとに 1 つ）。lastDiff は最後に commit した差分（変えていない作業で同じ commit を作り直さないため） */
const CheckoutRecord = Schema.Struct({ id: Schema.String, checkout: Checkout, lastDiff: Schema.NullOr(Schema.String) });
export const checkoutRecords = documentsOf("agent-checkout", CheckoutRecord);
const recordId = (taskId: string, repository: string) => `${taskId}:${repository}`;

export const checkoutsOf = (taskId: string) => Effect.map(checkoutRecords.all(), (all) => all.filter((record) => record.checkout.taskId === taskId).map((record) => record.checkout));
export const noteCommitted = (checkout: Checkout, diff: string) =>
  Effect.gen(function* () {
    const id = recordId(checkout.taskId, checkout.repository);
    const found = yield* checkoutRecords.find(id);
    if (Option.isSome(found) && found.value.checkout.sha === checkout.sha) yield* checkoutRecords.save({ ...found.value, lastDiff: diff });
  });
export const lastDiffOf = (checkout: Checkout) =>
  Effect.map(checkoutRecords.find(recordId(checkout.taskId, checkout.repository)), (found) => (Option.isSome(found) && found.value.checkout.sha === checkout.sha ? found.value.lastDiff : null));

/**
 * Task のために使う GitHub のトークン。Task の事実の GitHub アカウントを先に、なければつないでいるほかの GitHub アカウント
 * （Slack に貼られた PR を読むときのように、Task に GitHub の事実がなくても GitHub を読みたいことがあるため）
 */
export const githubAccountFor = (task: Task) =>
  Effect.gen(function* () {
    const connected = (yield* accounts.all().pipe(Effect.orElseSucceed(() => []))).filter((account) => account.status === "つないでいる" && account.origin.startsWith("github://"));
    const uris = (yield* (yield* SourceItemStore).findMany(task.sourceItemIds).pipe(Effect.orElseSucceed(() => []))).map((item) => item.uri);
    const owns = (origin: string) => (uris.some((uri) => uri.startsWith(`${origin}/`)) ? 0 : 1);
    return connected.toSorted((a, b) => owns(a.origin) - owns(b.origin));
  });

const tokenFor = (task: Task) =>
  Effect.gen(function* () {
    const vault = yield* SecretVault;
    for (const account of yield* githubAccountFor(task)) {
      const scope = Schema.decodeUnknownOption(GitHubScope)(account.scope);
      if (Option.isNone(scope)) continue;
      const token = yield* vault.get(scope.value.secret);
      if (Option.isSome(token)) return Option.some(token.value);
    }
    return Option.none<Redacted.Redacted<string>>();
  });

const ACCEPT: Record<Accept, string> = { json: "application/vnd.github+json", diff: "application/vnd.github.diff", raw: "application/vnd.github.raw" };
// 会話に収まるよう、長い応答（CI のログなど）は切り詰める
const MAX_CHARS = 100_000;

/** GitHubReader の本体。GitHub を読むのも、リポジトリを取り出すのも、main の中で行う（トークンを Claude Code に渡さない。ADR-0027） */
export const GitHubReaderLive = Layer.effect(
  GitHubReader,
  Effect.gen(function* () {
    const tasks = yield* TaskStore;
    const items = yield* SourceItemStore;
    const vault = yield* SecretVault;
    const docs = yield* DocumentStore;
    const workspace = yield* FixWorkspace;
    const http = yield* HttpClient.HttpClient;
    const provided = <A, E>(effect: Effect.Effect<A, E, DocumentStore | SourceItemStore | SecretVault>) =>
      effect.pipe(Effect.provideService(DocumentStore, docs), Effect.provideService(SourceItemStore, items), Effect.provideService(SecretVault, vault));
    const taskOf = (taskId: string) =>
      tasks.find(taskId).pipe(
        Effect.orElseSucceed(() => Option.none<Task>()),
        Effect.flatMap((found) => (Option.isSome(found) ? Effect.succeed(found.value) : Effect.fail(new GitHubReadError({ message: "この Task は見つかりません" })))),
      );

    const get = (taskId: string, path: string, accept: Accept) =>
      Effect.gen(function* () {
        const task = yield* taskOf(taskId);
        const token = yield* provided(tokenFor(task));
        const request = HttpClientRequest.get(`https://api.github.com${path}`).pipe(
          HttpClientRequest.setHeaders({
            accept: ACCEPT[accept],
            "user-agent": "live-todo",
            "x-github-api-version": "2022-11-28",
            ...(Option.isSome(token) ? { authorization: `Bearer ${Redacted.value(token.value)}` } : {}),
          }),
        );
        const response = yield* http.execute(request).pipe(Effect.mapError(() => new GitHubReadError({ message: "GitHub に問い合わせられませんでした" })));
        const text = yield* response.text.pipe(Effect.mapError(() => new GitHubReadError({ message: "GitHub の応答を読めませんでした" })));
        if (response.status >= 400) return yield* new GitHubReadError({ message: `GitHub が ${response.status} を返しました: ${text.slice(0, 500)}` });
        return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n…（${text.length} 文字のうち、先頭の ${MAX_CHARS} 文字で切り詰めました）` : text;
      });

    const checkout = (taskId: string, target: { repository: string; ref: string | null; pullRequest: number | null }) =>
      Effect.gen(function* () {
        yield* taskOf(taskId);
        const id = recordId(taskId, target.repository);
        const found = yield* checkoutRecords.find(id).pipe(Effect.orElseSucceed(() => Option.none()));
        // 同じもの（指定なし・同じブランチ・同じ PR）を頼まれたら、取り出し直さない（取り出し直すと、直している途中の変更を消すため）
        if (Option.isSome(found)) {
          const current = found.value.checkout;
          const same = target.pullRequest !== null ? current.pullRequest === target.pullRequest : target.ref === null || (current.pullRequest === null && current.ref === target.ref);
          if (same) return { path: current.cwd, ref: current.ref, sha: current.sha };
        }
        const out = yield* workspace.checkout(taskId, target).pipe(Effect.mapError((error) => new GitHubReadError({ message: error.message })));
        yield* checkoutRecords.save({ id, checkout: out, lastDiff: null }).pipe(Effect.orDie);
        return { path: out.cwd, ref: out.ref, sha: out.sha };
      }).pipe(Effect.provideService(DocumentStore, docs));

    return GitHubReader.of({ get, checkout });
  }),
);
