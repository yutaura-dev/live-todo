import { Clock, Duration, Effect, Layer, type Option } from "effect";
import { SlackClient } from "../../../sources/slack/slack-client.js";

/** 覚えた名前を使う長さ。表示名を変えた人もいるので、ずっとは使わない */
export const SLACK_NAME_TTL = Duration.hours(6);

/** Slack の人の名前（users.info の答え）。キーはワークスペースと人の ID。アプリを閉じれば消えてよい（次に起動したら問い合わせ直す） */
export type SlackNameCache = Map<string, { readonly name: Option.Option<string>; readonly at: number }>;

export const makeSlackNameCache = (): SlackNameCache => new Map();

/**
 * Slack の口の users.info を、覚えた名前で答える口に包む。
 * 取り込みの回ごとに Slack の口を作り直すので、口の中ではなく、回をまたいで残る cache に覚える（同じ人を回のたびに問い合わせ直すと、1 回の取り込みに十数分かかったため）。
 * 見つからなかった人（none）も覚える。問い合わせに失敗したとき（回数の上限など）は覚えない。
 * 送り主の bot のアプリ（userApp）も同じ users.info なので、同じ長さだけ覚える（メンションの送り主を、取り込みの回ごとに問い合わせ直さないため）
 */
export const withCachedNames = <E, R>(cache: SlackNameCache, workspace: string, client: Layer.Layer<SlackClient, E, R>) =>
  Layer.effect(
    SlackClient,
    Effect.gen(function* () {
      const inner = yield* SlackClient;
      const remembered = <E2>(key: string, ask: Effect.Effect<Option.Option<string>, E2>) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const hit = cache.get(key);
          if (hit !== undefined && now - hit.at < Duration.toMillis(SLACK_NAME_TTL)) return hit.name;
          const name = yield* ask;
          cache.set(key, { name, at: now });
          return name;
        });
      return SlackClient.of({
        ...inner,
        userName: (userId) => remembered(`${workspace}:${userId}`, inner.userName(userId)),
        userApp: (userId) => remembered(`app:${workspace}:${userId}`, inner.userApp(userId)),
      });
    }),
  ).pipe(Layer.provide(client));
