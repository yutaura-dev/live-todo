import { useEffect, useState } from "react";
import { Problem, sourceName } from "../../design/components.js";
import { SyncStatusBody } from "../../design/screens/SyncStatus.js";
import type { InboxCommand, LiveTodoApi, SyncRunView, SyncStatusView } from "../shared/api.js";

/** 取り込みの様子（sync.spec）。左のレールの様子を押すと開く。終わった取り込みと次の予定を 1 本の時間の軸に並べる */
export function SyncStatus(props: {
  api: LiveTodoApi;
  sync: SyncStatusView;
  now: string;
  awakeSince?: string | undefined;
  onInbox: (command: InboxCommand) => Promise<string | null>;
  onOpenAccounts: () => void;
}) {
  const [runs, setRuns] = useState<ReadonlyArray<SyncRunView>>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // 取り込みの様子が変わるたび（main の知らせで受信箱を読み直したとき）に、回の記録も読み直す
  useEffect(() => {
    let current = true;
    void props.api.syncRuns().then((reply) => {
      if (!current) return;
      if (reply.ok) setRuns(reply.value);
      else setProblem(reply.reason);
    });
    return () => {
      current = false;
    };
  }, [props.api, props.sync]);

  const send = async (command: InboxCommand) => setProblem(await props.onInbox(command));

  return (
    <>
      {problem !== null && <Problem title={problem} />}
      <SyncStatusBody
        data={{
          now: props.now,
          routingPending: props.sync.routingPending,
          routingTrend: props.sync.routingTrend,
          intervals: props.sync.intervals.map((interval) => ({ ...interval, label: sourceName(interval.source) })),
          streams: props.sync.streams,
          runs,
        }}
        {...(props.awakeSince === undefined ? {} : { awakeSince: props.awakeSince })}
        busy={busy}
        onSyncNow={() => {
          setBusy(true);
          void send({ _tag: "SyncNow" }).finally(() => setBusy(false));
        }}
        onSetInterval={(source, minutes) => void send({ _tag: "SetSyncInterval", source, minutes })}
        onConfirmRemoval={(id) => void send({ _tag: "ConfirmRemoval", id })}
        onRejectRemoval={(id) => void send({ _tag: "RejectRemoval", id })}
        onOpenAccounts={props.onOpenAccounts}
      />
    </>
  );
}
