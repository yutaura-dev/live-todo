import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, DateTime, Duration, Effect, FileSystem, Layer, Semaphore } from "effect";
import type { DecisionInput } from "../ingest/decision-inputs.js";

/** ユーザーが AI の判断を直したこと。ID と操作だけを書く（材料は decision-input の方にあるので、本文は持たない） */
export type Correction = {
  readonly type: "correction";
  readonly action: "事実を外した" | "提案を受け入れた" | "提案を見送った" | "事実を振り分けた";
  readonly sourceItemIds: ReadonlyArray<string>;
  /** 直した先の Task（事実を外した Task・受け入れてできた Task・振り分けた先の Task。なければ null） */
  readonly taskId: string | null;
  readonly proposal?: { readonly id: string; readonly kind: string; readonly targetTaskId: string | null };
  /** 待っていた事実を、ユーザーがどう振り分けたか */
  readonly routedTo?: string;
};

/** 改善の記録 1 件（ADR-0026）。書いた時刻は書くときに付ける */
export type ImprovementEntry = ({ readonly type: "decision-input" } & Omit<DecisionInput, "id" | "at">) | Correction;

export type ImprovementLogService = { append(entry: ImprovementEntry): Effect.Effect<void> };

/**
 * 判定を直すための記録を、アプリのデータとは別の手元のファイルに足していく（ADR-0026）。書けなくてもアプリの動きは止めない。
 * 既定は何も残さない（Context.Service にしない理由: 振り分け・Task・提案を組み立てるすべてのところ（テストを含む）に、記録の書き先を渡さずに済むように）
 */
export const ImprovementLog = Context.Reference<ImprovementLogService>("live-todo/desktop/ImprovementLog", { defaultValue: () => ({ append: () => Effect.void }) });

/** 書いたものをメモリに持つ（テスト用） */
export const improvementLogMemory = () => {
  const entries: Array<ImprovementEntry> = [];
  return { entries, layer: Layer.succeed(ImprovementLog, { append: (entry) => Effect.sync(() => void entries.push(entry)) }) };
};

/** `dir` の下に日ごとの JSONL で書く */
export const improvementLogLive = (dir: string) => Layer.effect(ImprovementLog, makeFileImprovementLog(dir)).pipe(Layer.provide(NodeServices.layer));

const KEEP_FOR = Duration.days(30);
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export const makeFileImprovementLog = Effect.fnUntraced(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const writes = yield* Semaphore.make(1);
  let prunedOn: string | null = null;

  const prune = (today: DateTime.Utc) =>
    Effect.gen(function* () {
      const oldest = DateTime.formatIso(DateTime.subtractDuration(today, KEEP_FOR)).slice(0, 10);
      for (const name of yield* fs.readDirectory(dir)) {
        const day = DAY_FILE.exec(name)?.[1];
        if (day !== undefined && day < oldest) yield* fs.remove(`${dir}/${name}`);
      }
    });

  const append = (entry: ImprovementEntry) =>
    Semaphore.withPermits(
      writes,
      1,
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const at = DateTime.formatIso(now);
        const day = at.slice(0, 10);
        yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
        const path = `${dir}/${day}.jsonl`;
        yield* fs.writeFileString(path, `${JSON.stringify({ at, ...entry })}\n`, { flag: "a", mode: 0o600 });
        if (prunedOn === day) return;
        // 前の版や手で作ったフォルダ・ファイルの権限が広くても、日に 1 回は絞り直す
        yield* fs.chmod(dir, 0o700);
        yield* fs.chmod(path, 0o600);
        yield* prune(now);
        prunedOn = day;
      }),
    ).pipe(
      // 中身（事実の本文）もパスも出さない
      Effect.catch(() => Effect.logWarning("改善の記録を書けなかった")),
    );

  return { append } satisfies ImprovementLogService;
});
