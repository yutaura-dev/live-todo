// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { FactTitle } from "./FactTitle.js";

afterEach(cleanup);

describe("事実の題", () => {
  it("開く先があれば、題から元の項目を開ける（新しいウィンドウ＝既定のブラウザで）", () => {
    render(<FactTitle fact={{ title: "Fix login", url: "https://github.com/acme/app/pull/42" }} />);
    const link = screen.getByRole("link", { name: "Fix login" });
    assert.deepStrictEqual([link.getAttribute("href"), link.getAttribute("target")], ["https://github.com/acme/app/pull/42", "_blank"]);
  });

  it("開く先がなければ、題だけを見せる", () => {
    render(<FactTitle fact={{ title: "Fix login", url: null }} />);
    assert.isNull(screen.queryByRole("link"));
    screen.getByText("Fix login");
  });

  it("https でない開く先は、リンクにしない", () => {
    render(<FactTitle fact={{ title: "Fix login", url: "javascript:alert(1)" }} />);
    assert.isNull(screen.queryByRole("link"));
  });
});
