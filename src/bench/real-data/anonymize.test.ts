import { assert, describe, it } from "@effect/vitest";
import { makeAnonymizer } from "./anonymize.js";

const rules = { replace: [["examplecorp", "acme"], ["billing-svc", "billing-web"], ["#ops-room", "#ops"]] as Array<[string, string]>, people: ["hanako-s", "jiro.t"], self: ["me-real"] };

describe("makeAnonymizer（実データの材料を匿名化する）", () => {
  it("決めた語・人・自分のアカウントを置き換え、同じ人は同じ名前にする", () => {
    const anonymize = makeAnonymizer(rules);
    const out = anonymize({ author: "hanako-s", text: "@hanako-s と @jiro.t に cc @me-real。examplecorp/billing-svc の件を #ops-room で" }) as { author: string; text: string };
    assert.strictEqual(out.author, "member-a");
    assert.strictEqual(out.text, "@member-a と @member-b に cc @taro-y。acme/billing-web の件を #ops で");
  });

  it("URL の ID・UUID・長い番号・IP・Slack の ID を、同じものは同じ値に置き換える", () => {
    const anonymize = makeAnonymizer(rules);
    const out = anonymize(["PR 123456 と 123456、0a1b2c3d-1111-4222-8333-444455556666、198.51.100.7、<@UEXAMPLE1>、C0EXAMPLE9"]) as string[];
    assert.match(out[0]!, /^PR (\d+) と \1、id-1、192\.0\.2\.10、@member-x、C\d+$/);
    assert.notInclude(out[0]!, "123456");
  });

  it("残った固有名を見つける（置き換え漏れがあれば書き出さないため）", () => {
    const anonymize = makeAnonymizer(rules);
    assert.deepStrictEqual(anonymize.leaksIn("acme の件"), []);
    assert.deepStrictEqual(anonymize.leaksIn("ExampleCorp の hanako-s"), ["examplecorp", "hanako-s"]);
  });
});
