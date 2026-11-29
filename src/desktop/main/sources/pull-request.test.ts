import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Option } from "effect";
import * as AccountSpec from "../../../../specs/account.spec.ts";
import { addAccount, connect } from "../../../domain/account/account.js";
import { GitHubRequestError } from "../../../sources/github/github-adapter.js";
import { StoreDatabase } from "../../../store/database.js";
import { DocumentStore } from "../../../store/document-store.js";
import { accounts } from "./account-service.js";
import { isTokenRejected, rejectTokenOf } from "./pull-request.js";

const user = { kind: "user" } as const;
const URI = "github://me@github.com/acme/app/pull/42";

const seedAccount = Effect.gen(function* () {
  const added = yield* addAccount({ id: "github-work", origin: "github://me@github.com", label: "会社の GitHub", scope: { kind: "github", secret: "S", login: "me", teams: [] } }, user, "同じ origin のアカウントはない");
  yield* accounts.save(yield* connect(added, user, "いま入れた", "通った"));
});

describe(specOf(AccountSpec.reject) + "（アプリが、書き込み・見張りでトークンが通らないことに気づく）", () => {
  it.effect("PR のアカウントを、トークンが切れたとして、つなぎ直しが要るにする", () =>
    Effect.gen(function* () {
      yield* seedAccount;
      yield* rejectTokenOf(yield* DocumentStore)(URI);
      const account = Option.getOrThrow(yield* accounts.find("github-work"));
      assert.deepStrictEqual([account.status, account.problem], ["つなぎ直しが要る", "トークンが切れた"]);
    }).pipe(Effect.provide(DocumentStore.layer), Effect.provide(StoreDatabase.layer({ filename: ":memory:" }))));

  it.effect("ほかのアカウントの対象なら、つないでいるアカウントを変えない", () =>
    Effect.gen(function* () {
      yield* seedAccount;
      yield* rejectTokenOf(yield* DocumentStore)("github://other@github.com/acme/app/pull/1");
      assert.strictEqual(Option.getOrThrow(yield* accounts.find("github-work")).status, "つないでいる");
    }).pipe(Effect.provide(DocumentStore.layer), Effect.provide(StoreDatabase.layer({ filename: ":memory:" }))));
});

describe("トークンが通らないと分かるのは、GitHub が 401 で答えたときだけ（403 は権限が足りないだけで、トークンは通っている）", () => {
  it("401 だけをトークンが通らないとする", () => {
    assert.deepStrictEqual(
      [401, 403, 500, undefined].map((status) => isTokenRejected(new GitHubRequestError({ message: "x", ...(status === undefined ? {} : { status }) }))),
      [true, false, false, false],
    );
  });
});
