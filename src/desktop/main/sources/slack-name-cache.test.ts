import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { SlackClient, SlackRateLimitedError } from "../../../sources/slack/slack-client.js";
import { slackClientStub } from "../../../sources/slack/test-client.js";
import { makeSlackNameCache, withCachedNames } from "./slack-name-cache.js";

const counting = (fail: { next: boolean } = { next: false }) => {
  const asked: string[] = [];
  const layer = Layer.succeed(
    SlackClient,
    slackClientStub({
      userName: (userId) =>
        Effect.gen(function* () {
          asked.push(userId);
          if (fail.next) {
            fail.next = false;
            return yield* new SlackRateLimitedError({ resetAt: "2026-12-01T00:01:00.000Z" });
          }
          return Option.some(`name-${userId}`);
        }),
    }),
  );
  return { asked, layer };
};
const nameOf = (userId: string) => Effect.flatMap(SlackClient, (client) => client.userName(userId));

describe("Slack の名前を覚えておく（取り込みのたびに users.info を問い合わせ直さないため）", () => {
  it.effect("同じ人の名前は、取り込みの回をまたいでも問い合わせ直さない", () =>
    Effect.gen(function* () {
      const cache = makeSlackNameCache();
      const { asked, layer } = counting();
      const first = yield* nameOf("U1").pipe(Effect.provide(withCachedNames(cache, "acme.slack.com", layer)));
      const second = yield* nameOf("U1").pipe(Effect.provide(withCachedNames(cache, "acme.slack.com", layer)));
      assert.deepStrictEqual([first, second, asked], [Option.some("name-U1"), Option.some("name-U1"), ["U1"]]);
    }));

  it.effect("6 時間たったら問い合わせ直す（表示名を変えた人がいるため）", () =>
    Effect.gen(function* () {
      const cache = makeSlackNameCache();
      const { asked, layer } = counting();
      const cached = withCachedNames(cache, "acme.slack.com", layer);
      yield* nameOf("U1").pipe(Effect.provide(cached));
      yield* TestClock.adjust("5 hours");
      yield* nameOf("U1").pipe(Effect.provide(cached));
      yield* TestClock.adjust("61 minutes");
      yield* nameOf("U1").pipe(Effect.provide(cached));
      assert.deepStrictEqual(asked, ["U1", "U1"]);
    }));

  it.effect("ワークスペースが違えば別の人として問い合わせる", () =>
    Effect.gen(function* () {
      const cache = makeSlackNameCache();
      const { asked, layer } = counting();
      yield* nameOf("U1").pipe(Effect.provide(withCachedNames(cache, "acme.slack.com", layer)));
      yield* nameOf("U1").pipe(Effect.provide(withCachedNames(cache, "other.slack.com", layer)));
      assert.strictEqual(asked.length, 2);
    }));

  it.effect("問い合わせに失敗したら覚えず、次はまた問い合わせる（回数の上限は取り込みの失敗として返す）", () =>
    Effect.gen(function* () {
      const cache = makeSlackNameCache();
      const fail = { next: true };
      const { asked, layer } = counting(fail);
      const cached = withCachedNames(cache, "acme.slack.com", layer);
      const failed = yield* nameOf("U1").pipe(Effect.provide(cached), Effect.flip);
      const name = yield* nameOf("U1").pipe(Effect.provide(cached));
      assert.deepStrictEqual([failed._tag, name, asked.length], ["SlackRateLimitedError", Option.some("name-U1"), 2]);
    }));
});

describe("Slack の bot のアプリを覚えておく（メンションのたびに users.info を問い合わせ直さないため）", () => {
  it.effect("同じ人のアプリは、取り込みの回をまたいでも問い合わせ直さない", () =>
    Effect.gen(function* () {
      const cache = makeSlackNameCache();
      const asked: string[] = [];
      const layer = Layer.succeed(SlackClient, slackClientStub({ userApp: (userId) => Effect.sync(() => (asked.push(userId), Option.some("A01BP7R4KNY"))) }));
      const appOf = (userId: string) => Effect.flatMap(SlackClient, (client) => client.userApp(userId)).pipe(Effect.provide(withCachedNames(cache, "acme.slack.com", layer)));
      const first = yield* appOf("B1");
      const second = yield* appOf("B1");
      assert.deepStrictEqual([first, second, asked], [Option.some("A01BP7R4KNY"), Option.some("A01BP7R4KNY"), ["B1"]]);
    }));
});
