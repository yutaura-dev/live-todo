import { Context, Effect, Layer, Option } from "effect";

/** アプリが AI で処理していること（Claude Code の作業は agent-run.spec で持つので、ここには入れない） */
export type BusyKind = "振り分け" | "計画" | "下書き";

type Mark = (taskIds: ReadonlyArray<string>) => Effect.Effect<void>;

/**
 * アプリが AI で処理している Task（ボードで「処理中」と見せるため）。
 * DB に残さない理由: アプリを閉じれば処理も止まるので、起動したときに残っていてはいけないため
 */
export class TaskBusy extends Context.Service<
  TaskBusy,
  {
    /** effect が終わるまで（失敗・中断も含む）、taskIds を kind で処理中にする */
    during<A, E, R>(taskIds: ReadonlyArray<string>, kind: BusyKind, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>;
    /** 処理の途中で分かった Task を mark で処理中にし、body が終わったら外す */
    track<A, E, R>(kind: BusyKind, body: (mark: Mark) => Effect.Effect<A, E, R>): Effect.Effect<A, E, R>;
    /** 処理中の Task と、見せる処理（計画を振り分けより先に見せる） */
    readonly current: Effect.Effect<ReadonlyMap<string, BusyKind>>;
    onChanged(listener: () => void): Effect.Effect<void>;
  }
>()("live-todo/desktop/TaskBusy") {
  static readonly layer = Layer.sync(TaskBusy, () => {
    // 数で持つ理由: 同じ Task を振り分けと計画が同時に使うことがあり、先に終わったほうが外すと、まだ処理しているのに消えるため
    const counts = new Map<string, Record<BusyKind, number>>();
    const listeners: Array<() => void> = [];
    const changed = () => listeners.forEach((listener) => listener());
    const shift = (taskIds: ReadonlyArray<string>, kind: BusyKind, by: 1 | -1) =>
      Effect.sync(() => {
        if (taskIds.length === 0) return;
        for (const id of taskIds) {
          const entry = counts.get(id) ?? { 振り分け: 0, 計画: 0, 下書き: 0 };
          entry[kind] += by;
          if (entry.振り分け === 0 && entry.計画 === 0 && entry.下書き === 0) counts.delete(id);
          else counts.set(id, entry);
        }
        changed();
      });

    const track = <A, E, R>(kind: BusyKind, body: (mark: Mark) => Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const marked = new Set<string>();
        const mark: Mark = (taskIds) =>
          Effect.suspend(() => {
            const added = taskIds.filter((id) => !marked.has(id));
            added.forEach((id) => marked.add(id));
            return shift(added, kind, 1);
          });
        return body(mark).pipe(Effect.ensuring(Effect.suspend(() => shift([...marked], kind, -1))));
      });

    return TaskBusy.of({
      during: (taskIds, kind, effect) => track(kind, (mark) => Effect.andThen(mark(taskIds), effect)),
      track,
      // 見せるのは 1 つだけ（計画・下書き・振り分けの順。ユーザーが頼んだものを先に見せる）
      current: Effect.sync(() => new Map([...counts].map(([id, entry]) => [id, entry.計画 > 0 ? "計画" : entry.下書き > 0 ? "下書き" : "振り分け"] as const))),
      onChanged: (listener) => Effect.sync(() => void listeners.push(listener)),
    });
  });
}

/** TaskBusy がない組み立て（テストなど）では、処理中にせずにそのまま走らせる */
export const busyDuring =
  (busy: Option.Option<TaskBusy["Service"]>) =>
  <A, E, R>(taskIds: ReadonlyArray<string>, kind: BusyKind, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Option.isSome(busy) ? busy.value.during(taskIds, kind, effect) : effect;

export const busyTrack =
  (busy: Option.Option<TaskBusy["Service"]>) =>
  <A, E, R>(kind: BusyKind, body: (mark: Mark) => Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Option.isSome(busy) ? busy.value.track(kind, body) : body(() => Effect.void);
