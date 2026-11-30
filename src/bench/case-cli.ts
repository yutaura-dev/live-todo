import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { makeAnonymizer, type AnonymizeRules } from "./real-data/anonymize.js";
import { callIndexOf, caseFromDecisionInput, type KeptDecisionInput } from "./real-data/export.js";

/**
 * アプリが手元に残した振り分けの材料（decision-input）から、実データのケースを 1 つ作って bench-data/routing-real.json に足す。
 *   pnpm bench:case --item <事実の ID> --task <Task の ID> --purpose routing.fact-belongs-to-task --expected 紐づけない --id bel-real-30 --split dev --rationale "…"
 *   pnpm bench:case --item <事実の ID> --list true   # どの呼び出しがあるか（問い・Task の ID・アプリの確率）だけを出す
 * アプリの DB は読むだけで開く。匿名化の表は bench-data/anonymize.json（コミットしない）。置き換え漏れの固有名が残るなら書き出さない
 */
const flags: Record<string, string> = {};
for (let i = 2; i < process.argv.length; i += 2) if (process.argv[i]?.startsWith("--") && process.argv[i + 1] !== undefined) flags[process.argv[i]!.slice(2)] = process.argv[i + 1]!;
const fail = (message: string) => {
  console.error(message);
  process.exit(1);
};

const dbPath = flags["db"] ?? join(homedir(), "Library", "Application Support", "live-todo", "live-todo-store.db");
const db = new DatabaseSync(dbPath, { readOnly: true });
const row = db.prepare("select body from documents where kind = 'decision-input' and id = ?").get(flags["item"] ?? "") as { body: string } | undefined;
if (row === undefined) fail(`その事実の、振り分けの材料の写しがない: ${flags["item"]}（写しは、この機能を入れたあとの振り分けから残る）`);
const kept = JSON.parse(row!.body) as KeptDecisionInput;

if (flags["list"] === "true") {
  kept.calls.forEach((call, i) => {
    const task = call.fields["task"] === undefined ? null : (JSON.parse(kept.pool[call.fields["task"]] ?? "null") as { id?: string } | null);
    console.log(`${i}\t${call.purpose} v${call.version}\t${task?.id ?? "-"}\t${JSON.stringify(call.answers)}`);
  });
  process.exit(0);
}

const rulesPath = flags["rules"] ?? "bench-data/anonymize.json";
if (!existsSync(rulesPath)) fail(`匿名化の表がない: ${rulesPath}`);
const rules = JSON.parse(readFileSync(rulesPath, "utf8")) as AnonymizeRules;
const call = flags["call"] !== undefined ? Number(flags["call"]) : callIndexOf(kept, { purpose: flags["purpose"] ?? "", taskId: flags["task"] ?? "" });
if (call === null || Number.isNaN(call)) fail("どの呼び出しか決まらない（--call か、--purpose と --task を渡す）");
for (const name of ["id", "expected", "rationale"]) if (flags[name] === undefined) fail(`--${name} を渡してください`);

const made = caseFromDecisionInput(kept, { call: call!, id: flags["id"]!, expected: flags["expected"]!, split: flags["split"] === "heldout" ? "heldout" : "dev", rationale: flags["rationale"]!, ...(flags["kind"] === undefined ? {} : { kind: flags["kind"] as "target" }) }, makeAnonymizer(rules));
if (!made.ok) fail(`匿名化の表にない固有名が残っているので書き出さない: ${made.leaks.join(", ")}`);
const path = "bench-data/routing-real.json";
const existing = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Array<{ case: { id: string } }>) : [];
if (existing.some((c) => c.case.id === flags["id"])) fail(`同じ ID のケースがもうある: ${flags["id"]}`);
if (made.ok) {
  writeFileSync(path, JSON.stringify([...existing, made.value], null, 2));
  console.log(`足した: ${made.value.benchmark}/${flags["id"]}（アプリの答え: ${JSON.stringify(made.value.appAnswers)}）`);
}
