import type { Level } from "../../../domain/autonomy/autonomy-policy.js";

/**
 * Claude Code の作業を、自動でやってよい範囲の操作として名指す（ADR-0023）。依頼は 1 つで同じ道具を渡すので、操作も 1 つ（ADR-0027）。
 * 作業場所のファイルを書き換えられるのでローカルの書き込み。名前は前の版の直す作業のものを引き継ぐ（ユーザーが決めた上限をそのまま当てるため）
 */
export const AGENT_OPERATIONS = [{ name: "claude-code.fix", label: "Claude Code に依頼する", level: "ローカルの書き込み" }] as const satisfies ReadonlyArray<{ name: string; label: string; level: Level }>;
