import { Context, DateTime, Effect, Layer, Option, Redacted, Ref, Result, Schema } from "effect";
import { Account, type AccountSecret, addAccount, changeScope as changeAccountScope, connect, removeAccount, restoreAccount } from "../../../domain/account/account.js";
import { isRepositoryPattern, makeRepositoryFilter } from "../../../sources/github/repository-filter.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { toAccount, writes } from "../writes/writes.js";
import { forgetAccountLimits } from "../writes/autonomy.js";
import { SlackLogin } from "./slack-login.js";
import { DocumentStore, documentsOf } from "../../../store/document-store.js";
import type { StoreCorrupted } from "../../../store/task-store.js";
import type { Reply } from "../../shared/api.js";
import type { GitHubViewer } from "./github.js";
import { GitHubScope, GmailScope, SlackScope, type SlackSession, SourceGateway, storedSlackSession } from "./gateway.js";
import { SecretVault } from "../secrets/secret-vault.js";
import { end, notifyFailure, recoversByWaiting, restart, resume, type Sync, SyncError } from "../../../domain/sync/sync.js";
import { lockSync, syncs, syncsOf } from "./syncs.js";
import { SLACK_CANVAS_STREAM } from "./slack.js";

export const accounts = documentsOf("account", Account);

/** 種類ごとの取り込みの段階（id: 取り込みの記録。一度に大量に消えたのを確かめるときに指す）と、知らせる失敗 */
export type SyncView = { id: string; stream: string; status: string; failure?: { reason: string; failures: number; code: string | null; recovers: "待てば直る" | "直らないかもしれない" } };
/**
 * secret: トークン・セッションを預かっているか（値は返さない）。Gmail のようにアプリが預からないものは null。syncs: 始めた種類の取り込み（取り込む順）。
 * who: 外の世界の誰としてつないだか。scopeText: 何を取り込んでいるか。repositories: GitHub の取り込むリポジトリの形（決めていなければ・GitHub でなければ null）
 */
export type AccountView = {
  id: string;
  label: string;
  origin: string;
  who: string;
  scopeText: string;
  repositories: ReadonlyArray<string> | null;
  /** Slack の canvas を取り込むか（Slack でなければ null） */
  canvas: boolean | null;
  status: Account["status"];
  problem: Account["problem"];
  secret: "預かっている" | "まだ" | null;
  syncs?: ReadonlyArray<SyncView>;
};

/** つないで相手が分かったところ（まだ足していない）。same: 同じ相手のアカウントがあれば、それ（外したものなら戻す。足しているものなら足せない） */
export type AccountConnection = {
  pendingId: string;
  source: "github" | "gmail" | "slack";
  who: string;
  suggestedLabel: string;
  same: { id: string; label: string; status: Account["status"] } | null;
};

/** 範囲を変える前に見せる数（リポジトリの一覧が取れなければ before・after は null） */
export type ScopePreview = { before: number | null; after: number | null; sample: ReadonlyArray<string>; removedFacts: number };

type Pending =
  | { kind: "github"; key: string; suggestedLabel: string; token: Redacted.Redacted<string>; viewer: GitHubViewer; repositories?: ReadonlyArray<string> }
  | { kind: "gmail"; key: string; suggestedLabel: string }
  | { kind: "slack"; key: string; suggestedLabel: string; workspace: string; userAgent: string; token: Redacted.Redacted<string>; cookie: Redacted.Redacted<string> };

const whoOf = (origin: string) => origin.replace(/^[a-z]+:\/\//, "");

const scopeTextOf = (scope: unknown): { scopeText: string; repositories: ReadonlyArray<string> | null; canvas: boolean | null } => {
  const github = Schema.decodeUnknownOption(GitHubScope)(scope);
  if (Option.isSome(github)) {
    const repositories = github.value.repositories ?? null;
    return { scopeText: repositories === null || repositories.length === 0 ? "自分が関わる PR・issue すべて" : `${repositories.join("・")} だけ`, repositories, canvas: null };
  }
  if (Option.isSome(Schema.decodeUnknownOption(GmailScope)(scope))) return { scopeText: "受信トレイ", repositories: null, canvas: null };
  const slack = Schema.decodeUnknownOption(SlackScope)(scope);
  if (Option.isSome(slack)) {
    const canvas = slack.value.canvas !== false;
    return { scopeText: canvas ? "To-do・Saved、メンション・DM・返信と、canvas" : "To-do・Saved と、メンション・DM・返信", repositories: null, canvas };
  }
  return { scopeText: "", repositories: null, canvas: null };
};

/** 範囲を変えて、取り込みを止める・始め直す種類（Slack の canvas） */
export type StreamChange = { stream: string; included: boolean };

/** ID に使える形（英小文字・数字・ハイフン）。つないだ相手の名前から作り、ユーザーに聞かない */
const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "account";

/** GitHub の事実の uri（github://me@github.com/owner/repo/pull/1）から、リポジトリ（owner/repo）を読む */
const repositoryOf = (origin: string, uri: string) => uri.slice(origin.length).split("/").filter(Boolean).slice(0, 2).join("/");

const INVALID_PATTERN = (pattern: string) => ({ ok: false, reason: `リポジトリは owner/repo か owner/* の形で、1 行に 1 つ書いてください（${pattern}）` }) as const;
const normalizeRepositories = (repositories: ReadonlyArray<string> | null) => {
  const list = (repositories ?? []).map((pattern) => pattern.trim()).filter((pattern) => pattern !== "");
  return list.length === 0 ? undefined : list;
};

const isSyncError = Schema.is(SyncError);

// トークンが通らないときは、アカウントをつなぎ直しが要るにして、その理由で知らせているので、ここでは重ねて出さない
const syncFailureOf = (record: Sync): Pick<SyncView, "failure"> =>
  record.lastError !== null && isSyncError(record.lastError) && notifyFailure(record.failures, record.lastError) === "知らせる"
    ? { failure: { reason: record.lastError, failures: record.failures, code: record.errorCode ?? null, recovers: recoversByWaiting(record.lastError) } }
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
    /** viewer: つなぐ段で確かめた持ち主（渡せば GitHub に確かめ直さない） */
    addGitHub(input: { key: string; label: string; token: Redacted.Redacted<string>; repositories?: ReadonlyArray<string> | null; viewer?: GitHubViewer }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** gws でログインしている Gmail をつなぐ（トークンは gws が持つ） */
    addGmail(input: { key: string; label: string }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** Slack のワークスペースを、画面で入れたブラウザのセッションでつなぐ（ADR-0010）。確かめて通ったときだけ預かる */
    addSlack(input: { key: string; label: string; workspace: string; userAgent: string; token: Redacted.Redacted<string>; cookie: Redacted.Redacted<string>; canvas?: boolean }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    remove(id: string): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    /** つなぎ直しが要るアカウントを、認証を確かめ直してつなぐ。entered: 入れ直したトークン・セッション（なければ預かっているもので確かめる）。止めていた取り込みは再開する */
    reconnect(id: string, entered?: { token?: Redacted.Redacted<string>; cookie?: Redacted.Redacted<string> }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    connected(): Effect.Effect<ReadonlyArray<Account>, StoreCorrupted>;
    /** トークンで相手を確かめる（まだ足さず、トークンも預けない。足すときに名前と範囲を決める） */
    connectGitHub(token: Redacted.Redacted<string>): Effect.Effect<Reply<AccountConnection>, StoreCorrupted>;
    /** signIn: 先に gws auth login でブラウザの Google のサインインを開く */
    connectGmail(input: { signIn: boolean }): Effect.Effect<Reply<AccountConnection>, StoreCorrupted>;
    /** アプリが開くログイン画面でログインしてもらい、読み取ったセッションで相手を確かめる（ADR-0010） */
    connectSlack(input: { workspace: string }): Effect.Effect<Reply<AccountConnection>, StoreCorrupted>;
    /** ログイン画面が使えないときに、手で入れたセッションで相手を確かめる */
    connectSlackManually(input: { workspace: string; userAgent: string; token: Redacted.Redacted<string>; cookie: Redacted.Redacted<string> }): Effect.Effect<Reply<AccountConnection>, StoreCorrupted>;
    /** つないだ相手を、名前と範囲を決めて足す（前に外したアカウントなら戻す）。名前が空なら、つないだ相手からの案を使う */
    finishAdd(pendingId: string, input: { label: string; repositories: ReadonlyArray<string> | null; canvas?: boolean }): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
    cancelAdd(pendingId: string): Effect.Effect<void>;
    /** つないだ GitHub のトークンで見えるリポジトリ（範囲を選ぶときに当てはまる数を見せるため。取れなければ空） */
    pendingRepositories(pendingId: string): Effect.Effect<Reply<ReadonlyArray<string>>>;
    /** GitHub の取り込む範囲を変える。範囲の外になった事実（externalId）と、広げたか（初めの取り込みからやり直すか）を返す */
    /** canvas は Slack のときだけ（canvas を取り込むか）。streams は、取り込みを止める・始め直す種類 */
    /** 表示名を持つ前に足した Slack に、預かっているセッションで表示名を取って覚えさせる（起動したときに呼ぶ） */
    fillSlackNames(): Effect.Effect<void, StoreCorrupted>;
    changeScope(
      id: string,
      repositories: ReadonlyArray<string> | null,
      canvas?: boolean,
    ): Effect.Effect<Reply<{ account: AccountView; outOfScope: ReadonlyArray<string>; widened: boolean; streams: ReadonlyArray<StreamChange> }>, StoreCorrupted>;
    scopePreview(id: string, repositories: ReadonlyArray<string> | null, canvas?: boolean): Effect.Effect<Reply<ScopePreview>, StoreCorrupted>;
    /** 外す前に見せる数（残る事実・取りやめる承認待ちの書き込み） */
    removalPreview(id: string): Effect.Effect<Reply<{ facts: number; pendingWrites: number }>, StoreCorrupted>;
    /** Slack を、アプリが開くログイン画面でログインし直してつなぎ直す（読み取った User-Agent に置き換える。ADR-0010） */
    reconnectWithSlackLogin(id: string): Effect.Effect<Reply<AccountView>, StoreCorrupted>;
  }
>()("live-todo/desktop/AccountService") {
  static readonly layer = Layer.effect(
    AccountService,
    Effect.gen(function* () {
      const gateway = yield* SourceGateway;
      const docs = yield* DocumentStore;
      const vault = yield* SecretVault;
      const login = yield* SlackLogin;
      const items = yield* SourceItemStore;
      // つないでから足すまでのあいだ、確かめたトークン・セッションを預けずにメモリにだけ持つ（やめたら預けたものが残らないように）
      const pending = yield* Ref.make(new Map<string, Pending>());
      let pendingCount = 0;
      const viewOf = (account: Account) =>
        Effect.gen(function* () {
          const names = secretsOf(account.scope);
          const secret: AccountView["secret"] = names.length === 0 ? null : (yield* Effect.forEach(names, vault.has)).every(Boolean) ? "預かっている" : "まだ";
          return {
            id: account.id,
            label: account.label,
            origin: account.origin,
            who: whoOf(account.origin),
            ...scopeTextOf(account.scope),
            status: account.status,
            problem: account.problem,
            secret,
          } satisfies AccountView as AccountView;
        });
      /** 確かめて通ったものを預ける。預けられなければ false（アカウントはつながない） */
      const putAll = (entries: ReadonlyArray<readonly [string, Redacted.Redacted<string>]>) =>
        Effect.forEach(entries, ([name, value]) => vault.put(name, value), { discard: true }).pipe(Effect.as(true), Effect.catchTag("SecretVaultError", () => Effect.succeed(false)));
      const withDocs = <A, E>(effect: Effect.Effect<A, E, DocumentStore>) => Effect.provideService(effect, DocumentStore, docs);

      const addGitHub = (input: { key: string; label: string; token: Redacted.Redacted<string>; repositories?: ReadonlyArray<string> | null; viewer?: GitHubViewer }) =>
        Effect.gen(function* () {
          if (!KEY.test(input.key)) return { ok: false, reason: "名前は英小文字・数字・ハイフンで書いてください" } as const;
          const repositories = normalizeRepositories(input.repositories ?? null);
          const invalid = repositories?.find((pattern) => !isRepositoryPattern(pattern));
          if (invalid !== undefined) return INVALID_PATTERN(invalid);
          const token = enteredOf(input.token);
          if (token === undefined) return { ok: false, reason: "トークンを入れてください" } as const;
          // 預けられないトークンで外に問い合わせない（spec の connect は、確かめる前に断る）
          if (!(yield* vault.canStore)) return KEYCHAIN_UNAVAILABLE;
          const tokenRejected = { ok: false, reason: GITHUB_ENTERED_REJECTED } as const;
          // つなぐ段で確かめたばかりなら、確かめ直さない（チームの一覧までたどるので、待たせることになる）
          const checked = input.viewer === undefined ? yield* gateway.githubViewer(token).pipe(Effect.result) : Result.succeed(Option.some(input.viewer));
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
          const scope = { kind: "github", secret: githubSecretOf(id.slice("github-".length)), login: viewer.value.login, teams: viewer.value.teams, ...(repositories === undefined ? {} : { repositories }) };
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

      const addSlack = (input: { key: string; label: string; workspace: string; userAgent: string; token: Redacted.Redacted<string>; cookie: Redacted.Redacted<string>; canvas?: boolean }) =>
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
          const scope = { kind: "slack" as const, workspace, userAgent, secret: secrets.token, cookieSecret: secrets.cookie, ...(input.canvas === false ? { canvas: false } : {}) };
          const me = yield* gateway.slackUser(scope, { token, cookie }).pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(me)) return { ok: false, reason: "Slack のセッションが通りません。トークンと Cookie、ワークスペースのドメイン、User-Agent を確かめて、入れ直してください（入れたセッションは預かっていません）" } as const;
          const owned = { ...scope, userId: me.value.userId, team: me.value.team, ...(me.value.name === undefined ? {} : { name: me.value.name }) };
          if (same !== undefined && same.status !== "外した") return { ok: false, reason: "同じ Slack のワークスペースを、もう足しています" } as const;
          if (same === undefined && Option.isSome(yield* accounts.find(id))) return nameTaken;
          const base = same === undefined ? yield* Effect.orDie(addAccount({ id, origin, label: input.label, scope: owned }, user, "同じ origin のアカウントはない")) : yield* Effect.orDie(restoreAccount(same, user));
          const account = yield* Effect.orDie(connect({ ...base, scope: owned, label: input.label }, user, "いま入れた", "通った"));
          if (!(yield* putAll([[secrets.token, token], [secrets.cookie, cookie]]))) return KEYCHAIN_UNAVAILABLE;
          yield* accounts.save(account);
          yield* resumeSync(account);
          return { ok: true, value: yield* viewOf(account) } as const;
        });

      type Rechecked = { readonly problem: string } | { readonly secret: AccountSecret; readonly replace: ReadonlyArray<readonly [string, Redacted.Redacted<string>]>; readonly scope?: unknown };
      /** 預けられるか。入れ直したものがなければ、預かっているものを使うので預けない */
      const secretOf = (entered: boolean): Effect.Effect<AccountSecret> => (entered ? Effect.map(vault.canStore, (ok) => (ok ? "いま入れた" : "預けられない")) : Effect.succeed("預かっている"));

      /** 入れ直したもの（なければ預かっているもの）で、このアカウントのままつなげるか（通らなければ、何をすればよいか） */
      const recheck = (account: Account, entered: { token?: Redacted.Redacted<string>; cookie?: Redacted.Redacted<string>; userAgent?: string }) =>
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
            // ログイン画面で読み取り直したなら、そのセッションを取った User-Agent で確かめ、以後もそれで送る（ADR-0010）
            const scope = entered.userAgent === undefined ? slack.value : { ...slack.value, userAgent: entered.userAgent };
            const me = yield* gateway.slackUser(scope, session).pipe(Effect.orElseSucceed(() => Option.none()));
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
            return { secret, replace, ...(entered.userAgent === undefined ? {} : { scope }) };
          }
          return { problem: "このアカウントの種類は、つなぎ直せません" };
        });

      const reconnect = (id: string, entered: { token?: Redacted.Redacted<string>; cookie?: Redacted.Redacted<string>; userAgent?: string }) =>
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
          const target = checked.scope === undefined ? current.value : { ...current.value, scope: checked.scope };
          const connected = yield* connect(target, user, checked.secret, "通った", stopped).pipe(Effect.result);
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
          yield* forgetAccountLimits(removed.value.id);
          // 外したアカウントのトークン・セッションは消す（account.spec の remove）。足し直すときは入れ直してもらう
          yield* Effect.forEach(secretsOf(removed.value.scope), vault.remove, { discard: true });
          return { ok: true, value: yield* viewOf(removed.value) } as const;
        });

      const reconnectWithSlackLogin = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const scope = Schema.decodeUnknownOption(SlackScope)(found.value.scope);
          if (Option.isNone(scope)) return { ok: false, reason: "ログイン画面でつなぎ直せるのは、Slack のアカウントだけです" } as const;
          const captured = yield* login.capture(scope.value.workspace);
          if (Option.isNone(captured)) return { ok: false, reason: "Slack のログインが終わりませんでした。ログイン画面をもう一度開いてください" } as const;
          if (captured.value.workspace !== scope.value.workspace)
            return { ok: false, reason: `ログインしたワークスペース（${captured.value.workspace}）が、このアカウント（${scope.value.workspace}）と違います。このワークスペースにログインしてください` } as const;
          return yield* reconnect(id, { token: captured.value.token, cookie: captured.value.cookie, userAgent: captured.value.userAgent });
        });

      const sameOf = (origin: string) =>
        Effect.map(accounts.all(), (all) => {
          const same = all.find((account) => account.origin === origin);
          return same === undefined ? null : { id: same.id, label: same.label, status: same.status };
        });
      const keyFor = (kind: Pending["kind"], name: string, same: AccountConnection["same"]) =>
        Effect.gen(function* () {
          if (same !== null) return same.id.slice(`${kind}-`.length);
          const base = slugOf(name);
          for (let n = 1; ; n++) {
            const candidate = n === 1 ? base : `${base}-${n}`;
            if (Option.isNone(yield* accounts.find(`${kind}-${candidate}`))) return candidate;
          }
        });
      const hold = (entry: Pending, view: Omit<AccountConnection, "pendingId" | "source" | "suggestedLabel">) =>
        Effect.gen(function* () {
          pendingCount += 1;
          const pendingId = `pending-${pendingCount}`;
          // 前に外したアカウントを戻すなら、名前の案は前の名前にする（つないだ相手の名前に変わってしまわないように）
          const held = view.same === null ? entry : { ...entry, suggestedLabel: view.same.label };
          yield* Ref.update(pending, (map) => new Map(map).set(pendingId, held));
          return { ok: true, value: { pendingId, source: entry.kind, suggestedLabel: held.suggestedLabel, ...view } } as const;
        });

      const connectGitHub = (input: Redacted.Redacted<string>) =>
        Effect.gen(function* () {
          const token = enteredOf(input);
          if (token === undefined) return { ok: false, reason: "トークンを入れてください" } as const;
          if (!(yield* vault.canStore)) return KEYCHAIN_UNAVAILABLE;
          const checked = yield* gateway.githubViewer(token).pipe(Effect.result);
          const tokenRejected = { ok: false, reason: GITHUB_ENTERED_REJECTED } as const;
          if (checked._tag === "Failure")
            return checked.failure.reason === "トークンが通らない" ? tokenRejected : ({ ok: false, reason: `GitHub に届きませんでした（${checked.failure.reason}）。少しあとでもう一度確かめてください` } as const);
          if (Option.isNone(checked.success)) return tokenRejected;
          const viewer = checked.success.value;
          const origin = `github://${viewer.login}@github.com`;
          const same = yield* sameOf(origin);
          // リポジトリの一覧はここでは取らない（最大 10 ページたどるので、範囲を選ぶまで待たせない）
          return yield* hold({ kind: "github", key: yield* keyFor("github", viewer.login, same), suggestedLabel: `GitHub（${viewer.login}）`, token, viewer }, { who: whoOf(origin), same });
        });

      const connectGmail = (input: { signIn: boolean }) =>
        Effect.gen(function* () {
          if (input.signIn && !(yield* gateway.gmailSignIn())) return { ok: false, reason: "Google のサインインが終わりませんでした。もう一度サインインしてください" } as const;
          const email = yield* gateway.gmailEmail().pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(email)) return { ok: false, reason: "Gmail を読めません。Google にサインインしてから、もう一度確かめてください" } as const;
          const origin = `gmail://${email.value}`;
          const same = yield* sameOf(origin);
          return yield* hold({ kind: "gmail", key: yield* keyFor("gmail", email.value, same), suggestedLabel: `Gmail（${email.value}）` }, { who: whoOf(origin), same });
        });

      const connectSlackSession = (input: { workspace: string; userAgent: string; token: Redacted.Redacted<string>; cookie: Redacted.Redacted<string>; team?: string }) =>
        Effect.gen(function* () {
          const workspace = input.workspace.trim().toLowerCase();
          if (!SLACK_WORKSPACE.test(workspace)) return { ok: false, reason: "ワークスペースのドメインは <名前>.slack.com の形で書いてください" } as const;
          const userAgent = input.userAgent.trim();
          if (userAgent === "") return { ok: false, reason: "セッションを取ったブラウザの User-Agent を書いてください" } as const;
          const token = enteredOf(input.token);
          const cookie = enteredOf(input.cookie);
          if (token === undefined || cookie === undefined) return { ok: false, reason: "ブラウザの Slack のセッション（xoxc- のトークンと d の Cookie）を入れてください" } as const;
          if (!(yield* vault.canStore)) return KEYCHAIN_UNAVAILABLE;
          const scope = { kind: "slack" as const, workspace, userAgent, secret: "", cookieSecret: "" };
          const me = yield* gateway.slackUser(scope, { token, cookie }).pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(me)) return { ok: false, reason: "Slack のセッションが通りません。もう一度ログインしてください（読み取ったセッションは預かっていません）" } as const;
          const origin = `slack://${workspace}`;
          const same = yield* sameOf(origin);
          const name = workspace.replace(/\.slack\.com$/, "");
          return yield* hold(
            { kind: "slack", key: yield* keyFor("slack", name, same), suggestedLabel: `Slack（${input.team ?? name}）`, workspace, userAgent, token, cookie },
            { who: whoOf(origin), same },
          );
        });

      const connectSlack = (input: { workspace: string }) =>
        Effect.gen(function* () {
          const captured = yield* login.capture(input.workspace.trim().toLowerCase());
          if (Option.isNone(captured)) return { ok: false, reason: "Slack のログインが終わりませんでした。ログイン画面をもう一度開いてください" } as const;
          return yield* connectSlackSession(captured.value);
        });

      const finishAdd = (pendingId: string, input: { label: string; repositories: ReadonlyArray<string> | null; canvas?: boolean }) =>
        Effect.gen(function* () {
          const entry = (yield* Ref.get(pending)).get(pendingId);
          if (entry === undefined) return { ok: false, reason: "つないだときの情報が見つかりません。もう一度つないでください" } as const;
          const label = input.label.trim() === "" ? entry.suggestedLabel : input.label.trim();
          const reply =
            entry.kind === "github"
              ? yield* addGitHub({ key: entry.key, label, token: entry.token, repositories: input.repositories, viewer: entry.viewer })
              : entry.kind === "gmail"
                ? yield* addGmail({ key: entry.key, label })
                : yield* addSlack({ key: entry.key, label, workspace: entry.workspace, userAgent: entry.userAgent, token: entry.token, cookie: entry.cookie, ...(input.canvas === undefined ? {} : { canvas: input.canvas }) });
          if (reply.ok) yield* Ref.update(pending, (map) => {
            const next = new Map(map);
            next.delete(pendingId);
            return next;
          });
          return reply;
        });

      const pendingRepositories = (pendingId: string) =>
        Effect.gen(function* () {
          const entry = (yield* Ref.get(pending)).get(pendingId);
          if (entry === undefined) return { ok: false, reason: "つないだときの情報が見つかりません。もう一度つないでください" } as const;
          if (entry.kind !== "github") return { ok: true, value: [] as ReadonlyArray<string> } as const;
          if (entry.repositories !== undefined) return { ok: true, value: entry.repositories } as const;
          const repositories = Option.getOrElse(yield* gateway.githubRepositories(entry.token), () => [] as ReadonlyArray<string>);
          yield* Ref.update(pending, (map) => (map.has(pendingId) ? new Map(map).set(pendingId, { ...entry, repositories }) : map));
          return { ok: true, value: repositories } as const;
        });

      const cancelAdd = (pendingId: string) =>
        Ref.update(pending, (map) => {
          const next = new Map(map);
          next.delete(pendingId);
          return next;
        });

      const outOfScopeOf = (account: Account, repositories: ReadonlyArray<string> | undefined) =>
        Effect.gen(function* () {
          if (repositories === undefined) return [];
          const included = yield* Effect.orDie(makeRepositoryFilter({ include: repositories }));
          return (yield* items.presentOf(account.id)).filter(({ item }) => !included(repositoryOf(account.origin, item.uri))).map(({ externalId }) => externalId);
        });

      const githubOf = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const scope = Schema.decodeUnknownOption(GitHubScope)(found.value.scope);
          if (Option.isNone(scope)) return { ok: false, reason: "取り込む範囲を変えられるのは、GitHub のアカウントだけです" } as const;
          return { ok: true, account: found.value, scope: scope.value } as const;
        });

      /** canvas だけを事実に持つ（ほかの種類に見えていない）、今ある canvas の事実 */
      const canvasFactsOf = (account: Account) =>
        Effect.map(items.presentOf(account.id), (present) => present.filter(({ item }) => item.streams.length > 0 && item.streams.every((stream) => stream === SLACK_CANVAS_STREAM)).map(({ externalId }) => externalId));

      const slackOf = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return null;
          const scope = Schema.decodeUnknownOption(SlackScope)(found.value.scope);
          return Option.isNone(scope) ? null : { account: found.value, scope: scope.value };
        });

      const changeSlackScope = (found: { account: Account; scope: SlackScope }, canvas: boolean) =>
        Effect.gen(function* () {
          const { canvas: _before, ...rest } = found.scope;
          const scope = canvas ? rest : { ...rest, canvas: false };
          const changed = yield* changeAccountScope(found.account, user, "変わらない", scope).pipe(Effect.result);
          if (changed._tag === "Failure") return { ok: false, reason: changed.failure.reason } as const;
          const before = found.scope.canvas !== false;
          const outOfScope = before && !canvas ? yield* canvasFactsOf(found.account) : [];
          yield* accounts.save(changed.success);
          const streams: ReadonlyArray<StreamChange> = before === canvas ? [] : [{ stream: SLACK_CANVAS_STREAM, included: canvas }];
          return { ok: true, value: { account: yield* viewOf(changed.success), outOfScope, widened: false, streams } } as const;
        });

      const changeScope = (id: string, input: ReadonlyArray<string> | null, canvas?: boolean) =>
        Effect.gen(function* () {
          const slack = yield* slackOf(id);
          if (slack !== null) {
            if (canvas === undefined) return { ok: false, reason: "Slack の取り込む範囲は、canvas を取り込むかで変えてください" } as const;
            return yield* changeSlackScope(slack, canvas);
          }
          const repositories = normalizeRepositories(input);
          const invalid = repositories?.find((pattern) => !isRepositoryPattern(pattern));
          if (invalid !== undefined) return INVALID_PATTERN(invalid);
          const found = yield* githubOf(id);
          if (!found.ok) return found;
          const { repositories: _before, ...rest } = found.scope;
          const scope = repositories === undefined ? rest : { ...rest, repositories };
          const changed = yield* changeAccountScope(found.account, user, "変わらない", scope).pipe(Effect.result);
          if (changed._tag === "Failure") return { ok: false, reason: changed.failure.reason } as const;
          const before = found.scope.repositories;
          // 前より多くのリポジトリを含みうるなら広げた（初めの取り込みからやり直して、新しい範囲の前から開いているものを取り込む）
          const widened = before !== undefined && (repositories === undefined || repositories.some((pattern) => !before.includes(pattern)));
          const outOfScope = yield* outOfScopeOf(found.account, repositories);
          yield* accounts.save(changed.success);
          return { ok: true, value: { account: yield* viewOf(changed.success), outOfScope, widened, streams: [] as ReadonlyArray<StreamChange> } } as const;
        });

      const scopePreview = (id: string, input: ReadonlyArray<string> | null, canvas?: boolean) =>
        Effect.gen(function* () {
          const slack = yield* slackOf(id);
          if (slack !== null) {
            const removedFacts = slack.scope.canvas !== false && canvas === false ? (yield* canvasFactsOf(slack.account)).length : 0;
            return { ok: true, value: { before: null, after: null, sample: [], removedFacts } } as const;
          }
          const repositories = normalizeRepositories(input);
          const invalid = repositories?.find((pattern) => !isRepositoryPattern(pattern));
          if (invalid !== undefined) return INVALID_PATTERN(invalid);
          const found = yield* githubOf(id);
          if (!found.ok) return found;
          const token = yield* vault.get(found.scope.secret);
          const listed = Option.isNone(token) ? null : Option.getOrNull(yield* gateway.githubRepositories(token.value));
          const matching = (patterns: ReadonlyArray<string> | undefined) =>
            Effect.map(Effect.orDie(makeRepositoryFilter({ include: patterns ?? [] })), (included) => (listed ?? []).filter(included));
          const after = yield* matching(repositories);
          return {
            ok: true,
            value: {
              before: listed === null ? null : (yield* matching(found.scope.repositories)).length,
              after: listed === null ? null : after.length,
              sample: after.slice(0, 3),
              removedFacts: (yield* outOfScopeOf(found.account, repositories)).length,
            },
          } as const;
        });

      const fillSlackNames = () =>
        Effect.gen(function* () {
          for (const account of yield* accounts.all()) {
            if (account.status !== "つないでいる") continue;
            const scope = Schema.decodeUnknownOption(SlackScope)(account.scope);
            if (Option.isNone(scope) || scope.value.name !== undefined) continue;
            const session = yield* storedSlackSession(vault, scope.value);
            if (Option.isNone(session)) continue;
            const me = yield* gateway.slackUser(scope.value, session.value).pipe(Effect.orElseSucceed(() => Option.none()));
            // 別の人のセッションになっていたら覚えない（つなぎ直しで確かめる）
            if (Option.isNone(me) || me.value.name === undefined || me.value.userId !== scope.value.userId) continue;
            yield* accounts.save({ ...account, scope: { ...scope.value, name: me.value.name } });
          }
        });

      const removalPreview = (id: string) =>
        Effect.gen(function* () {
          const found = yield* accounts.find(id);
          if (Option.isNone(found)) return { ok: false, reason: "アカウントが見つかりません" } as const;
          const pendingWrites = (yield* writes.all()).filter((write) => write.stage === "承認待ち" && toAccount(found.value.origin)(write)).length;
          return { ok: true, value: { facts: yield* items.countPresent(id), pendingWrites } } as const;
        });

      return AccountService.of({
        connectGitHub: (token) => withDocs(connectGitHub(token)),
        connectGmail: (input) => withDocs(connectGmail(input)),
        connectSlack: (input) => withDocs(connectSlack(input)),
        connectSlackManually: (input) => withDocs(connectSlackSession(input)),
        finishAdd: (pendingId, input) => withDocs(finishAdd(pendingId, input)),
        cancelAdd,
        pendingRepositories,
        changeScope: (id, repositories, canvas) => withDocs(changeScope(id, repositories, canvas)),
        scopePreview: (id, repositories, canvas) => withDocs(scopePreview(id, repositories, canvas)),
        removalPreview: (id) => withDocs(removalPreview(id)),
        fillSlackNames: () => withDocs(fillSlackNames()),
        reconnectWithSlackLogin: (id) => withDocs(reconnectWithSlackLogin(id)),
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
