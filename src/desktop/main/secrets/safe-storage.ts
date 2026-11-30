import { safeStorage } from "electron";
import { Effect, Layer, Redacted } from "effect";
import { SecretCipher, SecretCipherError } from "./secret-vault.js";

/** Electron の safeStorage（macOS ではキーチェーンの鍵）で暗号化する。electron を読むので、テストでは SecretCipher.reversible などに差し替える */
export const safeStorageCipher = Layer.succeed(
  SecretCipher,
  SecretCipher.of({
    // 使えるかを確かめられないときも、使えないに倒す（平文で保存しない）
    available: Effect.promise(() => safeStorage.isAsyncEncryptionAvailable().catch(() => false)),
    encrypt: (plain) =>
      Effect.tryPromise({
        try: async () => (await safeStorage.encryptStringAsync(Redacted.value(plain))).toString("base64"),
        catch: () => new SecretCipherError({ reason: "暗号化できない" }),
      }),
    decrypt: (encrypted) =>
      Effect.tryPromise({
        try: async () => Redacted.make((await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"))).result),
        catch: () => new SecretCipherError({ reason: "復号できない" }),
      }),
  }),
);
