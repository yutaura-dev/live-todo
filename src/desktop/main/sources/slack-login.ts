import { Context, Effect, Layer, Option, type Redacted } from "effect";

/** ログイン画面で読み取った Slack のセッション。userAgent はログイン画面に設定した値で、同期でも同じものを使う（ADR-0010） */
export type CapturedSlackSession = {
  readonly token: Redacted.Redacted<string>;
  readonly cookie: Redacted.Redacted<string>;
  readonly userAgent: string;
  readonly workspace: string;
  readonly team: string;
};

/**
 * Slack のログイン画面を開き、ログインが済んだらセッションを読み取る口（ADR-0010）。
 * ログインが終わらなかった（窓を閉じた・時間切れ）なら none。実装は electron を使うので slack-login-live.ts に分け、テストでは差し替える
 */
export class SlackLogin extends Context.Service<SlackLogin, { capture(workspace: string): Effect.Effect<Option.Option<CapturedSlackSession>> }>()("live-todo/desktop/SlackLogin") {
  /** ログイン画面を開けない（テスト・ログイン画面のない環境）。手で入れる道を使ってもらう */
  static readonly unavailable = Layer.succeed(SlackLogin, SlackLogin.of({ capture: () => Effect.succeed(Option.none()) }));
}
