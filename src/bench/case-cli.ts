import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { makeAnonymizer, type AnonymizeRules } from "./real-data/anonymize.js";
import { callIndexOf, caseFromDecisionInput, factCaseFrom } from "./real-data/export.js";
import { correctionsIn, latestDecisionInput, readImprovementLines } from "./real-data/improvement-records.js";

/**
 * アプリが改善の記録（ADR-0026。userData/improvement/*.jsonl）に書いた振り分けの材料から、実データのケースを 1 つ作って bench-data/routing-real.json に足す。
 *   pnpm bench:case --item <事実の ID> --task <Task の ID> --purpose routing.fact-belongs-to-task --expected 紐づけない --id bel-real-30 --split dev --rationale "…"
 *   pnpm bench:case --item <事実の ID> --call 3 --benchmark routing.work-already-planned --expected 計画にある --id plan-real-01 --rationale "…"   # 同じ入力の形の別の問いのケースにする
 *   pnpm bench:case --item <事実の ID> --list true   # どの呼び出しがあるか（問い・Task の ID・アプリの確率）だけを出す
 *   pnpm bench:case --corrections true             # ユーザーが直した記録（外した・見送った など）を出す。どれをケースにするかの手がかり
 * 記録は読むだけ。匿名化の表は bench-data/anonymize.json（コミットしない）。置き換え漏れの固有名が残るなら書き出さない
 */
const flags: Record<string, string> = {};
for (let i = 2; i < process.argv.length; i += 2) if (process.argv[i]?.startsWith("--") && process.argv[i + 1] !== undefined) flags[process.argv[i]!.slice(2)] = process.argv[i + 1]!;
const fail = (message: string) => {
  console.error(message);
  process.exit(1);
};

const dir = flags["dir"] ?? join(homedir(), "Library", "Application Support", "live-todo", "improvement");
if (!existsSync(dir)) fail(`改善の記録がない: ${dir}`);
const { entries, unreadable } = readImprovementLines(
  readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => readFileSync(join(dir, name), "utf8")),
);
if (unreadable > 0) console.error(`読めない行を ${unreadable} 行飛ばした`);

if (flags["corrections"] === "true") {
  for (const c of correctionsIn(entries)) console.log(`${c.at}\t${c.action}\t事実 ${c.sourceItemIds.join(",")}\tTask ${c.taskId ?? "-"}${c.proposal === undefined ? "" : `\t提案 ${c.proposal.kind}（寄せ先 ${c.proposal.targetTaskId ?? "-"}）`}${c.routedTo === undefined ? "" : `\t${c.routedTo}`}`);
  process.exit(0);
}

const found = latestDecisionInput(entries, flags["item"] ?? "");
if (found === null) fail(`その事実の、振り分けの材料の記録がない: ${flags["item"]}（記録は 30 日で消える）`);
const kept = found!;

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
// --as: 呼び出しに残った事実の材料から、事実だけを聞く問いのケースを作る（--you で、あなたの名前の行を足す）
if (call === null || Number.isNaN(call)) fail("どの呼び出しか決まらない（--call か、--purpose と --task を渡す）");
for (const name of ["id", "expected", "rationale"]) if (flags[name] === undefined) fail(`--${name} を渡してください`);

const pickBase = { id: flags["id"]!, expected: flags["expected"]!, split: (flags["split"] === "heldout" ? "heldout" : "dev") as "dev" | "heldout", rationale: flags["rationale"]! };
const made = flags["as"] !== undefined
  ? factCaseFrom(kept, { ...pickBase, call: call!, as: flags["as"], youLines: flags["you"] === undefined ? [] : [flags["you"]] }, makeAnonymizer(rules))
  : caseFromDecisionInput(kept, { call: call!, id: flags["id"]!, expected: flags["expected"]!, split: flags["split"] === "heldout" ? "heldout" : "dev", rationale: flags["rationale"]!, ...(flags["kind"] === undefined ? {} : { kind: flags["kind"] as "target" }), ...(flags["benchmark"] === undefined ? {} : { benchmark: flags["benchmark"] }) }, makeAnonymizer(rules));
if (!made.ok) fail(`匿名化の表にない固有名が残っているので書き出さない: ${made.leaks.join(", ")}`);
const path = "bench-data/routing-real.json";
const existing = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Array<{ case: { id: string } }>) : [];
if (existing.some((c) => c.case.id === flags["id"])) fail(`同じ ID のケースがもうある: ${flags["id"]}`);
if (made.ok) {
  writeFileSync(path, JSON.stringify([...existing, made.value], null, 2));
  console.log(`足した: ${made.value.benchmark}/${flags["id"]}（アプリの答え: ${JSON.stringify(made.value.appAnswers)}）`);
}
