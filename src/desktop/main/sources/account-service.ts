import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { resume as resumeSync } from "../../../domain/sync/sync.js";
import { Account, addAccount, connect, removeAccount, restoreAccount } from "../../../domain/account/account.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import type { StoreCorrupted } from "../../../store/task-store.js";
import type { Reply } from "../../shared/api.js";
import { GitHubScope, GmailScope, SlackScope, SourceGateway } from "./gateway.js";
import { syncs } from "./syncs.js";

export const accounts = documentsOf("account", Account);

export type AccountView = { id: string; label: string; origin: string; status: Account["status"]; problem: Account["problem"]; secret: string | null; syncStatus?: string };

const user = { kind: "user" } as const;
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

const viewOf = (account: Account): AccountView => ({
  id: account.id,
  label: account.label,
  origin: account.origin,
  status: account.status,
  problem: account.problem,
  secret: typeof account.scope === "object" && account.scope !== null && "secret" in account.scope ? String((account.scope as { secret: unknown }).secret) : null,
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
          const viewer = yield* gateway.githubViewer(secret).pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(viewer)) return { ok: false, reason: `トークンが通りません。.env.local の ${secret} を確かめてください` } as const;
          const origin = `github://${viewer.value.login}@github.com`;
          const scope = { kind: "github", secret, login: viewer.value.login, teams: viewer.value.teams };
          const same = (yield* accounts.all()).find((account) => account.origin === origin);
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ GitHub のアカウントを、もう足しています" } as const;
          // 外したアカウントと同じ origin なら、前の ID のまま戻す（前の事実・Task・取り込みの続きを引き継ぐ。account.spec）
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id: `github-${input.key}`, origin, label: input.label, scope }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope, label: input.label }, user, "通った"));
          yield* accounts.save(account);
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
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id: `gmail-${input.key}`, origin, label: input.label, scope }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope, label: input.label }, user, "通った"));
          yield* accounts.save(account);
          return { ok: true, value: viewOf(account) } as const;
        });

      const addSlack = (input: { key: string; label: string; workspace: string; userAgent: string }) =>
        Effect.gen(function* () {
          if (!KEY.test(input.key)) return { ok: false, reason: "名前は英小文字・数字・ハイフンで書いてください" } as const;
          const workspace = input.workspace.trim().toLowerCase();
          if (!SLACK_WORKSPACE.test(workspace)) return { ok: false, reason: "ワークスペースのドメインは <名前>.slack.com の形で書いてください" } as const;
          const secrets = slackSecretsOf(input.key);
          const scope = { kind: "slack" as const, workspace, userAgent: input.userAgent.trim(), secret: secrets.token, cookieSecret: secrets.cookie };
          const me = yield* gateway.slackUser(scope).pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(me)) return { ok: false, reason: `Slack のセッションが通りません。.env.local の ${secrets.token} と ${secrets.cookie}、ワークスペースのドメイン、User-Agent を確かめてください` } as const;
          const origin = `slack://${workspace}`;
          const same = (yield* accounts.all()).find((account) => account.origin === origin);
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ Slack のワークスペースを、もう足しています" } as const;
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id: `slack-${input.key}`, origin, label: input.label, scope }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope, label: input.label }, user, "通った"));
          yield* accounts.save(account);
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
            return Option.isSome(me) ? null : `Slack のセッションが通りません。.env.local の ${slack.value.secret} と ${slack.value.cookieSecret} を確かめてください`;
          }
          return "このアカウントの種類は、つなぎ直せません";
        });

      const reconnect = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const problem = yield* recheck(found.value);
          if (problem !== null) return { ok: false, reason: problem } as const;
          const connected = yield* connect(found.value, user, "通った").pipe(Effect.result);
          if (connected._tag === "Failure") return { ok: false, reason: connected.failure.reason } as const;
          yield* accounts.save(connected.success);
          const record = yield* syncs.find(id);
          if (Option.isSome(record) && record.value.status === "止めている") yield* syncs.save(yield* Effect.orDie(resumeSync(record.value, { kind: "app" }, DateTime.formatIso(yield* DateTime.now))));
          return { ok: true, value: viewOf(connected.success) } as const;
        });

      const remove = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const removed = yield* removeAccount(found.value, user).pipe(Effect.map((a) => ({ ok: true, value: a }) as const), Effect.catch((e) => Effect.succeed({ ok: false, reason: e.reason } as const)));
          if (!removed.ok) return removed;
          yield* accounts.save(removed.value);
          return { ok: true, value: viewOf(removed.value) } as const;
        });

      return AccountService.of({
        list: () =>
          withDocs(
            Effect.gen(function* () {
              const records = new Map((yield* syncs.all()).map((record) => [record.id, record.status]));
              return (yield* accounts.all()).map((account) => ({ ...viewOf(account), ...(records.has(account.id) ? { syncStatus: records.get(account.id)! } : {}) }));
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
