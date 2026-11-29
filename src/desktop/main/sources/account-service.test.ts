import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import * as AccountSpec from "../../../../specs/account.spec.ts";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { SecretCipher, SecretVault } from "../secrets/secret-vault.js";
import { AccountService, accounts } from "./account-service.js";
import { SourceGateway, type SlackSession } from "./gateway.js";

type Seen = { github: Array<string>; slack: Array<[string, string]> };

/** 渡されたトークン・セッションを残す Source。owner に書いたトークンだけを通す */
const gatewayFor = (seen: Seen, owners: { github?: Record<string, string>; slack?: Record<string, { userId: string; team: string }> } = {}) =>
  Layer.succeed(
    SourceGateway,
    SourceGateway.of({
      githubViewer: (token) =>
        Effect.sync(() => {
          seen.github.push(Redacted.value(token));
          const login = owners.github?.[Redacted.value(token)];
          return login === undefined ? Option.none() : Option.some({ login, teams: [] });
        }),
      gmailEmail: () => Effect.succeed(Option.some("me@example.com")),
      slackUser: (_scope, session: SlackSession) =>
        Effect.sync(() => {
          seen.slack.push([Redacted.value(session.token), Redacted.value(session.cookie)]);
          return Option.fromNullishOr(owners.slack?.[`${Redacted.value(session.token)}|${Redacted.value(session.cookie)}`]);
        }),
      fetch: () => Effect.succeed({ changes: [], nextCursor: null }),
    }),
  );

const docs = DocumentStore.layer.pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const layerWith = (gateway: Layer.Layer<SourceGateway>, vault?: Layer.Layer<SecretVault, never, DocumentStore>) =>
  AccountService.layer.pipe(Layer.provideMerge(Layer.mergeAll(gateway, vault ?? SecretVault.memory())), Layer.provideMerge(docs));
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
