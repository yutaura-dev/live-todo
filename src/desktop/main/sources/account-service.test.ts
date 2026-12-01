import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import * as AccountSpec from "../../../../specs/account.spec.ts";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { SecretCipher, SecretVault } from "../secrets/secret-vault.js";
import { AccountService, accounts } from "./account-service.js";
import { SourceGateway, type SlackSession } from "./gateway.js";
import { SlackLogin } from "./slack-login.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { currentPolicy, policies } from "../writes/autonomy.js";

type Seen = { github: Array<string>; slack: Array<[string, string]>; repositories?: number };

/** 渡されたトークン・セッションを残す Source。owner に書いたトークンだけを通す */
const gatewayFor = (seen: Seen, owners: { github?: Record<string, string>; slack?: Record<string, { userId: string; team: string; name?: string }> } = {}) =>
  Layer.succeed(
    SourceGateway,
    SourceGateway.of({
      githubViewer: (token) =>
        Effect.sync(() => {
          seen.github.push(Redacted.value(token));
          const login = owners.github?.[Redacted.value(token)];
          return login === undefined ? Option.none() : Option.some({ login, teams: [] });
        }),
      githubRepositories: () =>
        Effect.sync(() => {
          seen.repositories = (seen.repositories ?? 0) + 1;
          return Option.some(["acme/api", "acme/web", "acme/infra", "me/dotfiles"]);
        }),
      gmailEmail: () => Effect.succeed(Option.some("me@example.com")),
      gmailSignIn: () => Effect.succeed(true),
      slackUser: (_scope, session: SlackSession) =>
        Effect.sync(() => {
          seen.slack.push([Redacted.value(session.token), Redacted.value(session.cookie)]);
          return Option.fromNullishOr(owners.slack?.[`${Redacted.value(session.token)}|${Redacted.value(session.cookie)}`]);
        }),
      fetch: () => Effect.succeed({ changes: [], nextCursor: null }),
    }),
  );

const docs = Layer.mergeAll(DocumentStore.layer, SourceItemStore.layer).pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const layerWith = (gateway: Layer.Layer<SourceGateway>, vault?: Layer.Layer<SecretVault, never, DocumentStore>, login: Layer.Layer<SlackLogin> = SlackLogin.unavailable) =>
  AccountService.layer.pipe(Layer.provideMerge(Layer.mergeAll(gateway, vault ?? SecretVault.memory(), login)), Layer.provideMerge(docs));
const keychainUnavailable = SecretVault.layer({}).pipe(Layer.provide(SecretCipher.unavailable));

const GITHUB_TOKEN = "LIVE_TODO_SECRET_GITHUB_WORK_TOKEN";
const SLACK_TOKEN = "LIVE_TODO_SECRET_SLACK_ACME_TOKEN";
const SLACK_COOKIE = "LIVE_TODO_SECRET_SLACK_ACME_COOKIE";
const stored = (name: string) => Effect.gen(function* () {
  return Option.map(yield* (yield* SecretVault).get(name), Redacted.value);
});
const slack = (session: { token: string; cookie: string }) => ({ key: "acme", label: "会社の Slack", workspace: "acme.slack.com", userAgent: "Mozilla/5.0", token: Redacted.make(session.token), cookie: Redacted.make(session.cookie) });
const needsReconnect = (id: string) =>
  Effect.gen(function* () {
    const account = Option.getOrThrow(yield* accounts.find(id));
    yield* accounts.save({ ...account, status: "つなぎ直しが要る", problem: "トークンが切れた" });
  });

describe(specOf(AccountSpec.connect) + "（足すときに入れたトークン・セッションを預かる）", () => {
  it.effect("GitHub は、入れたトークンで持ち主を確かめ、通ったら預かってつなぐ", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const reply = yield* (yield* AccountService).addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered") });
      assert.deepStrictEqual(reply.ok ? [reply.value.status, reply.value.secret] : reply, ["つないでいる", "預かっている"]);
      assert.deepStrictEqual(seen.github, ["ghp_entered"]);
      assert.deepStrictEqual(yield* stored(GITHUB_TOKEN), Option.some("ghp_entered"));
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });

  it.effect(specOf(AccountSpec.connect, "認証が通ったときだけ") + "：通らなければ、入れたトークンを預からない", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const reply = yield* (yield* AccountService).addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_wrong") });
      assert.deepStrictEqual(reply, { ok: false, reason: "トークンが通りません。GitHub でトークンを確かめて、入れ直してください（入れたトークンは預かっていません）" });
      assert.isTrue(Option.isNone(yield* stored(GITHUB_TOKEN)));
    }).pipe(Effect.provide(layerWith(gatewayFor(seen))));
  });

  it.effect("トークンを入れていなければ、問い合わせずに断る", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const reply = yield* (yield* AccountService).addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("  ") });
      assert.deepStrictEqual([reply, seen.github], [{ ok: false, reason: "トークンを入れてください" }, []]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen))));
  });

  it.effect(specOf(AccountSpec.connect, "いま入れたトークン・セッションを預けられるときだけ（キーチェーンが使えなければ、平文で保存せずつながない）"), () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const reply = yield* (yield* AccountService).addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered") });
      assert.deepStrictEqual(reply, { ok: false, reason: "この Mac のキーチェーンが使えないため、トークンを預けられません（平文では保存しません）。キーチェーンを使えるようにしてから、もう一度試してください" });
      assert.deepStrictEqual(seen.github, []);
      assert.isTrue(Option.isNone(yield* accounts.find("github-work")));
      assert.lengthOf(yield* (yield* DocumentStore).list("secret"), 0);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }), keychainUnavailable)));
  });

  it.effect("Slack は、入れたトークンと Cookie で持ち主を確かめ、通ったら両方を預かる", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const reply = yield* (yield* AccountService).addSlack(slack({ token: "xoxc-1", cookie: "xoxd-1" }));
      assert.deepStrictEqual(reply.ok ? [reply.value.status, reply.value.secret] : reply, ["つないでいる", "預かっている"]);
      assert.deepStrictEqual(seen.slack, [["xoxc-1", "xoxd-1"]]);
      assert.deepStrictEqual([yield* stored(SLACK_TOKEN), yield* stored(SLACK_COOKIE)], [Option.some("xoxc-1"), Option.some("xoxd-1")]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-1|xoxd-1": { userId: "U0", team: "acme" } } }))));
  });

  it.effect("Slack は、つないだときに自分の表示名を覚える（AI に、事実の中の誰が自分かを渡すため。routing.spec）", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      yield* (yield* AccountService).addSlack(slack({ token: "xoxc-1", cookie: "xoxd-1" }));
      const scope = Option.getOrThrow(yield* accounts.find("slack-acme")).scope as { name?: string };
      assert.strictEqual(scope.name, "kenji");
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-1|xoxd-1": { userId: "U0", team: "acme", name: "kenji" } } }))));
  });

  it.effect("表示名を持つ前に足した Slack は、預かっているセッションで表示名を取り直して覚える", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addSlack(slack({ token: "xoxc-1", cookie: "xoxd-1" }));
      const account = Option.getOrThrow(yield* accounts.find("slack-acme"));
      const { name: _name, ...withoutName } = account.scope as { name?: string };
      yield* accounts.save({ ...account, scope: withoutName });
      yield* service.fillSlackNames();
      assert.strictEqual((Option.getOrThrow(yield* accounts.find("slack-acme")).scope as { name?: string }).name, "kenji");
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-1|xoxd-1": { userId: "U0", team: "acme", name: "kenji" } } }))));
  });

  it.effect("Slack のセッションが通らなければ、どちらも預からない", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const reply = yield* (yield* AccountService).addSlack(slack({ token: "xoxc-1", cookie: "xoxd-1" }));
      assert.isFalse(reply.ok);
      assert.deepStrictEqual([yield* stored(SLACK_TOKEN), yield* stored(SLACK_COOKIE)], [Option.none(), Option.none()]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen))));
  });

  it.effect("画面に返すアカウントには、トークン・セッションの値を入れず、預かっているかだけを入れる", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const added = yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_very_secret") });
      const slackReply = yield* service.addSlack(slack({ token: "xoxc-very-secret", cookie: "xoxd-very-secret" }));
      const gmail = yield* service.addGmail({ key: "private", label: "私用の Gmail" });
      const listed = yield* service.list();
      for (const shown of [added, slackReply, gmail, listed]) {
        assert.notInclude(JSON.stringify(shown), "very_secret");
        assert.notInclude(JSON.stringify(shown), "very-secret");
      }
      assert.deepStrictEqual(listed.map((account) => [account.id, account.secret]), [["github-work", "預かっている"], ["slack-acme", "預かっている"], ["gmail-private", null]]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_very_secret: "me" }, slack: { "xoxc-very-secret|xoxd-very-secret": { userId: "U0", team: "acme" } } }))));
  });
});

describe(specOf(AccountSpec.connect) + "（つなぎ直すときに入れ直したもので置き換える）", () => {
  it.effect("入れ直したトークンが通れば、前のトークンと置き換えてつなぐ", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_old") });
      yield* needsReconnect("github-work");
      const reply = yield* service.reconnect("github-work", { token: Redacted.make("ghp_new") });
      assert.deepStrictEqual(reply.ok ? reply.value.status : reply, "つないでいる");
      assert.deepStrictEqual(yield* stored(GITHUB_TOKEN), Option.some("ghp_new"));
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_old: "me", ghp_new: "me" } }))));
  });

  it.effect("入れ直したトークンが別の人のものなら、置き換えず、つなぎ直しが要るのままにする", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_old") });
      yield* needsReconnect("github-work");
      const reply = yield* service.reconnect("github-work", { token: Redacted.make("ghp_someone") });
      assert.isFalse(reply.ok);
      assert.deepStrictEqual(yield* stored(GITHUB_TOKEN), Option.some("ghp_old"));
      assert.strictEqual(Option.getOrThrow(yield* accounts.find("github-work")).status, "つなぎ直しが要る");
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_old: "me", ghp_someone: "someone" } }))));
  });

  it.effect("入れ直さなければ、預かっているトークンで確かめ直す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_old") });
      yield* needsReconnect("github-work");
      const reply = yield* service.reconnect("github-work");
      assert.deepStrictEqual([reply.ok, seen.github], [true, ["ghp_old", "ghp_old"]]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_old: "me" } }))));
  });

  it.effect("預かっているトークンが通らなければ、入れ直すよう案内する", () => {
    const seen: Seen = { github: [], slack: [] };
    const owners: Record<string, string> = { ghp_old: "me" };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_old") });
      yield* needsReconnect("github-work");
      delete owners.ghp_old;
      assert.deepStrictEqual(yield* service.reconnect("github-work"), { ok: false, reason: "預かっているトークンが通りません。新しいトークンを入れて、つなぎ直してください" });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: owners }))));
  });

  it.effect("Slack は、入れ直したトークンと Cookie で確かめ、通れば両方を置き換える", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addSlack(slack({ token: "xoxc-1", cookie: "xoxd-1" }));
      yield* needsReconnect("slack-acme");
      const reply = yield* service.reconnect("slack-acme", { token: Redacted.make("xoxc-2"), cookie: Redacted.make("xoxd-2") });
      assert.isTrue(reply.ok);
      assert.deepStrictEqual([yield* stored(SLACK_TOKEN), yield* stored(SLACK_COOKIE)], [Option.some("xoxc-2"), Option.some("xoxd-2")]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-1|xoxd-1": { userId: "U0", team: "acme" }, "xoxc-2|xoxd-2": { userId: "U0", team: "acme" } } }))));
  });

  it.effect(specOf(AccountSpec.connect, "いま入れたトークン・セッションを預けられるときだけ（キーチェーンが使えなければ、平文で保存せずつながない）") + "：つなぎ直すとき", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      yield* accounts.save({ id: "github-work", status: "つなぎ直しが要る", origin: "github://me@github.com", label: "会社", scope: { kind: "github", secret: GITHUB_TOKEN, login: "me", teams: [] }, problem: "トークンが切れた" });
      const reply = yield* (yield* AccountService).reconnect("github-work", { token: Redacted.make("ghp_new") });
      assert.isFalse(reply.ok);
      assert.deepStrictEqual(seen.github, []);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_new: "me" } }), keychainUnavailable)));
  });
});

describe(specOf(AccountSpec.remove) + "（自動でやってよい範囲から、このアカウントの上限を消す）", () => {
  it.effect("外したアカウントの上限を捨て、足し直しても決めていないから始まる（ほかのアカウント・アカウントに属さない操作の上限は残す）", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_old") });
      yield* policies.save({
        id: "current",
        policy: {
          limits: [
            { account: "github-work", operation: "github.merge", limit: "外への書き込み（本番）" },
            { account: "github-private", operation: "github.merge", limit: "外への書き込み（本番）" },
            { operation: "claude-code.fix", limit: "調べる" },
          ],
        },
      });
      yield* service.remove("github-work");
      const expected = [{ account: "github-private", operation: "github.merge", limit: "外への書き込み（本番）" as const }, { operation: "claude-code.fix", limit: "調べる" as const }];
      assert.deepStrictEqual((yield* currentPolicy).limits, expected);
      const again = yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_new") });
      assert.deepStrictEqual(again.ok ? again.value.id : again, "github-work");
      assert.deepStrictEqual((yield* currentPolicy).limits, expected);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_old: "me", ghp_new: "me" } }))));
  });
});

describe(specOf(AccountSpec.remove) + "（このアカウントのトークン・セッションを消す）", () => {
  it.effect("GitHub のアカウントを外したら、預かっていたトークンを消す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_old") });
      const reply = yield* service.remove("github-work");
      assert.deepStrictEqual(reply.ok ? [reply.value.status, reply.value.secret] : reply, ["外した", "まだ"]);
      assert.isTrue(Option.isNone(yield* stored(GITHUB_TOKEN)));
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_old: "me" } }))));
  });

  it.effect("Slack のアカウントを外したら、トークンと Cookie の両方を消す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addSlack(slack({ token: "xoxc-1", cookie: "xoxd-1" }));
      yield* service.remove("slack-acme");
      assert.deepStrictEqual([yield* stored(SLACK_TOKEN), yield* stored(SLACK_COOKIE)], [Option.none(), Option.none()]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-1|xoxd-1": { userId: "U0", team: "acme" } } }))));
  });

  it.effect("外したアカウントと同じ GitHub を足し直すときは、入れ直したトークンを預かって前の ID のまま戻す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_old") });
      yield* service.remove("github-work");
      const again = yield* service.addGitHub({ key: "other", label: "戻した", token: Redacted.make("ghp_new") });
      assert.deepStrictEqual(again.ok ? [again.value.id, again.value.secret] : again, ["github-work", "預かっている"]);
      assert.deepStrictEqual(yield* stored(GITHUB_TOKEN), Option.some("ghp_new"));
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_old: "me", ghp_new: "me" } }))));
  });
});

const captured = (token: string, cookie: string) =>
  Layer.succeed(
    SlackLogin,
    SlackLogin.of({ capture: () => Effect.succeed(Option.some({ token: Redacted.make(token), cookie: Redacted.make(cookie), userAgent: "Mozilla/5.0 (Chrome)", workspace: "acme.slack.com", team: "Acme" })) }),
  );

describe("アカウントを足す（種類を選ぶ → つなぐ → 範囲と名前）", () => {
  it.effect("GitHub は、つないで分かった持ち主から名前の案を出し、預ける前に相手を返す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const reply = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      assert.isTrue(reply.ok);
      if (!reply.ok) return;
      assert.deepStrictEqual(
        { source: reply.value.source, who: reply.value.who, label: reply.value.suggestedLabel, same: reply.value.same },
        { source: "github", who: "yutaura@github.com", label: "GitHub（yutaura）", same: null },
      );
      assert.lengthOf(yield* (yield* DocumentStore).list("secret"), 0);
      assert.lengthOf(yield* accounts.all(), 0);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura" } }))));
  });

  it.effect("名前と範囲を決めて足すと、持ち主から ID を決めて、つないだトークンを預ける（名前を英小文字で聞かない）", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "会社の GitHub", repositories: ["acme/*"] });
      assert.deepStrictEqual(reply.ok ? [reply.value.id, reply.value.label, reply.value.who, reply.value.scopeText] : reply, ["github-yutaura", "会社の GitHub", "yutaura@github.com", "acme/* だけ"]);
      assert.deepStrictEqual(yield* stored("LIVE_TODO_SECRET_GITHUB_YUTAURA_TOKEN"), Option.some("ghp_entered"));
      assert.deepStrictEqual((Option.getOrThrow(yield* accounts.find("github-yutaura")).scope as { repositories?: unknown }).repositories, ["acme/*"]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura" } }))));
  });

  it.effect("名前を空のまま足したら、つないだアカウントからの案を使い、範囲を決めなければ関わるものすべてにする", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "  ", repositories: null });
      assert.deepStrictEqual(reply.ok ? [reply.value.label, reply.value.scopeText] : reply, ["GitHub（yutaura）", "自分が関わる PR・issue すべて"]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura" } }))));
  });

  it.effect("リポジトリの形でない範囲は、足さずに書き方を伝える", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "", repositories: ["acme"] });
      assert.deepStrictEqual(reply, { ok: false, reason: "リポジトリは owner/repo か owner/* の形で、1 行に 1 つ書いてください（acme）" });
      assert.lengthOf(yield* accounts.all(), 0);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura" } }))));
  });

  it.effect("同じ ID がほかの持ち主に使われていれば、番号を足して重ならない ID にする", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "yutaura", label: "前の", token: Redacted.make("ghp_other") });
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "", repositories: null });
      assert.deepStrictEqual(reply.ok ? reply.value.id : reply, "github-yutaura-2");
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura", ghp_other: "someone" } }))));
  });

  it.effect(specOf(AccountSpec, { scenario: "外したアカウントと同じ origin では、新しく足さない（戻す）" }) + "：つないで相手が分かった時点で、前に外したアカウントだと知らせ、足すと戻す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const first = yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered") });
      if (!first.ok) return assert.fail(first.reason);
      yield* service.remove("github-work");
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      assert.deepStrictEqual(connected.value.same, { id: "github-work", label: "会社の GitHub", status: "外した" });
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "", repositories: null });
      assert.deepStrictEqual(reply.ok ? [reply.value.id, reply.value.status, reply.value.label] : reply, ["github-work", "つないでいる", "会社の GitHub"]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });

  it.effect("もう足しているアカウントにつないだら、足せないことを相手と一緒に返す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered") });
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      assert.deepStrictEqual(connected.ok ? connected.value.same : connected, { id: "github-work", label: "会社の GitHub", status: "つないでいる" });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });

  it.effect("やめたら、つないだときのトークンを忘れ、あとから足せない", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      yield* service.cancelAdd(connected.value.pendingId);
      assert.deepStrictEqual(yield* service.finishAdd(connected.value.pendingId, { label: "", repositories: null }), { ok: false, reason: "つないだときの情報が見つかりません。もう一度つないでください" });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });

  it.effect("トークンが通らなければ、つながずに入れ直すよう伝える", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* AccountService).connectGitHub(Redacted.make("ghp_wrong")), {
        ok: false,
        reason: "トークンが通りません。GitHub でトークンを確かめて、入れ直してください（入れたトークンは預かっていません）",
      });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen))));
  });

  it.effect("Gmail は、Google にサインインしてから、gws でログインしたアカウントを相手として返す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectGmail({ signIn: true });
      if (!connected.ok) return assert.fail(connected.reason);
      assert.deepStrictEqual([connected.value.who, connected.value.suggestedLabel], ["me@example.com", "Gmail（me@example.com）"]);
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "私用の Gmail", repositories: null });
      assert.deepStrictEqual(reply.ok ? [reply.value.id, reply.value.label] : reply, ["gmail-me-example-com", "私用の Gmail"]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen))));
  });

  it.effect("Slack は、アプリが開いたログイン画面で読み取ったセッションで確かめ、足すときに預ける（ADR-0010）", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectSlack({ workspace: "" });
      if (!connected.ok) return assert.fail(connected.reason);
      assert.deepStrictEqual([connected.value.who, connected.value.suggestedLabel], ["acme.slack.com", "Slack（Acme）"]);
      assert.deepStrictEqual(seen.slack, [["xoxc-login", "xoxd-login"]]);
      assert.lengthOf(yield* (yield* DocumentStore).list("secret"), 0);
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "", repositories: null });
      assert.deepStrictEqual(reply.ok ? reply.value.id : reply, "slack-acme");
      assert.deepStrictEqual(yield* stored(SLACK_TOKEN), Option.some("xoxc-login"));
      assert.strictEqual((Option.getOrThrow(yield* accounts.find("slack-acme")).scope as { userAgent: string }).userAgent, "Mozilla/5.0 (Chrome)");
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-login|xoxd-login": { userId: "U1", team: "T1" } } }), undefined, captured("xoxc-login", "xoxd-login"))));
  });

  it.effect("Slack のログインが終わらなかった（窓を閉じた・時間切れ）なら、もう一度開くよう伝える", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* AccountService).connectSlack({ workspace: "" }), { ok: false, reason: "Slack のログインが終わりませんでした。ログイン画面をもう一度開いてください" });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen))));
  });

  it.effect("Slack のセッションを手で入れることもできる（ログイン画面が使えないとき）", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const connected = yield* (yield* AccountService).connectSlackManually({ workspace: "acme.slack.com", userAgent: "Mozilla/5.0", token: Redacted.make("xoxc-1"), cookie: Redacted.make("xoxd-1") });
      assert.deepStrictEqual(connected.ok ? connected.value.who : connected, "acme.slack.com");
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-1|xoxd-1": { userId: "U1", team: "T1" } } }))));
  });
});

describe(specOf(AccountSpec.changeScope), () => {
  it.effect("GitHub の取り込む範囲を変えると、範囲から外れたリポジトリの事実を返し、広げたかを返す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered") });
      const reply = yield* service.changeScope("github-work", ["acme/api"]);
      assert.deepStrictEqual(reply.ok ? [reply.value.account.scopeText, reply.value.widened] : reply, ["acme/api だけ", false]);
      const widened = yield* service.changeScope("github-work", null);
      assert.deepStrictEqual(widened.ok ? [widened.value.account.scopeText, widened.value.widened] : widened, ["自分が関わる PR・issue すべて", true]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });

  it.effect(specOf(AccountSpec.changeScope, "外していないときだけ"), () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered") });
      yield* service.remove("github-work");
      assert.deepStrictEqual(yield* service.changeScope("github-work", ["acme/api"]), { ok: false, reason: "外していないときだけ" });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });

  it.effect("範囲を変える前に、今と変えたあとで当てはまるリポジトリの数と、範囲の外として消える事実の数を見せる", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered"), repositories: ["acme/*"] });
      const preview = yield* service.scopePreview("github-work", ["acme/api"]);
      assert.deepStrictEqual(preview.ok ? preview.value : preview, { before: 3, after: 1, sample: ["acme/api"], removedFacts: 0 });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });
});

describe(specOf(AccountSpec.remove) + "（外す前に、何が起きるかを見せる）", () => {
  it.effect("外す前に、取り込んだ事実の数と、取りやめる承認待ちの書き込みの数を返す", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addGitHub({ key: "work", label: "会社の GitHub", token: Redacted.make("ghp_entered") });
      assert.deepStrictEqual(yield* service.removalPreview("github-work"), { ok: true, value: { facts: 0, pendingWrites: 0 } });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "me" } }))));
  });
});

describe(specOf(AccountSpec.connect) + "（Slack はログイン画面からつなぎ直す）", () => {
  it.effect("ログイン画面で読み取ったセッションと User-Agent に置き換えて、つなぎ直す（違う User-Agent で送らないよう、アカウントの User-Agent も替える）", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addSlack(slack({ token: "xoxc-old", cookie: "xoxd-old" }));
      yield* needsReconnect("slack-acme");
      const reply = yield* service.reconnectWithSlackLogin("slack-acme");
      assert.deepStrictEqual(reply.ok ? reply.value.status : reply, "つないでいる");
      assert.deepStrictEqual(yield* stored(SLACK_TOKEN), Option.some("xoxc-new"));
      assert.strictEqual((Option.getOrThrow(yield* accounts.find("slack-acme")).scope as { userAgent: string }).userAgent, "Mozilla/5.0 (Chrome)");
    }).pipe(
      Effect.provide(
        layerWith(gatewayFor(seen, { slack: { "xoxc-old|xoxd-old": { userId: "U1", team: "T1" }, "xoxc-new|xoxd-new": { userId: "U1", team: "T1" } } }), undefined, captured("xoxc-new", "xoxd-new")),
      ),
    );
  });

  it.effect("ログインが終わらなければ、つなぎ直さずにもう一度開くよう伝える", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      yield* service.addSlack(slack({ token: "xoxc-old", cookie: "xoxd-old" }));
      yield* needsReconnect("slack-acme");
      assert.deepStrictEqual(yield* service.reconnectWithSlackLogin("slack-acme"), { ok: false, reason: "Slack のログインが終わりませんでした。ログイン画面をもう一度開いてください" });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { slack: { "xoxc-old|xoxd-old": { userId: "U1", team: "T1" } } }))));
  });
});

describe("GitHub をつなぐのを待たせない", () => {
  it.effect("つなぐ段では持ち主だけを確かめ、リポジトリの一覧は取りに行かない（範囲を選ぶまで要らないため）", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      yield* (yield* AccountService).connectGitHub(Redacted.make("ghp_entered"));
      assert.deepStrictEqual([seen.github.length, seen.repositories ?? 0], [1, 0]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura" } }))));
  });

  it.effect("範囲を選ぶときに、つないだトークンでリポジトリの一覧を取り、二度目からは取り直さない", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      assert.deepStrictEqual(yield* service.pendingRepositories(connected.value.pendingId), { ok: true, value: ["acme/api", "acme/web", "acme/infra", "me/dotfiles"] });
      yield* service.pendingRepositories(connected.value.pendingId);
      assert.strictEqual(seen.repositories, 1);
      assert.deepStrictEqual(yield* service.pendingRepositories("pending-404"), { ok: false, reason: "つないだときの情報が見つかりません。もう一度つないでください" });
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura" } }))));
  });

  it.effect("足すときは、つなぐ段で確かめた持ち主を使い、GitHub に確かめ直さない", () => {
    const seen: Seen = { github: [], slack: [] };
    return Effect.gen(function* () {
      const service = yield* AccountService;
      const connected = yield* service.connectGitHub(Redacted.make("ghp_entered"));
      if (!connected.ok) return assert.fail(connected.reason);
      const reply = yield* service.finishAdd(connected.value.pendingId, { label: "", repositories: null });
      assert.isTrue(reply.ok);
      assert.deepStrictEqual(seen.github, ["ghp_entered"]);
    }).pipe(Effect.provide(layerWith(gatewayFor(seen, { github: { ghp_entered: "yutaura" } }))));
  });
});
