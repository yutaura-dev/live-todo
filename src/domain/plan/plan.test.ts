import { assert, describe, it } from "@effect/vitest";
import { specOf } from "@yutaura/live-spec/testing";
import { Effect, Option, Schema } from "effect";
import * as Spec from "../../../specs/action-item.spec.ts";
import { type Definition, DefinitionSchema, observeCondition, finishByCondition, resetCondition, conditionOf, agentRunOf, appendItem, autoStartAgent, requestAgent, succeedByAgent, chooseOption, rechooseOption, fillBranch, autoRequestWrite, insertAfter, itemsOf, completeByWrite, completeItem, completionOf, effectsOf, fromDrafts, hasCompletionCriteria, type PlanGroup, reopenItem, setItemDue, skipItem, turnOf, withVersions } from "./plan.js";

const user = { kind: "user" } as const;
const ai = { kind: "agent" } as const;
const human = (title: string, completes = false): Definition => ({ title, effort: "easy", due: null, completes, how: { type: "human" } });
const reasonOf = <A, E extends { readonly reason: string }>(effect: Effect.Effect<A, E>) => Effect.map(Effect.flip(effect), (error) => error.reason);

let n = 0;
const nextId = () => `a${++n}`;
const serial = (): PlanGroup => fromDrafts({ type: "serial", items: [human("PR を読む"), human("コメントを返す", true)] }, nextId).plan;
const ids = (plan: PlanGroup) => plan.nodes.flatMap((node) => (node.type === "item" ? [node.item.id] : []));
const decisionPlan = (): PlanGroup =>
  fromDrafts(
    {
      type: "serial",
      items: [
        {
          title: "merge するか決める",
          effort: "easy",
          due: null,
          completes: false,
          how: {
            type: "decision",
            kind: "選ぶ",
            question: "型エラーがあるが merge するか",
            howToCheck: null,
            options: [
              { label: "merge する", then: { type: "planned", plan: { type: "serial", items: [human("merge する", true)] } } },
              { label: "調べる", then: { type: "planLater", direction: "原因を調べる" } },
            ],
          },
        },
      ],
    },
    nextId,
  ).plan;

describe("計画に完了条件の印の付いた項目があるか（routing.spec の判定 2）", () => {
  it("分かれ道の先が未定でも、印の付いた項目があればある", () => {
    const later = (label: string) => ({ label, then: { type: "planLater" as const, direction: label } });
    const plan = fromDrafts(
      { type: "serial", items: [{ title: "どう直すか決める", effort: "easy", due: null, completes: false, how: { type: "decision", kind: "選ぶ", question: "どう直すか", howToCheck: null, options: [later("調べる"), later("聞く")] } }, human("直す", true)] },
      nextId,
    ).plan;
    assert.deepStrictEqual([completionOf(plan), hasCompletionCriteria(plan)], ["未定", true]);
    assert.isFalse(hasCompletionCriteria(decisionPlan()));
  });
  it("計画がない・印の付いた項目をやらなくなったなら、ない", () => {
    assert.isFalse(hasCompletionCriteria(null));
  });
});

describe("計画の番", () => {
  it("前から順の並びは、まだのものの先頭にだけ番が来る", () => {
    const plan = serial();
    const [first, second] = ids(plan);
    assert.deepStrictEqual([turnOf(plan, first!), turnOf(plan, second!)], ["番が来ている", "番待ち"]);
  });

  it("同時の並びは、すべてに番が来る", () => {
    const plan = fromDrafts({ type: "parallel", items: [human("A"), human("B")] }, nextId).plan;
    assert.deepStrictEqual(ids(plan).map((id) => turnOf(plan, id)), ["番が来ている", "番が来ている"]);
  });
});

describe(specOf(Spec.complete), () => {
  it.effect("番が来ている Action Item を済ませると、次に番が来る", () =>
    Effect.gen(function* () {
      const plan = serial();
      const [first, second] = ids(plan);
      const next = yield* completeItem(plan, first!, user);
      assert.deepStrictEqual([turnOf(next, first!), turnOf(next, second!)], ["済んだ", "番が来ている"]);
    }));

  it.effect(specOf(Spec.complete, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(completeItem(plan, ids(plan)[0]!, ai)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.complete, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      const once = yield* completeItem(plan, ids(plan)[0]!, user);
      assert.strictEqual(yield* reasonOf(completeItem(once, ids(plan)[0]!, user)), "まだのときだけ");
    }));

  it.effect(specOf(Spec.complete, "番が来ているときだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(completeItem(plan, ids(plan)[1]!, user)), "番が来ているときだけ");
    }));

  it.effect(specOf(Spec.complete, "人か Claude Code が果たす Action Item だけ"), () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      assert.strictEqual(yield* reasonOf(completeItem(plan, ids(plan)[0]!, user)), "人か Claude Code が果たす Action Item だけ");
    }));
});

describe(specOf(Spec.reopen), () => {
  it.effect("済ませた Action Item を、まだに戻す", () =>
    Effect.gen(function* () {
      const plan = serial();
      const id = ids(plan)[0]!;
      const back = yield* reopenItem(yield* completeItem(plan, id, user), id, user);
      assert.strictEqual(turnOf(back, id), "番が来ている");
    }));

  it.effect(specOf(Spec.reopen, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      const id = ids(plan)[0]!;
      assert.strictEqual(yield* reasonOf(reopenItem(yield* completeItem(plan, id, user), id, ai)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.reopen, "済んだときだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(reopenItem(plan, ids(plan)[0]!, user)), "済んだときだけ");
    }));
});

describe(specOf(Spec.choose), () => {
  it.effect("先の計画が決まっている選択肢を選ぶと、その枝を差し込み、枝の中に番が来る", () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      const decisionId = ids(plan)[0]!;
      const chosen = yield* chooseOption(plan, decisionId, 0, user, nextId);
      const branch = chosen.nodes[1];
      assert.strictEqual(branch?.type, "branch");
      const inner = branch?.type === "branch" && branch.plan !== null ? ids(branch.plan)[0]! : "";
      assert.deepStrictEqual([turnOf(chosen, decisionId), turnOf(chosen, inner)], ["済んだ", "番が来ている"]);
    }));

  it.effect(specOf(Spec.choose, "分かれ道だけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(chooseOption(plan, ids(plan)[0]!, 0, user, nextId)), "分かれ道だけ");
    }));

  it.effect(specOf(Spec.choose, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      assert.strictEqual(yield* reasonOf(chooseOption(plan, ids(plan)[0]!, 0, ai, nextId)), "ユーザーだけ");
    }));
});

describe(specOf(Spec.skip), () => {
  it.effect("やらなくした Action Item は、番を次に渡す", () =>
    Effect.gen(function* () {
      const plan = serial();
      const [first, second] = ids(plan);
      const next = yield* skipItem(plan, first!, user);
      assert.deepStrictEqual([turnOf(next, first!), turnOf(next, second!)], ["やらない", "番が来ている"]);
    }));

  it.effect(specOf(Spec.skip, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      const id = ids(plan)[0]!;
      assert.strictEqual(yield* reasonOf(skipItem(yield* skipItem(plan, id, user), id, user)), "まだのときだけ");
    }));
});

describe("完了条件の状態（計画から導く）", () => {
  it("計画がなければ未定", () => {
    assert.strictEqual(completionOf(null), "未定");
  });

  it.effect("完了条件の Action Item がすべて済めば、満たした", () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(completionOf(plan), "まだ");
      const done = yield* completeItem(yield* completeItem(plan, ids(plan)[0]!, user), ids(plan)[1]!, user);
      assert.strictEqual(completionOf(done), "満たした");
    }));

  it("まだ選んでいない分かれ道に、選んでから考える選択肢があれば未定", () => {
    assert.strictEqual(completionOf(decisionPlan()), "未定");
  });

  it.effect("選んでから考える選択肢を選んだら、先の計画ができるまで未定", () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      assert.strictEqual(completionOf(yield* chooseOption(plan, ids(plan)[0]!, 1, user, nextId)), "未定");
    }));

  it("完了条件の Action Item が 1 つもなければ未定（計画の書き損じ）", () => {
    assert.strictEqual(completionOf(fromDrafts({ type: "serial", items: [human("読む")] }, nextId).plan), "未定");
  });
});

describe("下書きから完了したときにすることを置く", () => {
  it("中身（paramsJson）が JSON として読めなければ、空の中身にすり替えない（書き込み先が既定の方法で書き込まないように）", () => {
    const plan = fromDrafts({ type: "serial", items: [{ kind: "completionEffect", title: "merge する", subjectUri: "x", operation: "github.merge", paramsJson: '{"method":"rebase"' }] }, () => "e1").plan;
    assert.deepStrictEqual(effectsOf(plan).map((effect) => effect.params), [null]);
  });

  it("中身が JSON として読めれば、そのまま持つ", () => {
    const plan = fromDrafts({ type: "serial", items: [{ kind: "completionEffect", title: "merge する", subjectUri: "x", operation: "github.merge", paramsJson: '{"method":"rebase"}' }] }, () => "e1").plan;
    assert.deepStrictEqual(effectsOf(plan).map((effect) => effect.params), [{ method: "rebase" }]);
  });
});

describe("計画を立てたときの、書き込む対象の版（action-definition.value.ts の write・completion-effect.spec の version）", () => {
  const merge = { title: "merge する", effort: "easy" as const, due: null, completes: true, how: { type: "write" as const, subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: '{"method":"squash"}', trigger: "auto" as const } };
  const cleanup = { kind: "completionEffect" as const, title: "後片付けの merge", subjectUri: "github://me@github.com/acme/app/pull/43", operation: "github.merge", paramsJson: '{"method":"squash"}' };

  it.effect("書き込みの Action Item と完了したときにすることに、書き込み先が答えた今の版を持たせる（分かれ道の選択肢の先も）", () =>
    Effect.gen(function* () {
      const tree = {
        type: "serial" as const,
        items: [
          { title: "決める", effort: "easy" as const, due: null, completes: false, how: { type: "decision" as const, kind: "選ぶ" as const, question: "どうする", howToCheck: null, options: [{ label: "merge", then: { type: "planned" as const, plan: { type: "serial" as const, items: [merge] } } }] } },
          merge,
          cleanup,
        ],
      };
      const stamped = yield* withVersions(tree, (subjectUri) => Effect.succeed(subjectUri.endsWith("/42") ? "head42" : "head43"));
      let k = 0;
      const plan = fromDrafts(stamped, () => `v${++k}`).plan;
      const versionOf = (item: ReturnType<typeof itemsOf>[number]) => (item.definition.how.type === "write" ? item.definition.how.version : undefined);
      assert.deepStrictEqual(itemsOf(plan).map(versionOf), [undefined, "head42"]);
      assert.deepStrictEqual(effectsOf(plan).map((effect) => effect.version), ["head43"]);
      const chosen = yield* chooseOption(plan, itemsOf(plan)[0]!.id, 0, user, () => `v${++k}`);
      assert.deepStrictEqual(itemsOf(chosen).map(versionOf), [undefined, "head42", "head42"]);
    }));
});

describe("事実から計画に足す", () => {
  it("足した Action Item は、もとの事実を持ち、計画の最後に並ぶ", () => {
    const plan = appendItem(serial(), { id: "added", status: "まだ", definition: human("レビューに返事する"), addedFrom: "s1" });
    const last = plan.nodes.at(-1);
    assert.deepStrictEqual(last?.type === "item" ? [last.item.id, last.item.addedFrom] : null, ["added", "s1"]);
  });
});

describe(specOf(Spec.completeByWrite), () => {
  const writePlan = () =>
    fromDrafts(
      { type: "serial", items: [{ title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: "{}", trigger: "on_request" } }, human("告知する")] },
      nextId,
    ).plan;

  it.effect("書き込みが成功したら、その Action Item を果たす", () =>
    Effect.gen(function* () {
      const plan = writePlan();
      assert.strictEqual(turnOf(yield* completeByWrite(plan, ids(plan)[0]!, { kind: "app" }), ids(plan)[0]!), "済んだ");
    }));

  it.effect(specOf(Spec.completeByWrite, "アプリだけ"), () =>
    Effect.gen(function* () {
      const plan = writePlan();
      assert.strictEqual(yield* reasonOf(completeByWrite(plan, ids(plan)[0]!, user)), "アプリだけ");
    }));

  it.effect(specOf(Spec.completeByWrite, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = writePlan();
      const done = yield* completeByWrite(plan, ids(plan)[0]!, { kind: "app" });
      assert.strictEqual(yield* reasonOf(completeByWrite(done, ids(plan)[0]!, { kind: "app" })), "まだのときだけ");
    }));

  it.effect(specOf(Spec.completeByWrite, "番が来ているときだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [human("先にやる"), { title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri: "x", operation: "github.merge", paramsJson: "{}", trigger: "on_request" } }] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(completeByWrite(plan, ids(plan)[1]!, { kind: "app" })), "番が来ているときだけ");
    }));

  it.effect(specOf(Spec.completeByWrite, "書き込みで果たされる Action Item だけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(completeByWrite(plan, ids(plan)[0]!, { kind: "app" })), "書き込みで果たされる Action Item だけ");
    }));
});

const claude = (title: string, trigger: "auto" | "on_request" = "on_request", completes = false): Definition => ({ title, effort: "easy", due: null, completes, how: { type: "claude", tools: "読むだけ", trigger } });
const app = { kind: "app" } as const;
const open = { running: "終わっていない作業はない", task: "開いている" } as const;

describe(specOf(Spec.request), () => {
  it.effect("Claude Code に頼むと、作業の ID を持つ", () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む")] }, nextId).plan;
      const id = ids(plan)[0]!;
      assert.strictEqual(agentRunOf(yield* requestAgent(plan, id, user, open, "ar1"), id), "ar1");
    }));

  it.effect("番が来る前でも頼める", () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [human("先にやる"), claude("変更点を読む")] }, nextId).plan;
      const id = ids(plan)[1]!;
      assert.strictEqual(agentRunOf(yield* requestAgent(plan, id, user, open, "ar1"), id), "ar1");
    }));

  it.effect(specOf(Spec.request, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(requestAgent(plan, ids(plan)[0]!, app, open, "ar1")), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.request, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む")] }, nextId).plan;
      const done = yield* completeItem(plan, ids(plan)[0]!, user);
      assert.strictEqual(yield* reasonOf(requestAgent(done, ids(plan)[0]!, user, open, "ar1")), "まだのときだけ");
    }));

  it.effect(specOf(Spec.request, "Claude Code が果たす Action Item だけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(requestAgent(plan, ids(plan)[0]!, user, open, "ar1")), "Claude Code が果たす Action Item だけ");
    }));

  it.effect(specOf(Spec.request, "この Action Item の作業が終わっているときだけ（待ち行列も含む）"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む")] }, nextId).plan;
      assert.strictEqual(
        yield* reasonOf(requestAgent(plan, ids(plan)[0]!, user, { ...open, running: "終わっていない作業がある" }, "ar1")),
        "この Action Item の作業が終わっているときだけ（待ち行列も含む）",
      );
    }));

  it.effect(specOf(Spec.request, "Task がやること のときだけ（完了待ちの Task では頼まない）"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(requestAgent(plan, ids(plan)[0]!, user, { ...open, task: "開いていない" }, "ar1")), "Task がやること のときだけ（完了待ちの Task では頼まない）");
    }));
});

describe(specOf(Spec.autoStart), () => {
  const autoPlan = () => fromDrafts({ type: "serial", items: [claude("変更点を読む", "auto")] }, nextId).plan;
  const ok = { policy: "範囲に入る", task: "やること" } as const;

  it.effect("番が来た自動でやる Action Item は、一度だけ頼む", () =>
    Effect.gen(function* () {
      const plan = autoPlan();
      const id = ids(plan)[0]!;
      const started = yield* autoStartAgent(plan, id, app, ok, "ar1");
      assert.strictEqual(agentRunOf(started, id), "ar1");
      assert.strictEqual(yield* reasonOf(autoStartAgent(started, id, app, ok, "ar2")), "一度も頼んでいないときだけ");
    }));

  it.effect(specOf(Spec.autoStart, "アプリだけ"), () =>
    Effect.gen(function* () {
      const plan = autoPlan();
      assert.strictEqual(yield* reasonOf(autoStartAgent(plan, ids(plan)[0]!, user, ok, "ar1")), "アプリだけ");
    }));

  it.effect(specOf(Spec.autoStart, "番が来ているときだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [human("先にやる"), claude("変更点を読む", "auto")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(autoStartAgent(plan, ids(plan)[1]!, app, ok, "ar1")), "番が来ているときだけ");
    }));

  it.effect(specOf(Spec.autoStart, "自動でやる Action Item だけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(autoStartAgent(plan, ids(plan)[0]!, app, ok, "ar1")), "自動でやる Action Item だけ");
    }));

  it.effect(specOf(Spec.autoStart, "一度も頼んでいないときだけ"), () =>
    Effect.gen(function* () {
      const plan = autoPlan();
      const asked = yield* requestAgent(plan, ids(plan)[0]!, user, open, "ar1");
      assert.strictEqual(yield* reasonOf(autoStartAgent(asked, ids(plan)[0]!, app, ok, "ar2")), "一度も頼んでいないときだけ");
    }));

  it.effect(specOf(Spec.autoStart, "自動でやってよい範囲に入る作業だけ（入らなければ、ボタンで頼むまで待つ）"), () =>
    Effect.gen(function* () {
      const plan = autoPlan();
      assert.strictEqual(yield* reasonOf(autoStartAgent(plan, ids(plan)[0]!, app, { ...ok, policy: "範囲に入らない" }, "ar1")), "自動でやってよい範囲に入る作業だけ（入らなければ、ボタンで頼むまで待つ）");
    }));

  it.effect(specOf(Spec.autoStart, "Task がやること のときだけ（完了待ちでは、自動で頼まない）"), () =>
    Effect.gen(function* () {
      const plan = autoPlan();
      assert.strictEqual(yield* reasonOf(autoStartAgent(plan, ids(plan)[0]!, app, { ...ok, task: "やることでない" }, "ar1")), "Task がやること のときだけ（完了待ちでは、自動で頼まない）");
    }));
});

describe(specOf(Spec.succeed), () => {
  const done = { run: "やり遂げた", subject: "頼んだときのまま" } as const;
  const asked = () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む", "on_request", true), human("返事する")] }, nextId).plan;
      return { plan: yield* requestAgent(plan, ids(plan)[0]!, user, open, "ar1"), id: ids(plan)[0]! };
    });

  it.effect("頼んだ作業がやり遂げたら、Action Item を果たし、次に番が来る", () =>
    Effect.gen(function* () {
      const { plan, id } = yield* asked();
      const next = yield* succeedByAgent(plan, id, app, done);
      assert.deepStrictEqual([turnOf(next, id), turnOf(next, ids(plan)[1]!)], ["済んだ", "番が来ている"]);
    }));

  it.effect(specOf(Spec.succeed, "アプリだけ"), () =>
    Effect.gen(function* () {
      const { plan, id } = yield* asked();
      assert.strictEqual(yield* reasonOf(succeedByAgent(plan, id, user, done)), "アプリだけ");
    }));

  it.effect(specOf(Spec.succeed, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const { plan, id } = yield* asked();
      const once = yield* succeedByAgent(plan, id, app, done);
      assert.strictEqual(yield* reasonOf(succeedByAgent(once, id, app, done)), "まだのときだけ");
    }));

  it.effect(specOf(Spec.succeed, "番が来ているときだけ（番が来る前にやり遂げたら、番が来るまで待つ）"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [human("先にやる"), claude("変更点を読む")] }, nextId).plan;
      const asked2 = yield* requestAgent(plan, ids(plan)[1]!, user, open, "ar1");
      assert.strictEqual(yield* reasonOf(succeedByAgent(asked2, ids(plan)[1]!, app, done)), "番が来ているときだけ（番が来る前にやり遂げたら、番が来るまで待つ）");
    }));

  it.effect(specOf(Spec.succeed, "Claude Code に頼んだ Action Item だけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [claude("変更点を読む")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(succeedByAgent(plan, ids(plan)[0]!, app, done)), "Claude Code に頼んだ Action Item だけ");
    }));

  it.effect(specOf(Spec.succeed, "頼んだ作業がやり遂げたときだけ"), () =>
    Effect.gen(function* () {
      const { plan, id } = yield* asked();
      assert.strictEqual(yield* reasonOf(succeedByAgent(plan, id, app, { ...done, run: "まだやり遂げていない" })), "頼んだ作業がやり遂げたときだけ");
    }));

  it.effect(specOf(Spec.succeed, "頼んだときから元の項目（PR の commit など）が変わっていないときだけ（変わっていたら果たさず、もう一度頼むよう見せる）"), () =>
    Effect.gen(function* () {
      const { plan, id } = yield* asked();
      assert.strictEqual(
        yield* reasonOf(succeedByAgent(plan, id, app, { ...done, subject: "変わった" })),
        "頼んだときから元の項目（PR の commit など）が変わっていないときだけ（変わっていたら果たさず、もう一度頼むよう見せる）",
      );
    }));
});

const sync = { kind: "sync" } as const;
const waitFor = (title = "merge を待つ"): Definition => ({ title, effort: "easy", due: null, completes: true, how: { type: "condition", subjectUri: "github://me@github.com/acme/app/pull/42", name: "github.merged", label: "PR #42 が merge される" } });
const waitPlan = (first: "待つのが先" | "人が先" = "待つのが先") =>
  fromDrafts({ type: "serial", items: first === "待つのが先" ? [waitFor(), human("告知する")] : [human("先にやる"), waitFor()] }, nextId).plan;
const waitId = (plan: PlanGroup) => ids(plan).find((id) => conditionOf(plan, id) !== null)!;

describe(specOf(Spec.observeCondition), () => {
  it.effect("待つ条件の結果を持つ（番待ちでも、成り立ったことは持っておく）", () =>
    Effect.gen(function* () {
      const plan = waitPlan("人が先");
      const observed = yield* observeCondition(plan, waitId(plan), sync, "成り立った");
      assert.deepStrictEqual({ observed: conditionOf(observed, waitId(plan))?.observed, turn: turnOf(observed, waitId(plan)) }, { observed: "成り立った", turn: "番待ち" });
    }));

  it.effect(specOf(Spec.observeCondition, "同期だけ"), () =>
    Effect.gen(function* () {
      const plan = waitPlan();
      assert.strictEqual(yield* reasonOf(observeCondition(plan, waitId(plan), user, "成り立った")), "同期だけ");
    }));

  it.effect(specOf(Spec.observeCondition, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = waitPlan();
      const observed = yield* observeCondition(plan, waitId(plan), sync, "成り立った");
      const done = yield* finishByCondition(observed, waitId(plan), sync, "今も成り立つ");
      assert.strictEqual(yield* reasonOf(observeCondition(done, waitId(plan), sync, "達成できない")), "まだのときだけ");
    }));

  it.effect(specOf(Spec.observeCondition, "待つ条件で、まだ結果が出ていないときだけ"), () =>
    Effect.gen(function* () {
      const plan = waitPlan();
      const observed = yield* observeCondition(plan, waitId(plan), sync, "達成できない");
      assert.strictEqual(yield* reasonOf(observeCondition(observed, waitId(plan), sync, "成り立った")), "待つ条件で、まだ結果が出ていないときだけ");
      assert.strictEqual(yield* reasonOf(observeCondition(plan, ids(plan)[1]!, sync, "成り立った")), "待つ条件で、まだ結果が出ていないときだけ");
    }));
});

describe(specOf(Spec.finishByCondition), () => {
  it.effect("番が来ていて成り立っていれば果たす", () =>
    Effect.gen(function* () {
      const plan = waitPlan();
      const done = yield* finishByCondition(yield* observeCondition(plan, waitId(plan), sync, "成り立った"), waitId(plan), sync, "今も成り立つ");
      assert.strictEqual(turnOf(done, waitId(plan)), "済んだ");
    }));

  it.effect(specOf(Spec.finishByCondition, "同期だけ"), () =>
    Effect.gen(function* () {
      const p = waitPlan();
      const observed = yield* observeCondition(p, waitId(p), sync, "成り立った");
      assert.strictEqual(yield* reasonOf(finishByCondition(observed, waitId(p), { kind: "app" }, "今も成り立つ")), "同期だけ");
    }));

  it.effect(specOf(Spec.finishByCondition, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const p = waitPlan();
      const done = yield* finishByCondition(yield* observeCondition(p, waitId(p), sync, "成り立った"), waitId(p), sync, "今も成り立つ");
      assert.strictEqual(yield* reasonOf(finishByCondition(done, waitId(p), sync, "今も成り立つ")), "まだのときだけ");
    }));

  it.effect(specOf(Spec.finishByCondition, "番が来ているときだけ"), () =>
    Effect.gen(function* () {
      const p = waitPlan("人が先");
      const observed = yield* observeCondition(p, waitId(p), sync, "成り立った");
      assert.strictEqual(yield* reasonOf(finishByCondition(observed, waitId(p), sync, "今も成り立つ")), "番が来ているときだけ");
    }));

  it.effect(specOf(Spec.finishByCondition, "待つ条件が成り立ったときだけ"), () =>
    Effect.gen(function* () {
      const p = waitPlan();
      assert.strictEqual(yield* reasonOf(finishByCondition(p, waitId(p), sync, "今も成り立つ")), "待つ条件が成り立ったときだけ");
    }));

  it.effect(specOf(Spec.finishByCondition, "今も成り立っているときだけ（番待ちの間に崩れたら、待ち直す）"), () =>
    Effect.gen(function* () {
      const p = waitPlan();
      const observed = yield* observeCondition(p, waitId(p), sync, "成り立った");
      assert.strictEqual(yield* reasonOf(finishByCondition(observed, waitId(p), sync, "崩れた")), "今も成り立っているときだけ（番待ちの間に崩れたら、待ち直す）");
    }));
});

describe(specOf(Spec.resetCondition), () => {
  it.effect("達成できないを取り消して、また待つ", () =>
    Effect.gen(function* () {
      const p = waitPlan();
      const reset = yield* resetCondition(yield* observeCondition(p, waitId(p), sync, "達成できない"), waitId(p), sync);
      assert.strictEqual(conditionOf(reset, waitId(p))?.observed, "まだ");
    }));

  it.effect(specOf(Spec.resetCondition, "同期だけ"), () =>
    Effect.gen(function* () {
      const p = waitPlan();
      const observed = yield* observeCondition(p, waitId(p), sync, "達成できない");
      assert.strictEqual(yield* reasonOf(resetCondition(observed, waitId(p), user)), "同期だけ");
    }));

  it.effect(specOf(Spec.resetCondition, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const p = waitPlan();
      const skipped = yield* skipItem(yield* observeCondition(p, waitId(p), sync, "達成できない"), waitId(p), user);
      assert.strictEqual(yield* reasonOf(resetCondition(skipped, waitId(p), sync)), "まだのときだけ");
    }));

  it.effect(specOf(Spec.resetCondition, "達成できないになったときだけ"), () =>
    Effect.gen(function* () {
      const p = waitPlan();
      assert.strictEqual(yield* reasonOf(resetCondition(p, waitId(p), sync)), "達成できないになったときだけ");
    }));
});

describe("まだ結んでいなかった条件", () => {
  const app2 = { kind: "app" } as const;

  it.effect(specOf(Spec.reopen, "人か Claude Code が果たす Action Item だけ"), () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      const id = ids(plan)[0]!;
      const chosen = yield* chooseOption(plan, id, 0, user, nextId);
      assert.strictEqual(yield* reasonOf(reopenItem(chosen, id, user)), "人か Claude Code が果たす Action Item だけ");
    }));

  it.effect(specOf(Spec.choose, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      const id = ids(plan)[0]!;
      assert.strictEqual(yield* reasonOf(chooseOption(yield* chooseOption(plan, id, 0, user, nextId), id, 1, user, nextId)), "まだのときだけ");
    }));

  it.effect(specOf(Spec.choose, "番が来ているときだけ"), () =>
    Effect.gen(function* () {
      const decision = decisionPlan().nodes[0]!;
      const plan: PlanGroup = { ...serial(), nodes: [...serial().nodes, decision] };
      const decisionId = decision.type === "item" ? decision.item.id : "";
      assert.strictEqual(yield* reasonOf(chooseOption(plan, decisionId, 0, user, nextId)), "番が来ているときだけ");
    }));

  it.effect(specOf(Spec.skip, "ユーザーか同期か AI だけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(skipItem(plan, ids(plan)[0]!, app2)), "ユーザーか同期か AI だけ");
    }));

  it.effect(specOf(Spec.autoStart, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [{ title: "変更点を読む", effort: "easy", due: null, completes: false, how: { type: "claude", tools: "読むだけ", trigger: "auto" } }] }, nextId).plan;
      const id = ids(plan)[0]!;
      const done = yield* completeItem(plan, id, user);
      assert.strictEqual(yield* reasonOf(autoStartAgent(done, id, app2, { policy: "範囲に入る", task: "やること" }, "ar1")), "まだのときだけ");
    }));
});

describe(specOf(Spec.autoRequestWrite), () => {
  const app2 = { kind: "app" } as const;
  const write = (trigger: "auto" | "on_request"): Definition => ({ title: "merge する", effort: "easy", due: null, completes: true, how: { type: "write", subjectUri: "github://me@github.com/acme/app/pull/42", operation: "github.merge", paramsJson: "{}", trigger } });

  it.effect("番が来た、自動でやる書き込みの Action Item は、書き込みを頼める", () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [write("auto")] }, nextId).plan;
      assert.strictEqual(yield* autoRequestWrite(plan, ids(plan)[0]!, app2), plan);
    }));

  it.effect(specOf(Spec.autoRequestWrite, "アプリだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [write("auto")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(autoRequestWrite(plan, ids(plan)[0]!, user)), "アプリだけ");
    }));

  it.effect(specOf(Spec.autoRequestWrite, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [write("auto")] }, nextId).plan;
      const id = ids(plan)[0]!;
      assert.strictEqual(yield* reasonOf(autoRequestWrite(yield* skipItem(plan, id, user), id, app2)), "まだのときだけ");
    }));

  it.effect(specOf(Spec.autoRequestWrite, "番が来ているときだけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [human("先にやる"), write("auto")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(autoRequestWrite(plan, ids(plan)[1]!, app2)), "番が来ているときだけ");
    }));

  it.effect(specOf(Spec.autoRequestWrite, "書き込みで果たされる、自動でやる Action Item だけ"), () =>
    Effect.gen(function* () {
      const plan = fromDrafts({ type: "serial", items: [write("on_request")] }, nextId).plan;
      assert.strictEqual(yield* reasonOf(autoRequestWrite(plan, ids(plan)[0]!, app2)), "書き込みで果たされる、自動でやる Action Item だけ");
    }));
});

describe(specOf(Spec.rechoose), () => {
  it.effect("選び直すと、前の枝を取りやめてまだの項目はやらなくし、新しく選んだ選択肢の先を差し込む", () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      const id = ids(plan)[0]!;
      const chosen = yield* chooseOption(plan, id, 0, user, nextId);
      const rechosen = yield* rechooseOption(chosen, id, 1, user, nextId);
      const branches = rechosen.nodes.flatMap((node) => (node.type === "branch" ? [[node.option, node.state]] : []));
      assert.deepStrictEqual(branches, [["merge する", "取りやめた"], ["調べる", "進めている"]]);
      assert.deepStrictEqual(itemsOf(rechosen).filter((i) => i.definition.title === "merge する").map((i) => i.status), ["やらなくなった"]);
    }));

  it.effect(specOf(Spec.rechoose, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      const id = ids(plan)[0]!;
      assert.strictEqual(yield* reasonOf(rechooseOption(yield* chooseOption(plan, id, 0, user, nextId), id, 1, ai, nextId)), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.rechoose, "選んだあとだけ"), () =>
    Effect.gen(function* () {
      const plan = decisionPlan();
      assert.strictEqual(yield* reasonOf(rechooseOption(plan, ids(plan)[0]!, 1, user, nextId)), "選んだあとだけ");
    }));

  it.effect("先の計画がまだない枝から、別の選んでから考える選択肢へ選び直して先の計画を入れても、取りやめた枝には入れない", () =>
    Effect.gen(function* () {
      const later = (label: string) => ({ label, then: { type: "planLater" as const, direction: label } });
      const plan = fromDrafts({ type: "serial", items: [{ title: "どう進めるか決める", effort: "easy", due: null, completes: false, how: { type: "decision", kind: "選ぶ", question: "どう進めるか", howToCheck: null, options: [later("調べる"), later("聞く")] } }] }, nextId).plan;
      const id = ids(plan)[0]!;
      const rechosen = yield* rechooseOption(yield* chooseOption(plan, id, 0, user, nextId), id, 1, user, nextId);
      const filled = fillBranch(rechosen, id, fromDrafts({ type: "serial", items: [human("人に聞く", true)] }, nextId).plan);
      const branches = filled.nodes.flatMap((node) => (node.type === "branch" ? [[node.option, node.state, node.plan === null ? 0 : node.plan.nodes.length]] : []));
      assert.deepStrictEqual(branches, [["調べる", "取りやめた", 0], ["聞く", "進めている", 1]]);
      assert.strictEqual(new Set(itemsOf(filled).map((item) => item.id)).size, itemsOf(filled).length);
    }));

  it.effect(specOf(Spec.rechoose) + "（先の計画を考えている途中で別の選択肢へ選び直したら、前の選択肢のために書いた先の計画は、新しい枝に入れない）", () =>
    Effect.gen(function* () {
      const later = (label: string) => ({ label, then: { type: "planLater" as const, direction: label } });
      const plan = fromDrafts({ type: "serial", items: [{ title: "どう進めるか決める", effort: "easy", due: null, completes: false, how: { type: "decision", kind: "選ぶ", question: "どう進めるか", howToCheck: null, options: [later("調べる"), later("聞く")] } }] }, nextId).plan;
      const id = ids(plan)[0]!;
      const rechosen = yield* rechooseOption(yield* chooseOption(plan, id, 0, user, nextId), id, 1, user, nextId);
      const filled = fillBranch(rechosen, id, fromDrafts({ type: "serial", items: [human("調べた結果をまとめる", true)] }, nextId).plan, "調べる");
      const branches = filled.nodes.flatMap((node) => (node.type === "branch" ? [[node.option, node.state, node.plan === null ? 0 : node.plan.nodes.length]] : []));
      assert.deepStrictEqual(branches, [["調べる", "取りやめた", 0], ["聞く", "進めている", 0]]);
    }));

  it.effect("選び直すと、前の枝に置いていた完了したときにすることを取りやめる", () =>
    Effect.gen(function* () {
      const effect = { kind: "completionEffect" as const, title: "merge する", subjectUri: "github://me@github.com/acme/app/pull/1", operation: "github.merge", paramsJson: "{}" };
      const plan = fromDrafts({ type: "serial", items: [{ title: "merge するか決める", effort: "easy", due: null, completes: false, how: { type: "decision", kind: "選ぶ", question: "merge するか", howToCheck: null, options: [{ label: "merge する", then: { type: "planned", plan: { type: "serial", items: [human("確かめる", true), effect] } } }, { label: "閉じる", then: { type: "planned", plan: { type: "serial", items: [human("閉じる", true)] } } }] } }] }, nextId).plan;
      const id = ids(plan)[0]!;
      const rechosen = yield* rechooseOption(yield* chooseOption(plan, id, 0, user, nextId), id, 1, user, nextId);
      assert.deepStrictEqual(effectsOf(rechosen, { activeOnly: false }).map((e) => e.delivery), ["取りやめた"]);
    }));
});

describe("insertAfter（決まった Action Item のすぐ後ろに足す）", () => {
  it("前から順の並びでは、その Action Item のすぐ後ろに足す（その Action Item の番を奪わない）", () => {
    const plan = serial();
    const [first] = ids(plan);
    const added = itemsOf(fromDrafts({ type: "serial", items: [human("push する")] }, () => "p1").plan)[0]!;
    const next = insertAfter(plan, first!, added);
    assert.deepStrictEqual([ids(next), turnOf(next, first!)], [[first, "p1", ids(plan)[1]], "番が来ている"]);
  });

  it("入れ子の並びの中の Action Item でも、そのすぐ後ろに足す", () => {
    const plan = fromDrafts({ type: "serial", items: [{ type: "parallel", items: [human("読む"), human("試す")] }, human("返す")] } as never, () => `n${++n}`).plan;
    const target = itemsOf(plan)[0]!.id;
    const added = itemsOf(fromDrafts({ type: "serial", items: [human("push する")] }, () => "p2").plan)[0]!;
    assert.deepStrictEqual(itemsOf(insertAfter(plan, target, added)).map((item) => item.id), [target, "p2", ...itemsOf(plan).slice(1).map((item) => item.id)]);
  });

  it("その Action Item がなければ、計画の最後に足す", () => {
    const plan = serial();
    const added = itemsOf(fromDrafts({ type: "serial", items: [human("push する")] }, () => "p3").plan)[0]!;
    assert.deepStrictEqual(ids(insertAfter(plan, "ない", added)), [...ids(plan), "p3"]);
  });
});

describe("保存した計画の待つ見込み", () => {
  const waiting = (maxDays: number) => ({
    title: "承認を待つ",
    effort: "easy",
    due: null,
    completes: false,
    how: { type: "condition", subjectUri: "github://me@github.com/acme/app/pull/42", name: "github.merged", label: "merge される", afterStart: false, expectedWait: { text: "x", minDays: 0, maxDays, businessDays: true } },
  });
  it("上限（365 日）を超える待つ見込みは、計画として読まない（数えきれない日数で止まらないように）", () => {
    const decode = Schema.decodeUnknownOption(DefinitionSchema);
    assert.isTrue(Option.isSome(decode(waiting(3))));
    assert.isTrue(Option.isNone(decode(waiting(1e12))));
  });
});

describe(specOf(Spec.setDue), () => {
  const due = { text: "12 月 20 日まで", earliest: "2026-12-19T15:00:00.000Z", latest: "2026-12-20T14:59:59.000Z", precision: "日" } as const;
  const definitionOf = (plan: PlanGroup, id: string) => itemsOf(plan).find((item) => item.id === id)!.definition;

  it.effect("まだの Action Item の期日だけを直し、ほかの中身は変えない", () =>
    Effect.gen(function* () {
      const plan = serial();
      const [, second] = ids(plan);
      const next = yield* setItemDue(plan, second!, user, due, "やること");
      assert.deepStrictEqual(definitionOf(next, second!), { ...definitionOf(plan, second!), due });
    }));

  it.effect("期日をなくせる", () =>
    Effect.gen(function* () {
      const plan = serial();
      const [first] = ids(plan);
      const dated = yield* setItemDue(plan, first!, user, due, "やること");
      assert.isNull(definitionOf(yield* setItemDue(dated, first!, user, null, "やること"), first!).due);
    }));

  it.effect(specOf(Spec.setDue, "ユーザーだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(setItemDue(plan, ids(plan)[0]!, ai, due, "やること")), "ユーザーだけ");
    }));

  it.effect(specOf(Spec.setDue, "まだのときだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      const [first] = ids(plan);
      assert.strictEqual(yield* reasonOf(setItemDue(yield* completeItem(plan, first!, user), first!, user, due, "やること")), "まだのときだけ");
    }));

  it.effect(specOf(Spec.setDue, "Task がやること のときだけ"), () =>
    Effect.gen(function* () {
      const plan = serial();
      assert.strictEqual(yield* reasonOf(setItemDue(plan, ids(plan)[0]!, user, due, "やることでない")), "Task がやること のときだけ");
    }));
});
