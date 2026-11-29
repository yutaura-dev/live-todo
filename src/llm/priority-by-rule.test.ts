import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { decisionsTest, probability } from "./decision/test-double.js";
import { generationTest } from "./generation/test-double.js";
import { priorityLevelByRule } from "./priority-by-rule.js";
import { answered, unanswered } from "./shared/answer.js";
import type { TaskMaterial } from "./shared/materials.js";

const task: TaskMaterial = { id: "t1", title: "申請を出す", brief: "", status: "やること", completion: "まだ", due: null, blocksOthers: false, plan: [], facts: [] };
const input = { task, facts: [], today: "2026-11-29" };
const due = (day: string) => ({ text: day, earliest: `${day}T00:00:00+09:00`, latest: `${day}T23:59:59+09:00`, precision: "日" as const });
const read = (o: { due?: ReturnType<typeof due> | null; effort?: "easy" | "normal" | null; waitUnknown?: boolean }) => () =>
  answered({ due: o.due ?? null, effort: o.effort ?? null, wait: null, waitUnknown: o.waitUnknown ?? false });
const level = (now: number, today: number, within3: number) => () => ({ now: probability(now), today: probability(today), within3: probability(within3), within10: probability(0.95), within30: probability(0.95) });

const run = (gen: ReturnType<typeof generationTest>, dec: ReturnType<typeof decisionsTest>) =>
  priorityLevelByRule(input).pipe(Effect.provide(Layer.merge(gen.layer, dec.layer)));

describe("優先度を、読み取った期日から規則で決める", () => {
  it.effect("規則でラベルが出れば、Decisions に聞かない", () => {
    const gen = generationTest({ "priority.deadline": read({ due: due("2026-12-09"), effort: "normal" }) });
    const dec = decisionsTest({});
    return Effect.gen(function* () {
      assert.strictEqual(yield* run(gen, dec), "10 日以内");
      assert.strictEqual(dec.calls.length, 0);
    });
  });

  it.effect("規則が今日中なら、今すぐかを問いに聞き、今すぐでなければ今日中", () => {
    const gen = generationTest({ "priority.deadline": read({ due: due("2026-11-29"), effort: "easy" }) });
    return Effect.gen(function* () {
      assert.strictEqual(yield* run(gen, decisionsTest({ "priority.level": level(0.9, 0.95, 0.95) })), "今すぐ");
      assert.strictEqual(yield* run(gen, decisionsTest({ "priority.level": level(0.1, 0.2, 0.95) })), "今日中");
    });
  });

  it.effect("手間だけで間に合わない（期日はまだ過ぎていない）ときは、今すぐかを問いに聞く。期日を過ぎていれば今すぐ", () => {
    const today = generationTest({ "priority.deadline": read({ due: due("2026-11-29"), effort: "normal" }) });
    const overdue = generationTest({ "priority.deadline": read({ due: due("2026-11-28"), effort: "easy" }) });
    return Effect.gen(function* () {
      assert.strictEqual(yield* run(today, decisionsTest({ "priority.level": level(0.1, 0.9, 0.95) })), "今日中");
      assert.strictEqual(yield* run(overdue, decisionsTest({})), "今すぐ");
    });
  });

  it.effect("期日がない・見込みの分からない待ちがある・読み取れなかったときは、問いの答えを使う", () => {
    const dec = () => decisionsTest({ "priority.level": level(0.05, 0.1, 0.9) });
    return Effect.gen(function* () {
      assert.strictEqual(yield* run(generationTest({ "priority.deadline": read({}) }), dec()), "3 日以内");
      assert.strictEqual(yield* run(generationTest({ "priority.deadline": read({ due: due("2026-12-20"), waitUnknown: true }) }), dec()), "3 日以内");
      assert.strictEqual(yield* run(generationTest({ "priority.deadline": () => unanswered("Invalid") }), dec()), "3 日以内");
    });
  });

  it.effect("日付として読めない期日は、読み取れなかったものとして問いの答えを使う", () => {
    const broken = generationTest({ "priority.deadline": () => answered({ due: { text: "来年 5 月ごろ", earliest: "2027-05", latest: "2027-05", precision: "月" as const }, effort: null, wait: null, waitUnknown: false }) });
    return Effect.gen(function* () {
      assert.strictEqual(yield* run(broken, decisionsTest({ "priority.level": level(0.05, 0.1, 0.9) })), "3 日以内");
    });
  });

  it.effect("幅のある期日は、真ん中の日を期日として決める", () => {
    const december = generationTest({ "priority.deadline": () => answered({ due: { text: "12 月中", earliest: "2026-12-01T00:00:00+09:00", latest: "2026-12-31T23:59:59+09:00", precision: "月" as const }, effort: "normal", wait: null, waitUnknown: false }) });
    return Effect.gen(function* () {
      assert.strictEqual(yield* run(december, decisionsTest({})), "30 日以内");
    });
  });

  it.effect("計画のまだの Action Item に手間があれば、それを足して引く", () => {
    const planned = { ...input, task: { ...task, plan: [{ title: "書類を集める", status: "まだ" as const, completes: false, effort: "hard" as const, due: null, depth: 0 }] } };
    const gen = generationTest({ "priority.deadline": read({ due: due("2026-12-03"), effort: "easy" }) });
    return Effect.gen(function* () {
      assert.strictEqual(yield* priorityLevelByRule(planned).pipe(Effect.provide(Layer.merge(gen.layer, decisionsTest({}).layer))), "3 日以内");
    });
  });
});
