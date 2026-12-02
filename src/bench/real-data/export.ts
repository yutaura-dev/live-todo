import type { RealCase } from "../benchmarks/routing.js";
import type { Anonymizer } from "./anonymize.js";

/** アプリが改善の記録に書いた、振り分けで AI に渡した材料と答えの写し（src/desktop/main/ingest/decision-inputs.ts と同じ形。ADR-0026） */
export type KeptDecisionInput = {
  readonly pool: Readonly<Record<string, string>>;
  readonly calls: ReadonlyArray<{ readonly purpose: string; readonly version: number; readonly fields: Readonly<Record<string, string>>; readonly answers: unknown }>;
};

export type CasePick = {
  /** 何番目の呼び出しか（0 から） */
  readonly call: number;
  readonly id: string;
  readonly expected: string;
  readonly split: "dev" | "heldout";
  readonly rationale: string;
  readonly difficulty?: "easy" | "medium" | "hard";
  readonly kind?: "target" | "trap" | "regression" | "adversarial";
  readonly variation?: ReadonlyArray<string>;
  readonly distinctive?: ReadonlyArray<string>;
  /** 呼び出しの問いではなく、同じ入力の形の別の問いのケースにする（新しく足した問いを、前からある問いの記録で測るため） */
  readonly benchmark?: string;
};

/**
 * 手元に残した判定の材料から、その問いのベンチマークのケースを作る。材料はアプリが渡したものをそのまま使い、固有名だけを置き換える
 * （書き直すと、判定に効いていた細かい違いが消えて、失敗が再現しなくなったため。src/bench/README.md の記録）。
 * アプリが出した答えも一緒に持つ（ベンチマークで同じ答えが出るかを比べるため）
 */
export function caseFromDecisionInput(kept: KeptDecisionInput, pick: CasePick, anonymize: Anonymizer): { ok: true; value: RealCase & { appAnswers: unknown } } | { ok: false; leaks: ReadonlyArray<string> } {
  const call = kept.calls[pick.call];
  if (call === undefined) return { ok: false, leaks: [] };
  const raw = Object.fromEntries(Object.entries(call.fields).map(([name, key]) => [name, JSON.parse(kept.pool[key] ?? "null") as unknown]));
  const input = anonymize(raw);
  const leaks = anonymize.leaksIn(JSON.stringify(input));
  if (leaks.length > 0) return { ok: false, leaks };
  return {
    ok: true,
    value: {
      benchmark: pick.benchmark ?? call.purpose,
      case: {
        id: pick.id,
        difficulty: pick.difficulty ?? "medium",
        kind: pick.kind ?? "target",
        split: pick.split,
        origin: "実データ",
        variation: pick.variation ?? [],
        distinctive: pick.distinctive ?? [],
        input,
        expected: pick.expected,
        acceptable: [pick.expected],
        rationale: pick.rationale,
      },
      appAnswers: pick.benchmark === undefined || pick.benchmark === call.purpose ? call.answers : null,
    },
  };
}

/**
 * 呼び出しに残った事実の材料から、事実だけを聞く問い（as）のケースを作る。書き物の呼び出し（作業の切り出しなど）で読み違えた事実を、
 * Decisions の問いで測るため。識別子（id・url）は落とし、youLines（あなたの名前の行）を足してから、ほかと同じく固有名を置き換える
 */
export function factCaseFrom(
  kept: KeptDecisionInput,
  pick: CasePick & { readonly as: string; readonly youLines: ReadonlyArray<string> },
  anonymize: Anonymizer,
): { ok: true; value: RealCase & { appAnswers: unknown } } | { ok: false; leaks: ReadonlyArray<string> } {
  const key = kept.calls[pick.call]?.fields["fact"];
  if (key === undefined) return { ok: false, leaks: [] };
  const { id: _id, url: _url, ...content } = JSON.parse(kept.pool[key] ?? "null") as { id?: unknown; url?: unknown; appLines: ReadonlyArray<string> };
  const input = anonymize({ fact: { ...content, appLines: [...content.appLines, ...pick.youLines] } });
  const leaks = anonymize.leaksIn(JSON.stringify(input));
  if (leaks.length > 0) return { ok: false, leaks };
  return {
    ok: true,
    value: {
      benchmark: pick.as,
      case: {
        id: pick.id,
        difficulty: pick.difficulty ?? "medium",
        kind: pick.kind ?? "target",
        split: pick.split,
        origin: "実データ",
        variation: pick.variation ?? [],
        distinctive: pick.distinctive ?? [],
        input,
        expected: pick.expected,
        acceptable: [pick.expected],
        rationale: pick.rationale,
      },
      appAnswers: null,
    },
  };
}

/** 問いと Task の ID で、その Task について聞いた呼び出しの番号を探す（見つからなければ null） */
export function callIndexOf(kept: KeptDecisionInput, target: { readonly purpose: string; readonly taskId: string }): number | null {
  const index = kept.calls.findIndex((call) => {
    if (call.purpose !== target.purpose || call.fields["task"] === undefined) return false;
    const task = JSON.parse(kept.pool[call.fields["task"]] ?? "null") as { id?: string } | null;
    return task?.id === target.taskId;
  });
  return index === -1 ? null : index;
}
