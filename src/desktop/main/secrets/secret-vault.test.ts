import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted } from "effect";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { SecretCipher, SecretVault } from "./secret-vault.js";

const docs = DocumentStore.layer.pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" })));
const vaultWith = (options: { overrides?: Record<string, string | undefined>; cipher?: Layer.Layer<SecretCipher> } = {}) =>
  SecretVault.layer(options.overrides ?? {}).pipe(Layer.provideMerge(Layer.mergeAll(docs, options.cipher ?? SecretCipher.reversible)));
const reveal = (value: Option.Option<Redacted.Redacted<string>>) => Option.map(value, Redacted.value);

describe("秘匿情報を預かる（SecretVault）", () => {
  it.effect("預けたものを、名前で読み出せる", () =>
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      yield* vault.put("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", Redacted.make("ghp_saved"));
      assert.deepStrictEqual(reveal(yield* vault.get("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN")), Option.some("ghp_saved"));
      assert.isTrue(yield* vault.has("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN"));
    }).pipe(Effect.provide(vaultWith())));

  it.effect("アプリのデータには暗号文だけを置き、平文を置かない", () =>
    Effect.gen(function* () {
      yield* (yield* SecretVault).put("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", Redacted.make("ghp_saved"));
      const rows = yield* (yield* DocumentStore).list("secret");
      assert.lengthOf(rows, 1);
      assert.notInclude(rows[0]?.body, "ghp_saved");
    }).pipe(Effect.provide(vaultWith())));

  it.effect("預かっていなければ none", () =>
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      assert.isTrue(Option.isNone(yield* vault.get("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN")));
      assert.isFalse(yield* vault.has("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN"));
    }).pipe(Effect.provide(vaultWith())));

  it.effect("上書きの環境変数があれば、預かったものよりそちらを使う（開発用）", () =>
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      yield* vault.put("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", Redacted.make("ghp_saved"));
      assert.deepStrictEqual(reveal(yield* vault.get("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN")), Option.some("ghp_from_env"));
    }).pipe(Effect.provide(vaultWith({ overrides: { LIVE_TODO_SECRET_GITHUB_WORK_TOKEN: "ghp_from_env" } }))));

  it.effect("空の環境変数は上書きにしない", () =>
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      yield* vault.put("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", Redacted.make("ghp_saved"));
      assert.deepStrictEqual(reveal(yield* vault.get("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN")), Option.some("ghp_saved"));
    }).pipe(Effect.provide(vaultWith({ overrides: { LIVE_TODO_SECRET_GITHUB_WORK_TOKEN: " " } }))));

  it.effect("safeStorage が使えなければ預からない（平文で保存しない）", () =>
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      assert.isFalse(yield* vault.canStore);
      const error = yield* Effect.flip(vault.put("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", Redacted.make("ghp_saved")));
      assert.strictEqual(error.reason, "キーチェーンが使えない");
      assert.lengthOf(yield* (yield* DocumentStore).list("secret"), 0);
      assert.isFalse(yield* vault.has("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN"));
    }).pipe(Effect.provide(vaultWith({ cipher: SecretCipher.unavailable }))));

  it.effect("消したら、もう読み出せない", () =>
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      yield* vault.put("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", Redacted.make("ghp_saved"));
      yield* vault.remove("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN");
      assert.isTrue(Option.isNone(yield* vault.get("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN")));
      assert.lengthOf(yield* (yield* DocumentStore).list("secret"), 0);
    }).pipe(Effect.provide(vaultWith())));

  it.effect("復号できない暗号文は、預かっていないのと同じに扱う（読めない値で外に問い合わせない）", () =>
    Effect.gen(function* () {
      yield* (yield* DocumentStore).put("secret", "LIVE_TODO_SECRET_GITHUB_WORK_TOKEN", JSON.stringify({ encrypted: "壊れた" }));
      assert.isTrue(Option.isNone(yield* (yield* SecretVault).get("LIVE_TODO_SECRET_GITHUB_WORK_TOKEN")));
    }).pipe(Effect.provide(vaultWith())));
});

describe("テスト用の預かり先（SecretVault.memory）", () => {
  it.effect("渡した値を預かっているものとして読み出せる", () =>
    Effect.gen(function* () {
      const vault = yield* SecretVault;
      assert.deepStrictEqual(reveal(yield* vault.get("A")), Option.some("a"));
      yield* vault.remove("A");
      assert.isFalse(yield* vault.has("A"));
    }).pipe(Effect.provide(SecretVault.memory({ A: "a" }))));
});
