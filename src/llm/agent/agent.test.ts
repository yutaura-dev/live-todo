import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema, Stream } from "effect";
import { answered } from "../shared/answer.js";
import { AgentRunner, AgentRunRequest } from "./agent.js";
import { agentTest } from "./test-double.js";

const task = { id: "t1", title: "PR #42 を直す", brief: "CI が落ちている", status: "やること", completion: "まだ", due: null, blocksOthers: false, plan: [], facts: [] } as const;

describe("Agent への依頼（ADR-0027）", () => {
  it("作業の種類・道具の段を持たず、Task の作業場所と頼んだことだけで依頼になる", () => {
    const request = Schema.decodeUnknownSync(AgentRunRequest)({ runId: "ar1", workspace: "/w/t1", sessionId: null, task, request: "分岐を消して PR にして", item: null });
    assert.deepStrictEqual(Object.keys(request).sort(), ["item", "request", "runId", "sessionId", "task", "workspace"]);
  });

  it("作業場所のない依頼は作れない（会話は作業場所に結び付くため）", () => {
    assert.throws(() => Schema.decodeUnknownSync(AgentRunRequest)({ runId: "ar1", workspace: null, sessionId: null, task, request: "直す", item: null }));
  });
});

describe("テスト用の Agent", () => {
  it.effect("決めた順に出来事を流し、頼まれた依頼を残す", () => {
    const fake = agentTest({
      run: () => [
        { type: "始まった", sessionId: "s1" },
        { type: "終わった", outcome: { type: "回答", text: "依存の型が変わったため" } },
      ],
      askToStop: () => answered("やめる"),
    });
    return Effect.gen(function* () {
      const agent = yield* AgentRunner;
      const request = Schema.decodeUnknownSync(AgentRunRequest)({ runId: "ar1", workspace: "/w/t1", sessionId: null, task, request: "なぜ落ちた？", item: null });
      const events = yield* Stream.runCollect(agent.run(request));
      assert.deepStrictEqual(events.map((event) => event.type), ["始まった", "終わった"]);
      assert.deepStrictEqual(yield* agent.askToStop({ runId: "ar1", sessionId: "s1", notice: "PR が merge された", workspace: "/w" }), answered("やめる"));
      assert.deepStrictEqual(fake.requests.map((r) => r.runId), ["ar1"]);
    }).pipe(Effect.provide(fake.layer));
  });
});
