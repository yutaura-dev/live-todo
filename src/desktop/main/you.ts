import { Context, Effect, Layer, Option, Schema } from "effect";
import type { FactContent } from "../../llm/shared/materials.js";
import { AiSettingsStore } from "../../store/ai-settings-store.js";
import { DocumentStore } from "../../store/document-store.js";
import { accounts } from "./sources/account-service.js";
import { GitHubScope, GmailScope, SlackScope } from "./sources/gateway.js";

/**
 * 事実の中の誰が自分かを、AI に渡す行（routing.spec）。事実のアカウントでの自分の名前と、ユーザーが書いたあなたについて（ai-settings.spec）。
 * cc で名前が挙がっただけの人を担当と読み違えないために、アプリが書く行として事実に添える
 */
export class You extends Context.Reference<{ linesFor(uri: string): Effect.Effect<ReadonlyArray<string>> }>("live-todo/desktop/You", {
  // 渡さなければ何も添えない（テスト・アカウントのない起動）
  defaultValue: () => ({ linesFor: () => Effect.succeed([]) }),
}) {
  static readonly live = Layer.effect(
    You,
    Effect.gen(function* () {
      const docs = yield* DocumentStore;
      const settings = yield* AiSettingsStore;
      const nameOf = (scope: unknown): string | null => {
        const github = Schema.decodeUnknownOption(GitHubScope)(scope);
        if (Option.isSome(github)) return `あなたの GitHub での名前: @${github.value.login}`;
        const slack = Schema.decodeUnknownOption(SlackScope)(scope);
        if (Option.isSome(slack)) {
          if (slack.value.name !== undefined) return `あなたの Slack での名前: @${slack.value.name}`;
          return slack.value.userId === undefined ? null : `あなたの Slack のユーザー ID: ${slack.value.userId}`;
        }
        const gmail = Schema.decodeUnknownOption(GmailScope)(scope);
        return Option.isSome(gmail) ? `あなたのメールアドレス: ${gmail.value.email}` : null;
      };
      const linesFor = (uri: string) =>
        Effect.gen(function* () {
          // 読めないときは添えずに判定する（添えるのは手がかりで、なくても判定はできる）
          const owner = (yield* accounts.all().pipe(Effect.orElseSucceed(() => []))).find((account) => uri.startsWith(`${account.origin}/`));
          const name = owner === undefined ? null : nameOf(owner.scope);
          const profile = ((yield* settings.load()).profile ?? "").trim();
          return [...(name === null ? [] : [name]), ...(profile === "" ? [] : [`あなたについて（あなたが書いた）: ${profile}`])];
        }).pipe(Effect.provideService(DocumentStore, docs));
      return { linesFor };
    }),
  );
}

/** 材料のアプリが書く行の後ろに、あなたの行を足す（外の人が書いた本文には混ぜない） */
export const withYou = <F extends FactContent>(fact: F, lines: ReadonlyArray<string>): F => (lines.length === 0 ? fact : { ...fact, appLines: [...fact.appLines, ...lines] });

/** テスト用。origin ごとに決めた行を返す */
export const youMemory = (byOrigin: Readonly<Record<string, ReadonlyArray<string>>>) =>
  Layer.succeed(You, { linesFor: (uri: string) => Effect.succeed(Object.entries(byOrigin).find(([origin]) => uri.startsWith(`${origin}/`))?.[1] ?? []) });
