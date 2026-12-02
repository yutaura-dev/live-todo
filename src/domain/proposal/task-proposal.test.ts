import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import * as Spec from "../../../specs/task-proposal.spec.ts";
import { accept, addFact, addItem, autoAccept, decline, dropPlannedItem, itemsOf, propose, removeItem, repropose, sourcesOf, supportItem, withdraw, withdrawFor } from "./task-proposal.js";

const ai = { kind: "agent" } as const;
const user = { kind: "user" } as const;
const reasonOf = <A, E extends { readonly reason: string }>(effect: Effect.Effect<A, E>) => Effect.map(Effect.flip(effect), (error) => error.reason);
const fresh = (kind: "新しい Task" | "既存の Task に足す" | "切り出す" = "新しい Task") =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    return yield* propose(
      { id: "p1", kind, title: "PR #42 をレビューする", brief: "レビューを頼まれている", targetTaskId: kind === "新しい Task" ? null : "t1", sourceItemId: "s1", judgment: "routing.work-needs-new-action v1 0.62" },
      ai,
    );
  });

describe("提案する（spec の initial）", () => {
  it.effect("AI が、事実 1 つと判定の記録を持って提案中で作る", () =>
    Effect.gen(function* () {
      const p = yield* fresh();
      assert.deepStrictEqual({ status: p.status, sourceItemIds: p.sourceItemIds, createdAt: p.createdAt }, { status: "提案中", sourceItemIds: ["s1"], createdAt: "2026-11-28T00:00:00.000Z" });
    }));

  it.effect("提案するのは AI だけ", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(propose({ id: "p1", kind: "新しい Task", title: "x", brief: "x", targetTaskId: null, sourceItemId: "s1", judgment: "j" }, user)), "AI だけ");
    }));
});

describe(specOf(Spec.addFact), () => {
  it.effect("関係する事実を足し、判定の記録を新しいものにする", () =>
    Effect.gen(function* () {
      const p = yield* addFact(yield* fresh(), ai, "s2", "routing.work-needs-new-action v1 0.78");
      assert.deepStrictEqual({ ids: p.sourceItemIds, judgment: p.judgment }, { ids: ["s1", "s2"], judgment: "routing.work-needs-new-action v1 0.78" });
    }));

  it.effect("同じ事実は二度足さない", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* addFact(yield* fresh(), ai, "s1", "j")).sourceItemIds, ["s1"]);
    }));

  it.effect(specOf(Spec.addFact, "AI だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(addFact(yield* fresh(), user, "s2", "j")), "AI だけ");
    }));

  it.effect(specOf(Spec.addFact, "提案中のときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(addFact(yield* decline(yield* fresh(), user), ai, "s2", "j")), "提案中のときだけ");
    }));
});

describe(specOf(Spec.autoAccept), () => {
  it.effect("確信が上がったら、AI が自動で受け入れる", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* autoAccept(yield* fresh(), ai, "閾値を超えた")).status, "受け入れた");
    }));

  it.effect(specOf(Spec.autoAccept, "AI だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(autoAccept(yield* fresh(), user, "閾値を超えた")), "AI だけ");
    }));

  it.effect(specOf(Spec.autoAccept, "提案中のときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(autoAccept(yield* decline(yield* fresh(), user), ai, "閾値を超えた")), "提案中のときだけ");
    }));

  it.effect(specOf(Spec.autoAccept, "切り出すかは、ユーザーが決める"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(autoAccept(yield* fresh("切り出す"), ai, "閾値を超えた")), "切り出すかは、ユーザーが決める");
    }));

  it.effect(specOf(Spec.autoAccept, "判定し直した確率が、自動の閾値を超えたときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(autoAccept(yield* fresh(), ai, "閾値に届かない")), "判定し直した確率が、自動の閾値を超えたときだけ");
    }));
});

describe(specOf(Spec.accept), () => {
  it.effect(specOf(Spec.accept, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(accept(yield* fresh(), ai)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.accept, "提案中のときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(accept(yield* accept(yield* fresh(), user), user)), "提案中のときだけ");
    }));
});

describe(specOf(Spec.decline), () => {
  it.effect(specOf(Spec.decline, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(decline(yield* fresh(), ai)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.decline, "提案中のときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(decline(yield* decline(yield* fresh(), user), user)), "提案中のときだけ");
    }));
});

describe(specOf(Spec.repropose), () => {
  it.effect("見送った提案の事実が行動を求めるように変われば、もう一度提案する", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* repropose(yield* decline(yield* fresh(), user), ai)).status, "提案中");
    }));

  it.effect(specOf(Spec.repropose, "AI だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(repropose(yield* decline(yield* fresh(), user), user)), "AI だけ");
    }));

  it.effect(specOf(Spec.repropose, "見送ったときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(repropose(yield* fresh(), ai)), "見送ったときだけ");
    }));
});

describe(specOf(Spec.withdraw), () => {
  it.effect(specOf(Spec.withdraw, "AI だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(withdraw(yield* fresh(), user)), "AI だけ");
    }));

  it.effect(specOf(Spec.withdraw, "提案中か見送ったときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(withdraw(yield* accept(yield* fresh(), user), ai)), "提案中か見送ったときだけ");
    }));
});

describe("足す提案は、寄せ先の Task ごとに 1 つの見直し案にまとめる（ADR-0028）", () => {
  const addProposal = Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    return yield* propose(
      { id: "p1", kind: "既存の Task に足す", title: "PR #42 をレビューする", brief: "頼まれた", targetTaskId: "t1", sourceItemId: "s1", judgment: "j", work: { title: "PR #42 をレビューする", detail: "頼まれた" } },
      ai,
    );
  });
  const item = (id: string, title: string, sourceItemId = "s2") => ({ id, title, detail: "頼まれた", sourceItemId });

  it.effect(specOf(Spec, { scenario: "寄せ先に見直し案があれば、足す提案を新しく作らない" }), () =>
    Effect.gen(function* () {
      const input = { id: "p2", kind: "既存の Task に足す" as const, title: "x", brief: "x", targetTaskId: "t1", sourceItemId: "s1", judgment: "j", openAddProposal: "ある" as const };
      assert.strictEqual(yield* reasonOf(propose(input, ai)), "寄せ先に提案中の足す提案がないときだけ（あれば、その見直し案の項目に足す）");
    }));

  it.effect("足す提案は、作業を最初の項目として持つ", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(itemsOf(yield* addProposal).map((i) => [i.title, i.sourceItemId]), [["PR #42 をレビューする", "s1"]]);
    }));

  it.effect("同じ寄せ先へ足す作業は、見直し案の項目に事実と一緒に足す", () =>
    Effect.gen(function* () {
      const next = yield* addItem(yield* addProposal, ai, item("i2", "リリースノートを書く"), "j2");
      assert.deepStrictEqual({ items: itemsOf(next).map((i) => i.title), facts: next.sourceItemIds, status: next.status }, { items: ["PR #42 をレビューする", "リリースノートを書く"], facts: ["s1", "s2"], status: "提案中" });
    }));

  it.effect(specOf(Spec.removeItem, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(removeItem(yield* addProposal, ai, "p1")), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.removeItem, "提案中のときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(removeItem(yield* decline(yield* addProposal, user), user, "p1")), "提案中のときだけ");
    }));

  it.effect(specOf(Spec.removeItem, "足す提案だけ（項目を並べるのは足す提案だけ）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(removeItem(yield* fresh(), user, "p1")), "足す提案だけ（項目を並べるのは足す提案だけ）");
    }));

  it.effect("項目を外すと、外した作業を覚え（同じ見直し案に戻さない）、ほかの項目が残れば提案のまま置く", () =>
    Effect.gen(function* () {
      const two = yield* addItem(yield* addProposal, ai, item("i2", "リリースノートを書く"), "j2");
      const next = yield* removeItem(two, user, "i2");
      assert.deepStrictEqual({ items: itemsOf(next).map((i) => i.title), removed: next.removedWorks?.map((w) => w.title), status: next.status }, { items: ["PR #42 をレビューする"], removed: ["リリースノートを書く"], status: "提案中" });
    }));

  it.effect(specOf(Spec.dropPlannedItem, "AI だけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(dropPlannedItem(yield* addProposal, user, "p1")), "AI だけ");
    }));

  it.effect(specOf(Spec.dropPlannedItem, "提案中のときだけ"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(dropPlannedItem(yield* decline(yield* addProposal, user), ai, "p1")), "提案中のときだけ");
    }));

  it.effect(specOf(Spec.dropPlannedItem, "足す提案だけ（項目を並べるのは足す提案だけ）"), () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonOf(dropPlannedItem(yield* fresh(), ai, "p1")), "足す提案だけ（項目を並べるのは足す提案だけ）");
    }));

  it.effect("計画に入った項目を除き、項目がなくなったら取り下げる（外した作業としては覚えない）", () =>
    Effect.gen(function* () {
      const two = yield* addItem(yield* addProposal, ai, item("i2", "リリースノートを書く"), "j2");
      const one = yield* dropPlannedItem(two, ai, "i2");
      assert.deepStrictEqual({ items: itemsOf(one).map((i) => i.title), removed: one.removedWorks ?? [], status: one.status }, { items: ["PR #42 をレビューする"], removed: [], status: "提案中" });
      assert.strictEqual((yield* dropPlannedItem(one, ai, "p1")).status, "取り下げた");
    }));

  it.effect("項目をすべて外したら、見送ったにする", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* removeItem(yield* addProposal, user, "p1")).status, "見送った");
    }));

  it.effect("自動で受け入れるときは、確信が上がった項目だけを見直し案から消し、ほかの項目が残れば提案のまま置く", () =>
    Effect.gen(function* () {
      const two = yield* addItem(yield* addProposal, ai, item("i2", "リリースノートを書く"), "j2");
      const partly = yield* autoAccept(two, ai, "閾値を超えた", "i2");
      assert.deepStrictEqual({ items: itemsOf(partly).map((i) => i.title), status: partly.status }, { items: ["PR #42 をレビューする"], status: "提案中" });
      assert.strictEqual((yield* autoAccept(partly, ai, "閾値を超えた", "p1")).status, "受け入れた");
    }));
});

describe("見直し案の項目は、それを求めている事実をいくつでも持つ（ADR-0028）", () => {
  const addProposal = Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe("2026-11-28T00:00:00Z").epochMilliseconds);
    return yield* propose(
      { id: "p1", kind: "既存の Task に足す", title: "告知する", brief: "頼まれた", targetTaskId: "t1", sourceItemId: "s1", judgment: "j", work: { title: "告知する", detail: "頼まれた" } },
      ai,
    );
  });

  it.effect("同じ作業を求める別の事実は、項目の事実として足す（提案の事実にも足す）", () =>
    Effect.gen(function* () {
      const next = yield* supportItem(yield* addProposal, ai, "p1", "s2", "j2");
      assert.deepStrictEqual({ sources: sourcesOf(itemsOf(next)[0]!), facts: next.sourceItemIds }, { sources: ["s1", "s2"], facts: ["s1", "s2"] });
    }));

  it.effect(specOf(Spec.withdraw) + ": もとの事実の 1 つが片付いても、同じ作業をまだ求める事実があれば、項目は残す", () =>
    Effect.gen(function* () {
      const supported = yield* supportItem(yield* addProposal, ai, "p1", "s2", "j2");
      const next = yield* withdrawFor(supported, ai, "s1");
      assert.deepStrictEqual({ status: next.status, sources: itemsOf(next).map(sourcesOf), facts: next.sourceItemIds }, { status: "提案中", sources: [["s2"]], facts: ["s2"] });
    }));

  it.effect("項目を持つ前に保存した足す提案は、提案の事実をすべて、1 つ目の項目の事実として読む", () =>
    Effect.gen(function* () {
      const legacy = { ...(yield* addFact(yield* addProposal, ai, "s2", "j")), items: null };
      assert.deepStrictEqual(itemsOf(legacy).map(sourcesOf), [["s1", "s2"]]);
    }));
});
