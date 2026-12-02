import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { complete, create, dismiss, setDue, type Task } from "../domain/task/task.js";
import { StoreDatabase } from "./database.js";
import { TaskStore } from "./task-store.js";
import { tasks } from "./schema.js";

const layer = TaskStore.layer.pipe(Layer.provideMerge(StoreDatabase.layer({ filename: ":memory:" })));
const user = { kind: "user" } as const;
const none = { effects: "完了したときにすることがない", added: "足した項目はすべて済んだ" } as const;

const newTask = (id: string, title: string) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T09:00:00Z").epochMilliseconds);
    return yield* create({ id, title, actor: user, origin: "手で足した" });
  });

describe("TaskStore（Task と、その出来事を保存する）", () => {
  it.effect("保存した Task を、出来事も含めてそのまま読み出せる", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const task = yield* setDue(yield* newTask("t1", "請求書を送る"), user, {
        text: "金曜まで",
        earliest: "2026-12-04T00:00:00.000Z",
        latest: "2026-12-04T23:59:59.000Z",
        precision: "日",
      });
      yield* store.save(task);
      assert.deepStrictEqual(yield* store.find("t1"), Option.some(task));
    }).pipe(Effect.provide(layer)));

  it.effect("保存し直すと、前の出来事は残したまま、新しい出来事だけを足す", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const task = yield* newTask("t1", "請求書を送る");
      yield* store.save(task);
      const done = yield* complete(task, user, "自分で完了にした", none);
      yield* store.save(done);
      const found = Option.getOrThrow(yield* store.find("t1"));
      assert.deepStrictEqual(found.history, done.history);
      assert.strictEqual(found.status, "終わった");
    }).pipe(Effect.provide(layer)));

  it.effect("ない Task は none", () =>
    Effect.gen(function* () {
      assert.isTrue(Option.isNone(yield* (yield* TaskStore).find("nope")));
    }).pipe(Effect.provide(layer)));

  it.effect("ボードには、やらないことにした Task を出さない（やること・完了待ち・やり終えたものだけ）", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const open: Task = yield* newTask("t1", "開いている");
      const done = yield* complete(yield* newTask("t2", "やり終えた"), user, "自分で完了にした", none);
      const gone = yield* dismiss(yield* newTask("t3", "片付けた"), user, "自分で片付けた", "頼んだものはない");
      yield* Effect.forEach([open, done, gone], store.save);
      assert.deepStrictEqual((yield* store.listForBoard()).map((task) => task.id).sort(), ["t1", "t2"]);
    }).pipe(Effect.provide(layer)));

  it.effect("ユーザーがやらないことにした Task だけを読み出す（AI がもう要らないと判定した・やり終えた Task は入らない）", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const declined = yield* dismiss(yield* newTask("t1", "片付けた"), user, "自分で片付けた", "頼んだものはない");
      const gone = yield* dismiss(yield* newTask("t2", "もう要らない"), { kind: "agent" }, "もう要らなくなった", "頼んだものはない");
      const done = yield* complete(yield* newTask("t3", "やり終えた"), user, "自分で完了にした", none);
      const open = yield* newTask("t4", "開いている");
      yield* Effect.forEach([declined, gone, done, open], store.save);
      assert.deepStrictEqual((yield* store.listDeclined()).map((task) => task.id), ["t1"]);
    }).pipe(Effect.provide(layer)));

  it.effect("事実を持つ Task は、やらないことにした Task も含めて読み出す", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const t1 = { ...(yield* newTask("t1", "請求書を送る")), sourceItemIds: ["s1"] };
      yield* store.save(yield* dismiss(t1, user, "自分で片付けた", "頼んだものはない"));
      yield* store.save({ ...(yield* newTask("t2", "見積もりを出す")), sourceItemIds: ["s1", "s2"] });
      yield* store.save({ ...(yield* newTask("t3", "別の件")), sourceItemIds: ["s2"] });
      assert.deepStrictEqual((yield* store.listHolding("s1")).map((task) => task.id).sort(), ["t1", "t2"]);
    }).pipe(Effect.provide(layer)));
});

describe("Task の番号（task.spec の number: 作った順に 1 から振り、あとから変えない）", () => {
  it.effect("初めて保存した順に、1 から番号を振る", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      yield* store.save(yield* newTask("a", "請求書を送る"));
      yield* store.save(yield* newTask("b", "PR を見る"));
      assert.deepStrictEqual([...(yield* store.numbersOf(["a", "b"]))], [["a", 1], ["b", 2]]);
    }).pipe(Effect.provide(layer)));

  it.effect("保存し直しても番号は変わらず、次の Task はその続きになる", () =>
    Effect.gen(function* () {
      const store = yield* TaskStore;
      const first = yield* newTask("a", "請求書を送る");
      yield* store.save(first);
      yield* store.save(yield* newTask("b", "PR を見る"));
      yield* store.save(yield* complete(first, user, "自分で完了にした", none));
      yield* store.save(yield* newTask("c", "返信する"));
      assert.deepStrictEqual([...(yield* store.numbersOf(["a", "b", "c"]))], [["a", 1], ["b", 2], ["c", 3]]);
    }).pipe(Effect.provide(layer)));

  it.effect("番号を振る前の版で作った Task には、開いたときに作った順に振る（終わった Task も含める）", () =>
    Effect.gen(function* () {
      const db = yield* StoreDatabase;
      const row = (id: string, createdAt: string, status: string) => ({ id, status, completion: "未定", title: id, blocksOthers: false, createdAt, updatedAt: createdAt });
      yield* db.insert(tasks).values([row("later", "2026-11-29T00:00:00Z", "やること"), row("earlier", "2026-11-28T00:00:00Z", "終わった")]).pipe(Effect.orDie);
      const numbers = yield* Effect.gen(function* () {
        return yield* (yield* TaskStore).numbersOf(["earlier", "later"]);
      }).pipe(Effect.provide(TaskStore.layer));
      assert.deepStrictEqual([...numbers], [["earlier", 1], ["later", 2]]);
    }).pipe(Effect.provide(StoreDatabase.layer({ filename: ":memory:" }))));
});
