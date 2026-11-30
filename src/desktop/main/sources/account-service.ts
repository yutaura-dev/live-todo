import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { Account, addAccount, connect, removeAccount, restoreAccount } from "../../../domain/account/account.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import type { StoreCorrupted } from "../../../store/task-store.js";
import type { Reply } from "../../shared/api.js";
import { GitHubScope, GmailScope, SlackScope, SourceGateway } from "./gateway.js";
import { end, notifyFailure, restart, resume, type Sync, SyncError } from "../../../domain/sync/sync.js";
import { lockSync, syncs } from "./syncs.js";

export const accounts = documentsOf("account", Account);

export type AccountView = { id: string; label: string; origin: string; status: Account["status"]; problem: Account["problem"]; secrets: ReadonlyArray<string>; syncStatus?: string; syncFailure?: { reason: string; failures: number } };

const isSyncError = Schema.is(SyncError);

// トークンが通らないときは、アカウントをつなぎ直しが要るにして、その理由で知らせているので、ここでは重ねて出さない
const syncFailureOf = (record: Sync): Pick<AccountView, "syncFailure"> =>
  record.lastError !== null && isSyncError(record.lastError) && notifyFailure(record.failures, record.lastError) === "知らせる"
    ? { syncFailure: { reason: record.lastError, failures: record.failures } }
    : {};

const user = { kind: "user" } as const;
const app = { kind: "app" } as const;

const resumeSync = (accountId: string) =>
  lockSync(accountId)(
    Effect.gen(function* () {
      const record = Option.getOrUndefined(yield* syncs.find(accountId));
      if (record === undefined) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      if (record.status === "外した") yield* syncs.save(yield* Effect.orDie(restart(record, app, now)));
      else if (record.status === "止めている") yield* syncs.save(yield* Effect.orDie(resume(record, app, now)));
    }),
  );

// 次の回を待って止めると、その間に足し直したときに前の段階（止めている など）が残る
const endSync = (accountId: string) =>
  lockSync(accountId)(
    Effect.gen(function* () {
      const record = Option.getOrUndefined(yield* syncs.find(accountId));
      if (record !== undefined && record.status !== "外した") yield* syncs.save(yield* Effect.orDie(end(record, app)));
    }),
  );
const nameTaken = { ok: false, reason: "その名前は、ほかのアカウントが使っています" } as const;
const KEY = /^[a-z0-9-]+$/;

/** Slack のセッションの、.env.local に書く名前（トークンと Cookie） */
export const slackSecretsOf = (key: string) => {
  const base = `LIVE_TODO_SECRET_SLACK_${key.replaceAll("-", "_").toUpperCase()}`;
  return { token: `${base}_TOKEN`, cookie: `${base}_COOKIE` };
};
// セッションを送る先なので、Slack のワークスペースのドメインだけを受け付ける（ほかの宛先にトークンを送らせない）
const SLACK_WORKSPACE = /^[a-z0-9-]+(\.enterprise)?\.slack\.com$/;

/** .env.local に書くトークンの名前（キーの "-" は "_" に、英字は大文字に。.env.example の決まり） */
export const githubSecretOf = (key: string) => `LIVE_TODO_SECRET_GITHUB_${key.replaceAll("-", "_").toUpperCase()}_TOKEN`;

const secretsOf = (scope: unknown): ReadonlyArray<string> => {
  if (typeof scope !== "object" || scope === null) return [];
  return [(scope as { secret?: unknown }).secret, (scope as { cookieSecret?: unknown }).cookieSecret].filter((name): name is string => typeof name === "string");
};

const viewOf = (account: Account): AccountView => ({
  id: account.id,
  label: account.label,
  origin: account.origin,
  status: account.status,
  problem: account.problem,
  secrets: secretsOf(account.scope),
});

/** アカウントを足してつなぐ・外す（今は GitHub だけ）。トークンは .env.local に置き、ここでは名前だけを持つ */
export class AccountService extends Context.Service<
  AccountService,
  {
    list(): Effect.Effect<ReadonlyArray<AccountView>, StoreCorrupted>;
    addGitHub(input: { key: string; label: string }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** gws でログインしている Gmail をつなぐ（トークンは gws が持つ） */
    addGmail(input: { key: string; label: string }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** Slack のワークスペースを、.env.local のセッションでつなぐ（ADR-0010） */
    addSlack(input: { key: string; label: string; workspace: string; userAgent: string }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    remove(id: string): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** つなぎ直しが要るアカウントを、認証を確かめ直してつなぐ。止めていた取り込みは再開する */
    reconnect(id: string): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    connected(): Effect.Effect<ReadonlyArray<Account>, StoreCorrupted>;
  }
>()("live-todo/desktop/AccountService") {
  static readonly layer = Layer.effect(
    AccountService,
    Effect.gen(function* () {
      const gateway = yield* SourceGateway;
      const docs = yield* DocumentStore;
      const withDocs = <A, E>(effect: Effect.Effect<A, E, DocumentStore>) => Effect.provideService(effect, DocumentStore, docs);

      const addGitHub = (input: { key: string; label: string }) =>
        Effect.gen(function* () {
          if (!KEY.test(input.key)) return { ok: false, reason: "名前は英小文字・数字・ハイフンで書いてください" } as const;
          const secret = githubSecretOf(input.key);
          const checked = yield* gateway.githubViewer(secret).pipe(Effect.result);
          const tokenRejected = { ok: false, reason: `トークンが通りません。.env.local の ${secret} を確かめてください` } as const;
          if (checked._tag === "Failure")
            return checked.failure.reason === "トークンが通らない" ? tokenRejected : ({ ok: false, reason: `GitHub に届きませんでした（${checked.failure.reason}）。少しあとでもう一度足してください` } as const);
          const viewer = checked.success;
          if (Option.isNone(viewer)) return tokenRejected;
          const origin = `github://${viewer.value.login}@github.com`;
          const scope = { kind: "github", secret, login: viewer.value.login, teams: viewer.value.teams };
          const same = (yield* accounts.all()).find((account) => account.origin === origin);
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ GitHub のアカウントを、もう足しています" } as const;
          // accounts.save は ID で上書きするので、origin の違う同じ ID のアカウントを消してしまう
          if (same === undefined && Option.isSome(yield* accounts.find(`github-${input.key}`))) return nameTaken;
          // 外したアカウントと同じ origin なら、前の ID のまま戻す（前の事実・Task・取り込みの続きを引き継ぐ。account.spec）
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id: `github-${input.key}`, origin, label: input.label, scope }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope, label: input.label }, user, "通った"));
          yield* accounts.save(account);
          yield* resumeSync(account.id);
          return { ok: true, value: viewOf(account) } as const;
        });

      const addGmail = (input: { key: string; label: string }) =>
        Effect.gen(function* () {
          if (!KEY.test(input.key)) return { ok: false, reason: "名前は英小文字・数字・ハイフンで書いてください" } as const;
          const email = yield* gateway.gmailEmail().pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(email)) return { ok: false, reason: "Gmail を読めません。gws が入っていて、gws auth login でログインしているか確かめてください" } as const;
          const origin = `gmail://${email.value}`;
          const scope = { kind: "gmail", email: email.value };
          const same = (yield* accounts.all()).find((account) => account.origin === origin);
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ Gmail のアカウントを、もう足しています" } as const;
          if (same === undefined && Option.isSome(yield* accounts.find(`gmail-${input.key}`))) return nameTaken;
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id: `gmail-${input.key}`, origin, label: input.label, scope }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope, label: input.label }, user, "通った"));
          yield* accounts.save(account);
          yield* resumeSync(account.id);
          return { ok: true, value: viewOf(account) } as const;
        });

      const addSlack = (input: { key: string; label: string; workspace: string; userAgent: string }) =>
        Effect.gen(function* () {
          if (!KEY.test(input.key)) return { ok: false, reason: "名前は英小文字・数字・ハイフンで書いてください" } as const;
          const workspace = input.workspace.trim().toLowerCase();
          if (!SLACK_WORKSPACE.test(workspace)) return { ok: false, reason: "ワークスペースのドメインは <名前>.slack.com の形で書いてください" } as const;
          const userAgent = input.userAgent.trim();
          if (userAgent === "") return { ok: false, reason: "セッションを取ったブラウザの User-Agent を書いてください" } as const;
          const secrets = slackSecretsOf(input.key);
          const scope = { kind: "slack" as const, workspace, userAgent, secret: secrets.token, cookieSecret: secrets.cookie };
          const me = yield* gateway.slackUser(scope).pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(me)) return { ok: false, reason: `Slack のセッションが通りません。.env.local の ${secrets.token} と ${secrets.cookie}、ワークスペースのドメイン、User-Agent を確かめてください` } as const;
          const origin = `slack://${workspace}`;
          const owned = { ...scope, userId: me.value.userId, team: me.value.team };
          const same = (yield* accounts.all()).find((account) => account.origin === origin);
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ Slack のワークスペースを、もう足しています" } as const;
          if (same === undefined && Option.isSome(yield* accounts.find(`slack-${input.key}`))) return nameTaken;
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id: `slack-${input.key}`, origin, label: input.label, scope: owned }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope: owned, label: input.label }, user, "通った"));
          yield* accounts.save(account);
          yield* resumeSync(account.id);
          return { ok: true, value: viewOf(account) } as const;
        });

      /** 今の認証で、このアカウントのままつなげるか（通らなければ、何を確かめればよいか） */
      const recheck = (account: Account) =>
        Effect.gen(function* () {
          const github = Schema.decodeUnknownOption(GitHubScope)(account.scope);
          if (Option.isSome(github)) {
            const viewer = yield* gateway.githubViewer(github.value.secret).pipe(Effect.orElseSucceed(() => Option.none()));
            // 別の人のトークンに差し替わっていたら、このアカウントとしてはつながない
            return Option.isSome(viewer) && viewer.value.login === github.value.login ? null : `トークンが通りません。.env.local の ${github.value.secret} を確かめてください`;
          }
          const gmail = Schema.decodeUnknownOption(GmailScope)(account.scope);
          if (Option.isSome(gmail)) {
            const email = yield* gateway.gmailEmail().pipe(Effect.orElseSucceed(() => Option.none()));
            return Option.isSome(email) && email.value === gmail.value.email ? null : "Gmail を読めません。gws が入っていて、gws auth login でこのアカウントにログインしているか確かめてください";
          }
          const slack = Schema.decodeUnknownOption(SlackScope)(account.scope);
          if (Option.isSome(slack)) {
            const me = yield* gateway.slackUser(slack.value).pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isNone(me)) return `Slack のセッションが通りません。.env.local の ${slack.value.secret} と ${slack.value.cookieSecret} を確かめてください`;
            // 持ち主を覚えていない（前の版で足した）アカウントは、誰のセッションか比べられないので通さない
            if (slack.value.userId === undefined || slack.value.team === undefined) return "誰のセッションでつないでいたかが分からないので、つなぎ直せません。外して足し直してください";
            return me.value.userId === slack.value.userId && me.value.team === slack.value.team ? null : `つないだときと別の人の Slack のセッションです。.env.local の ${slack.value.secret} と ${slack.value.cookieSecret} を、このアカウントのものにしてください`;
          }
          return "このアカウントの種類は、つなぎ直せません";
        });

      const reconnect = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const problem = yield* recheck(found.value);
          if (problem !== null) return { ok: false, reason: problem } as const;
          // 確かめているあいだに外された・つなぎ直されたかもしれないので、確かめる前の写しではなく読み直したものをつなぐ
          const current = yield* accounts.find(id);
          if (Option.isNone(current)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const record = Option.getOrUndefined(yield* syncs.find(id));
          // 止めている取り込みのうち想定外の応答で止めたのは、大量に消えたのを間違いとしたもの（sync.spec の rejectRemoval）だけ
          const stopped = record?.status === "止めている" && record.lastError === "想定外の応答" ? "間違いとして止めている" : "止めていない";
          const connected = yield* connect(current.value, user, "通った", stopped).pipe(Effect.result);
          if (connected._tag === "Failure") return { ok: false, reason: connected.failure.reason } as const;
          yield* accounts.save(connected.success);
          yield* resumeSync(id);
          return { ok: true, value: viewOf(connected.success) } as const;
        });

      const remove = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const removed = yield* removeAccount(found.value, user).pipe(Effect.map((a) => ({ ok: true, value: a }) as const), Effect.catch((e) => Effect.succeed({ ok: false, reason: e.reason } as const)));
          if (!removed.ok) return removed;
          yield* accounts.save(removed.value);
          yield* endSync(removed.value.id);
          return { ok: true, value: viewOf(removed.value) } as const;
        });

      return AccountService.of({
        list: () =>
          withDocs(
            Effect.gen(function* () {
              const records = new Map((yield* syncs.all()).map((record) => [record.id, record]));
              return (yield* accounts.all()).map((account): AccountView => {
                const record = records.get(account.id);
                return { ...viewOf(account), ...(record === undefined ? {} : { syncStatus: record.status, ...syncFailureOf(record) }) };
              });
            }),
          ),
        addGitHub: (input) => withDocs(addGitHub(input)),
        addGmail: (input) => withDocs(addGmail(input)),
        addSlack: (input) => withDocs(addSlack(input)),
        remove: (id) => withDocs(remove(id)),
        reconnect: (id) => withDocs(reconnect(id)),
        connected: () => withDocs(Effect.map(accounts.all(), (all) => all.filter((account) => account.status === "つないでいる"))),
      });
    }),
  );
}
