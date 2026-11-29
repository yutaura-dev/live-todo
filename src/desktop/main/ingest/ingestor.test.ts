import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { StoreDatabase } from "../../../store/database.js";
import { SourceItemStore } from "../../../store/source-item-store.js";
import { sequentialIds } from "../task-service.js";
import { Ingestor, type Observed } from "./ingestor.js";
import { Option } from "effect";
import { specOf } from "@yutaura/live-spec/testing";
import * as SourceItemSpec from "../../../../specs/source-item.spec.ts";
import { DocumentStore } from "../../../store/document-store.js";
import type { Write } from "../../../domain/write/write.js";
import { writes } from "../writes/writes.js";

const layer = Ingestor.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provide(StoreDatabase.layer({ filename: ":memory:" })))),
  Layer.provide(sequentialIds("s")),
);
const observed = (state: string): Observed => ({
  externalId: "https://api.github.com/repos/acme/app/pulls/42",
  uri: "github://me@github.com/acme/app/pull/42",
  url: "https://github.com/acme/app/pull/42",
  stream: "通知",
  snapshot: { title: "axios を上げる", author: "dependabot[bot]", fact: { trusted: [{ key: "状態", value: state }], body: "" }, sourceUpdatedAt: null },
});
const watchedRows = (trusted: ReadonlyArray<{ key: string; value: string }>): Observed => ({
  externalId: "github://me@github.com/acme/app/pull/42",
  uri: "github://me@github.com/acme/app/pull/42",
  url: "https://github.com/acme/app/pull/42",
  stream: "関わっている",
  snapshot: { title: "axios を上げる", author: null, fact: { trusted, body: "" }, sourceUpdatedAt: null },
});
const ingest = (changes: Parameters<Ingestor["Service"]["ingest"]>[1]) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    return yield* (yield* Ingestor).ingest("github-work", changes);
  });

describe("Ingestor（Adapter が返した変化を、事実に反映する）", () => {
  it.effect("初めて届いたものは取り込み、届いたことを返す", () =>
    Effect.gen(function* () {
      const result = yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      assert.deepStrictEqual(result.map((r) => [r.event, r.item.id, r.item.uri]), [["appeared", "s1", "github://me@github.com/acme/app/pull/42"]]);
    }).pipe(Effect.provide(layer)));

  it.effect("同じ事実が中身を変えて届いたら、事実が変わる（2 件作らない）", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      const result = yield* ingest([{ kind: "upserted", item: observed("マージ済み") }]);
      assert.deepStrictEqual(result.map((r) => [r.event, r.item.id]), [["changed", "s1"]]);
    }).pipe(Effect.provide(layer)));

  it.effect("中身が同じなら、何も起きなかったことにする", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      assert.deepStrictEqual((yield* ingest([{ kind: "upserted", item: observed("開いている") }])).map((r) => r.event), ["unchanged"]);
    }).pipe(Effect.provide(layer)));

  it.effect("Source が削除されたと言った消え方は、消えた理由を「削除された」にする（言わなければ範囲の外になった）", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      const removed = yield* ingest([{ kind: "removed", externalId: "https://api.github.com/repos/acme/app/pulls/42", reason: "削除された" }]);
      assert.deepStrictEqual(removed.map((r) => r.item.history.at(-1)?.removal), ["削除された"]);
    }).pipe(Effect.provide(layer)));

  it.effect("消えたものは、外の ID で探して消えたにし、また届いたら戻す", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      const removed = yield* ingest([{ kind: "removed", externalId: "https://api.github.com/repos/acme/app/pulls/42" }]);
      assert.deepStrictEqual(removed.map((r) => [r.event, r.item.presence]), [["removed", "消えた"]]);
      const back = yield* ingest([{ kind: "upserted", item: observed("閉じた") }]);
      assert.deepStrictEqual(back.map((r) => [r.event, r.item.presence]), [["restored", "あり"]]);
    }).pipe(Effect.provide(layer)));

  it.effect("ほかの取り込みが書いた行は、届いた姿に行がなくても残す（通知が、見張りの書いた conflict の行を消さない）", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      yield* (yield* Ingestor).watched("github-work", watchedRows([{ key: "状態", value: "開いている" }, { key: "conflict", value: "あり" }]));
      const result = yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      assert.deepStrictEqual(result.map((r) => r.event), ["unchanged"]);
      assert.deepStrictEqual(result[0]!.item.latest.fact.trusted, [{ key: "状態", value: "開いている" }, { key: "conflict", value: "あり" }]);
    }).pipe(Effect.provide(layer)));

  it.effect("見張りが確かめた行は、本文と作った人を変えずに行だけを届け、見張りの取り込みとして見えるようにする", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: { ...observed("開いている"), snapshot: { ...observed("開いている").snapshot, fact: { trusted: [{ key: "状態", value: "開いている" }], body: "本文" } } } }]);
      const result = yield* (yield* Ingestor).watched("github-work", watchedRows([{ key: "conflict", value: "あり" }]));
      assert.strictEqual(result.event, "changed");
      assert.deepStrictEqual(
        { trusted: result.item.latest.fact.trusted, body: result.item.latest.fact.body, author: result.item.latest.author, streams: result.item.streams },
        { trusted: [{ key: "状態", value: "開いている" }, { key: "conflict", value: "あり" }], body: "本文", author: "dependabot[bot]", streams: ["通知", "関わっている"] },
      );
    }).pipe(Effect.provide(layer)));

  it.effect("まだ届いていない事実を見張りが確かめたら、取り込む", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const result = yield* (yield* Ingestor).watched("github-work", watchedRows([{ key: "conflict", value: "なし" }]));
      assert.deepStrictEqual([result.event, result.item.streams], ["appeared", ["関わっている"]]);
    }).pipe(Effect.provide(layer)));

  it.effect("見張りから外れても、ほかの取り込みに見えていれば消さず、どこにも見えなくなったら範囲の外として消す", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      const ingestor = yield* Ingestor;
      yield* ingestor.watched("github-work", watchedRows([{ key: "conflict", value: "なし" }]));
      const left = yield* ingestor.leave(observed("").uri, "関わっている");
      assert.deepStrictEqual(left.map((r) => [r.event, r.item.streams]), [["unchanged", ["通知"]]]);
      const only = yield* ingestor.watched("github-work", { ...watchedRows([{ key: "conflict", value: "なし" }]), uri: "github://me@github.com/acme/app/pull/7", externalId: "github://me@github.com/acme/app/pull/7" });
      const gone = yield* ingestor.leave(only.item.uri, "関わっている");
      assert.deepStrictEqual(gone.map((r) => [r.event, r.item.presence, r.item.history.at(-1)?.removal]), [["removed", "消えた", "範囲の外になった"]]);
    }).pipe(Effect.provide(layer)));

  it.effect("見張りだけに見えていた事実を範囲の外として消したら、見えている種類も残さない", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const ingestor = yield* Ingestor;
      yield* ingestor.watched("github-work", watchedRows([{ key: "conflict", value: "なし" }]));
      const gone = yield* ingestor.leave(watchedRows([]).uri, "関わっている");
      assert.deepStrictEqual(gone.map((r) => [r.event, r.item.presence, r.item.streams]), [["removed", "消えた", []]]);
    }).pipe(Effect.provide(layer)));

  it.effect("知らない事実が消えたと届いても、何もしない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ingest([{ kind: "removed", externalId: "unknown" }]), []);
    }).pipe(Effect.provide(layer)));
});

const pendingMerge = (id: string, uri: string): Write => ({
  id,
  stage: "承認待ち",
  approval: null,
  subject: { uri },
  place: null,
  created: null,
  operation: "github.merge",
  params: { method: "squash" },
  version: "abc",
  summary: "merge する",
  requestedBy: { type: "actionItem", taskId: "t1", actionItemId: "a1" },
  failure: null,
  finishedAt: null,
});
const stageOf = (id: string) => Effect.map(writes.find(id), (found) => Option.getOrThrow(found).stage);

describe(specOf(SourceItemSpec.update), () => {
  it.effect("対象が閉じた（マージされた）なら、その対象への承認待ちの書き込みを取りやめる（ほかの対象への書き込みは残す）", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      yield* writes.save(pendingMerge("w1", "github://me@github.com/acme/app/pull/42"));
      yield* writes.save(pendingMerge("w2", "github://me@github.com/acme/app/pull/43"));
      yield* ingest([{ kind: "upserted", item: observed("マージ済み") }]);
      assert.deepStrictEqual([yield* stageOf("w1"), yield* stageOf("w2")], ["取りやめた", "承認待ち"]);
    }).pipe(Effect.provide(layer)));

  it.effect("開いたまま変わっただけなら、承認待ちの書き込みは残す", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      yield* writes.save(pendingMerge("w1", "github://me@github.com/acme/app/pull/42"));
      yield* ingest([{ kind: "upserted", item: { ...observed("開いている"), snapshot: { ...observed("開いている").snapshot, title: "axios を 1.8 に上げる" } } }]);
      assert.strictEqual(yield* stageOf("w1"), "承認待ち");
    }).pipe(Effect.provide(layer)));
});

describe(specOf(SourceItemSpec.remove), () => {
  it.effect("対象が消えたら、その対象への承認待ちの書き込みを取りやめる", () =>
    Effect.gen(function* () {
      yield* ingest([{ kind: "upserted", item: observed("開いている") }]);
      yield* writes.save(pendingMerge("w1", "github://me@github.com/acme/app/pull/42"));
      yield* ingest([{ kind: "removed", externalId: observed("開いている").externalId }]);
      assert.strictEqual(yield* stageOf("w1"), "取りやめた");
    }).pipe(Effect.provide(layer)));

  it.effect("見張りにも見えなくなって消えたら、承認待ちの書き込みを取りやめる", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
      const ingestor = yield* Ingestor;
      yield* ingestor.watched("github-work", watchedRows([{ key: "状態", value: "開いている" }]));
      yield* writes.save(pendingMerge("w1", "github://me@github.com/acme/app/pull/42"));
      yield* ingestor.leave("github://me@github.com/acme/app/pull/42", "関わっている");
      assert.strictEqual(yield* stageOf("w1"), "取りやめた");
    }).pipe(Effect.provide(layer)));
});
