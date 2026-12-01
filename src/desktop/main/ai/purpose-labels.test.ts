import { assert, describe, it } from "vitest";
import { factBelongsToTaskQuestion } from "../../../llm/decision/questions/index.js";
import { planWriting } from "../../../llm/generation/writings/index.js";
import { purposeLabel } from "./purpose-labels.js";

describe("用途の見せ方（AI の費用の内訳）", () => {
  it("問い・書き物の ID を、何に使ったかの言葉にする", () => {
    assert.deepStrictEqual([purposeLabel(factBelongsToTaskQuestion.purpose), purposeLabel(planWriting.purpose)], ["事実がどの Task のものか（振り分け）", "計画を立てる"]);
  });

  it("言葉を決めていない ID は、ID のまま見せる（新しく足した問いを隠さない）", () => {
    assert.strictEqual(purposeLabel("new.question"), "new.question");
  });
});
