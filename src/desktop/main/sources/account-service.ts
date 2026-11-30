import { Context, DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Account, type AccountSecret, addAccount, connect, removeAccount, restoreAccount } from "../../../domain/account/account.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import type { StoreCorrupted } from "../../../store/task-store.js";
import type { Reply } from "../../shared/api.js";
import { GitHubScope, GmailScope, SlackScope, type SlackSession, SourceGateway } from "./gateway.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { end, notifyFailure, restart, resume, type Sync, SyncError } from "../../../domain/sync/sync.js";
import { lockSync, syncs, syncsOf } from "./syncs.js";

export const accounts = documentsOf("account", Account);

/** 種類ごとの取り込みの段階（id: 取り込みの記録。一度に大量に消えたのを確かめるときに指す）と、知らせる失敗 */
export type SyncView = { id: string; stream: string; status: string; failure?: { reason: string; failures: number } };
/** secret: トークン・セッションを預かっているか（値は返さない）。Gmail のようにアプリが預からないものは null。syncs: 始めた種類の取り込み（取り込む順） */
export type AccountView = { id: string; label: string; origin: string; status: Account["status"]; problem: Account["problem"]; secret: "預かっている" | "まだ" | null; syncs?: ReadonlyArray<SyncView> };

const isSyncError = Schema.is(SyncError);

// トークンが通らないときは、アカウントをつなぎ直しが要るにして、その理由で知らせているので、ここでは重ねて出さない
const syncFailureOf = (record: Sync): Pick<SyncView, "failure"> =>
  record.lastError !== null && isSyncError(record.lastError) && notifyFailure(record.failures, record.lastError) === "知らせる"
    ? { failure: { reason: record.lastError, failures: record.failures } }
    : {};

const user = { kind: "user" } as const;
const app = { kind: "app" } as const;

const resumeSync = (account: Account) =>
  Effect.gen(function* () {
    for (const { id } of yield* syncsOf(account)) {
      yield* lockSync(id)(
        Effect.gen(function* () {
          const record = Option.getOrUndefined(yield* syncs.find(id));
          if (record === undefined) return;
          const now = DateTime.formatIso(yield* DateTime.now);
          if (record.status === "外した") yield* syncs.save(yield* Effect.orDie(restart(record, app, now)));
          else if (record.status === "止めている") yield* syncs.save(yield* Effect.orDie(resume(record, app, now)));
        }),
      );
    }
  });

// 次の回を待って止めると、その間に足し直したときに前の段階（止めている など）が残る
const endSync = (account: Account) =>
  Effect.gen(function* () {
    for (const { id } of yield* syncsOf(account)) {
      yield* lockSync(id)(
        Effect.gen(function* () {
          const record = Option.getOrUndefined(yield* syncs.find(id));
          if (record !== undefined && record.status !== "外した") yield* syncs.save(yield* Effect.orDie(end(record, app)));
        }),
      );
    }
  });
const nameTaken = { ok: false, reason: "その名前は、ほかのアカウントが使っています" } as const;
const KEY = /^[a-z0-9-]+$/;

/** Slack のセッションを預ける名前（トークンと Cookie） */
export const slackSecretsOf = (key: string) => {
  const base = `LIVE_TODO_SECRET_SLACK_${key.replaceAll("-", "_").toUpperCase()}`;
  return { token: `${base}_TOKEN`, cookie: `${base}_COOKIE` };
};
// セッションを送る先なので、Slack のワークスペースのドメインだけを受け付ける（ほかの宛先にトークンを送らせない）
const SLACK_WORKSPACE = /^[a-z0-9-]+(\.enterprise)?\.slack\.com$/;

/** トークンを預ける名前（キーの "-" は "_" に、英字は大文字に。開発用の上書きの環境変数と同じ名前。.env.example の決まり） */
export const githubSecretOf = (key: string) => `LIVE_TODO_SECRET_GITHUB_${key.replaceAll("-", "_").toUpperCase()}_TOKEN`;

const secretsOf = (scope: unknown): ReadonlyArray<string> => {
  if (typeof scope !== "object" || scope === null) return [];
  return [(scope as { secret?: unknown }).secret, (scope as { cookieSecret?: unknown }).cookieSecret].filter((name): name is string => typeof name === "string");
};

const KEYCHAIN_UNAVAILABLE = { ok: false, reason: "この Mac のキーチェーンが使えないため、トークンを預けられません（平文では保存しません）。キーチェーンを使えるようにしてから、もう一度試してください" } as const;
const GITHUB_ENTERED_REJECTED = "トークンが通りません。GitHub でトークンを確かめて、入れ直してください（入れたトークンは預かっていません）";
const GITHUB_STORED_REJECTED = "預かっているトークンが通りません。新しいトークンを入れて、つなぎ直してください";
const isBlank = (value: Redacted.Redacted<string> | undefined): value is undefined => value === undefined || Redacted.value(value).trim() === "";
const enteredOf = (value: Redacted.Redacted<string> | undefined) => (isBlank(value) ? undefined : value);

/** アカウントを足してつなぐ・外す。トークン・セッションは SecretVault に預け、アカウントには預けた名前だけを持つ */
export class AccountService extends Context.Service<
  AccountService,
  {
    list(): Effect.Effect<ReadonlyArray<AccountView>, StoreCorrupted>;
    /** token: 画面で入れたトークン。確かめて通ったときだけ預かる */
    addGitHub(input: { key: string; label: string; token: Redacted.Redacted<string> }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** gws でログインしている Gmail をつなぐ（トークンは gws が持つ） */
    addGmail(input: { key: string; label: string }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** Slack のワークスペースを、画面で入れたブラウザのセッションでつなぐ（ADR-0010）。確かめて通ったときだけ預かる */
    addSlack(input: { key: string; label: string; workspace: string; userAgent: string; token: Redacted.Redacted<string>; cookie: Redacted.Redacted<string> }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    remove(id: string): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** つなぎ直しが要るアカウントを、認証を確かめ直してつなぐ。entered: 入れ直したトークン・セッション（なければ預かっているもので確かめる）。止めていた取り込みは再開する */
    reconnect(id: string, entered?: { token?: Redacted.Redacted<string>; cookie?: Redacted.Redacted<string> }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    connected(): Effect.Effect<ReadonlyArray<Account>, StoreCorrupted>;
  }
>()("live-todo/desktop/AccountService") {
  static readonly layer = Layer.effect(
    AccountService,
    Effect.gen(function* () {
      const gateway = yield* SourceGateway;
      const docs = yield* DocumentStore;
      const vault = yield* SecretVault;
      const viewOf = (account: Account) =>
        Effect.gen(function* () {
          const names = secretsOf(account.scope);
          const secret: AccountView["secret"] = names.length === 0 ? null : (yield* Effect.forEach(names, vault.has)).every(Boolean) ? "預かっている" : "まだ";
          return { id: account.id, label: account.label, origin: account.origin, status: account.status, problem: account.problem, secret } satisfies AccountView as AccountView;
        });
      /** 確かめて通ったものを預ける。預けられなければ false（アカウントはつながない） */
      const putAll = (entries: ReadonlyArray<readonly [string, Redacted.Redacted<string>]>) =>
        Effect.forEach(entries, ([name, value]) => vault.put(name, value), { discard: true }).pipe(Effect.as(true), Effect.catchTag("SecretVaultError", () => Effect.succeed(false)));
      const withDocs = <A, E>(effect: Effect.Effect<A, E, DocumentStore>) => Effect.provideService(effect, DocumentStore, docs);

      const addGitHub = (input: { key: string; label: string; token: Redacted.Redacted<string> }) =>
        Effect.gen(function* () {
          if (!KEY.test(input.key)) return { ok: false, reason: "名前は英小文字・数字・ハイフンで書いてください" } as const;
          const token = enteredOf(input.token);
          if (token === undefined) return { ok: false, reason: "トークンを入れてください" } as const;
          // 預けられないトークンで外に問い合わせない（spec の connect は、確かめる前に断る）
          if (!(yield* vault.canStore)) return KEYCHAIN_UNAVAILABLE;
          const checked = yield* gateway.githubViewer(token).pipe(Effect.result);
          const tokenRejected = { ok: false, reason: GITHUB_ENTERED_REJECTED } as const;
          if (checked._tag === "Failure")
            return checked.failure.reason === "トークンが通らない" ? tokenRejected : ({ ok: false, reason: `GitHub に届きませんでした（${checked.failure.reason}）。少しあとでもう一度足してください` } as const);
          const viewer = checked.success;
          if (Option.isNone(viewer)) return tokenRejected;
          const origin = `github://${viewer.value.login}@github.com`;
          const same = (yield* accounts.all()).find((account) => account.origin === origin);
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ GitHub のアカウントを、もう足しています" } as const;
          // accounts.save は ID で上書きするので、origin の違う同じ ID のアカウントを消してしまう
          if (same === undefined && Option.isSome(yield* accounts.find(`github-${input.key}`))) return nameTaken;
          // 預ける名前は ID から決める（戻すときに新しい名前から決めると、ほかのアカウントが預けた名前と重なりうる）
          const id = same?.id ?? `github-${input.key}`;
          const scope = { kind: "github", secret: githubSecretOf(id.slice("github-".length)), login: viewer.value.login, teams: viewer.value.teams };
          // 外したアカウントと同じ origin なら、前の ID のまま戻す（前の事実・Task・取り込みの続きを引き継ぐ。account.spec）
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id, origin, label: input.label, scope }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope, label: input.label }, user, "いま入れた", "通った"));
          if (!(yield* putAll([[scope.secret, token]]))) return KEYCHAIN_UNAVAILABLE;
          yield* accounts.save(account);
          yield* resumeSync(account);
          return { ok: true, value: yield* viewOf(account) } as const;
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
          const account = yield* Effect.orDie(connect({ ...base, scope, label: input.label }, user, "要らない", "通った"));
          yield* accounts.save(account);
          yield* resumeSync(account);
          return { ok: true, value: yield* viewOf(account) } as const;
        });

      const addSlack = (input: { key: string; label: string; workspace: string; userAgent: string; token: Redacted.Redacted<string>; cookie: Redacted.Redacted<string> }) =>
        Effect.gen(function* () {
          if (!KEY.test(input.key)) return { ok: false, reason: "名前は英小文字・数字・ハイフンで書いてください" } as const;
          const workspace = input.workspace.trim().toLowerCase();
          if (!SLACK_WORKSPACE.test(workspace)) return { ok: false, reason: "ワークスペースのドメインは <名前>.slack.com の形で書いてください" } as const;
          const userAgent = input.userAgent.trim();
          if (userAgent === "") return { ok: false, reason: "セッションを取ったブラウザの User-Agent を書いてください" } as const;
          const token = enteredOf(input.token);
          const cookie = enteredOf(input.cookie);
          if (token === undefined || cookie === undefined) return { ok: false, reason: "ブラウザの Slack のセッション（xoxc- のトークンと d の Cookie）を入れてください" } as const;
          if (!(yield* vault.canStore)) return KEYCHAIN_UNAVAILABLE;
          const origin = `slack://${workspace}`;
          const same = (yield* accounts.all()).find((account) => account.origin === origin);
          const id = same?.id ?? `slack-${input.key}`;
          const secrets = slackSecretsOf(id.slice("slack-".length));
          const scope = { kind: "slack" as const, workspace, userAgent, secret: secrets.token, cookieSecret: secrets.cookie };
          const me = yield* gateway.slackUser(scope, { token, cookie }).pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(me)) return { ok: false, reason: "Slack のセッションが通りません。トークンと Cookie、ワークスペースのドメイン、User-Agent を確かめて、入れ直してください（入れたセッションは預かっていません）" } as const;
          const owned = { ...scope, userId: me.value.userId, team: me.value.team };
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ Slack のワークスペースを、もう足しています" } as const;
          if (same === undefined && Option.isSome(yield* accounts.find(id))) return nameTaken;
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id, origin, label: input.label, scope: owned }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope: owned, label: input.label }, user, "いま入れた", "通った"));
          if (!(yield* putAll([[secrets.token, token], [secrets.cookie, cookie]]))) return KEYCHAIN_UNAVAILABLE;
          yield* accounts.save(account);
          yield* resumeSync(account);
          return { ok: true, value: yield* viewOf(account) } as const;
        });

      type Rechecked = { readonly problem: string } | { readonly secret: AccountSecret; readonly replace: ReadonlyArray<readonly [string, Redacted.Redacted<string>]> };
      /** 預けられるか。入れ直したものがなければ、預かっているものを使うので預けない */
      const secretOf = (entered: boolean): Effect.Effect<AccountSecret> => (entered ? Effect.map(vault.canStore, (ok) => (ok ? "いま入れた" : "預けられない")) : Effect.succeed("預かっている"));

      /** 入れ直したもの（なければ預かっているもの）で、このアカウントのままつなげるか（通らなければ、何をすればよいか） */
      const recheck = (account: Account, entered: { token?: Redacted.Redacted<string>; cookie?: Redacted.Redacted<string> }) =>
        Effect.gen(function* (): Effect.fn.Return<Rechecked> {
          const github = Schema.decodeUnknownOption(GitHubScope)(account.scope);
          if (Option.isSome(github)) {
            const typed = enteredOf(entered.token);
            const secret = yield* secretOf(typed !== undefined);
            if (secret === "預けられない") return { problem: KEYCHAIN_UNAVAILABLE.reason };
            const token = typed ?? Option.getOrUndefined(yield* vault.get(github.value.secret));
            if (token === undefined) return { problem: "トークンを入れてください" };
            const viewer = yield* gateway.githubViewer(token).pipe(Effect.orElseSucceed(() => Option.none()));
            // 別の人のトークンに差し替わっていたら、このアカウントとしてはつながない
            if (!(Option.isSome(viewer) && viewer.value.login === github.value.login)) return { problem: typed === undefined ? GITHUB_STORED_REJECTED : GITHUB_ENTERED_REJECTED };
            return { secret, replace: typed === undefined ? [] : [[github.value.secret, typed]] };
          }
          const gmail = Schema.decodeUnknownOption(GmailScope)(account.scope);
          if (Option.isSome(gmail)) {
            const email = yield* gateway.gmailEmail().pipe(Effect.orElseSucceed(() => Option.none()));
            return Option.isSome(email) && email.value === gmail.value.email ? { secret: "要らない", replace: [] } : { problem: "Gmail を読めません。gws が入っていて、gws auth login でこのアカウントにログインしているか確かめてください" };
          }
          const slack = Schema.decodeUnknownOption(SlackScope)(account.scope);
          if (Option.isSome(slack)) {
            const typedToken = enteredOf(entered.token);
            const typedCookie = enteredOf(entered.cookie);
            const typed = typedToken !== undefined || typedCookie !== undefined;
            const secret = yield* secretOf(typed);
            if (secret === "預けられない") return { problem: KEYCHAIN_UNAVAILABLE.reason };
            // 片方だけ入れ直したときは、もう片方は預かっているものを使う
            const token = typedToken ?? Option.getOrUndefined(yield* vault.get(slack.value.secret));
            const cookie = typedCookie ?? Option.getOrUndefined(yield* vault.get(slack.value.cookieSecret));
            if (token === undefined || cookie === undefined) return { problem: "ブラウザの Slack のセッション（xoxc- のトークンと d の Cookie）を入れてください" };
            const session: SlackSession = { token, cookie };
            const me = yield* gateway.slackUser(slack.value, session).pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isNone(me))
              return {
                problem: typed
                  ? "Slack のセッションが通りません。トークンと Cookie を確かめて、入れ直してください（入れたセッションは預かっていません）"
                  : "預かっている Slack のセッションが通りません。ブラウザの新しいセッション（トークンと Cookie）を入れて、つなぎ直してください",
              };
            // 持ち主を覚えていない（前の版で足した）アカウントは、誰のセッションか比べられないので通さない
            if (slack.value.userId === undefined || slack.value.team === undefined) return { problem: "誰のセッションでつないでいたかが分からないので、つなぎ直せません。外して足し直してください" };
            if (!(me.value.userId === slack.value.userId && me.value.team === slack.value.team)) return { problem: "つないだときと別の人の Slack のセッションです。このアカウントのセッション（トークンと Cookie）を入れてください" };
            const replace: Array<readonly [string, Redacted.Redacted<string>]> = [];
            if (typedToken !== undefined) replace.push([slack.value.secret, typedToken]);
            if (typedCookie !== undefined) replace.push([slack.value.cookieSecret, typedCookie]);
            return { secret, replace };
          }
          return { problem: "このアカウントの種類は、つなぎ直せません" };
        });

      const reconnect = (id: string, entered: { token?: Redacted.Redacted<string>; cookie?: Redacted.Redacted<string> }) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const checked = yield* recheck(found.value, entered);
          if ("problem" in checked) return { ok: false, reason: checked.problem } as const;
          // 確かめているあいだに外された・つなぎ直されたかもしれないので、確かめる前の写しではなく読み直したものをつなぐ
          const current = yield* accounts.find(id);
          if (Option.isNone(current)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          // 止めている取り込みのうち想定外の応答で止めたのは、大量に消えたのを間違いとしたもの（sync.spec の rejectRemoval）だけ。種類ごとに止めるので、どれか 1 つでも止めていればつなぎ直せる
          const stopped = (yield* syncsOf(current.value)).some(({ record }) => record?.status === "止めている" && record.lastError === "想定外の応答") ? "間違いとして止めている" : "止めていない";
          const connected = yield* connect(current.value, user, checked.secret, "通った", stopped).pipe(Effect.result);
          if (connected._tag === "Failure") return { ok: false, reason: connected.failure.reason } as const;
          if (!(yield* putAll(checked.replace))) return KEYCHAIN_UNAVAILABLE;
          yield* accounts.save(connected.success);
          yield* resumeSync(connected.success);
          return { ok: true, value: yield* viewOf(connected.success) } as const;
        });

      const remove = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const removed = yield* removeAccount(found.value, user).pipe(Effect.map((a) => ({ ok: true, value: a }) as const), Effect.catch((e) => Effect.succeed({ ok: false, reason: e.reason } as const)));
          if (!removed.ok) return removed;
          yield* accounts.save(removed.value);
          yield* endSync(removed.value);
          // 外したアカウントのトークン・セッションは消す（account.spec の remove）。足し直すときは入れ直してもらう
          yield* Effect.forEach(secretsOf(removed.value.scope), vault.remove, { discard: true });
          return { ok: true, value: yield* viewOf(removed.value) } as const;
        });

      return AccountService.of({
        list: () =>
          withDocs(
            Effect.gen(function* () {
              return yield* Effect.forEach(yield* accounts.all(), (account) =>
                Effect.gen(function* () {
                  const started = (yield* syncsOf(account)).flatMap(({ id, stream, record }) => (record === undefined ? [] : [{ id, stream, status: record.status ?? "待っている", ...syncFailureOf(record) } satisfies SyncView]));
                  return { ...(yield* viewOf(account)), ...(started.length === 0 ? {} : { syncs: started }) } as AccountView;
                }),
              );
            }),
          ),
        addGitHub: (input) => withDocs(addGitHub(input)),
        addGmail: (input) => withDocs(addGmail(input)),
        addSlack: (input) => withDocs(addSlack(input)),
        remove: (id) => withDocs(remove(id)),
        reconnect: (id, entered) => withDocs(reconnect(id, entered ?? {})),
        connected: () => withDocs(Effect.map(accounts.all(), (all) => all.filter((account) => account.status === "つないでいる"))),
      });
    }),
  );
}
