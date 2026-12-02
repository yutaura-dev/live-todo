import { useState } from "react";
import { Button } from "../../design/components.js";
import type { RecurringCommand, RecurringScreen, TaskView } from "../shared/api.js";
import { RuleForm } from "./Recurring.js";

/** Task から定期の Task にする（ADR-0011）。AI が下書きを書き、ユーザーが中身を確かめて承認したときだけ決まりを作る */
export function RecurringDraftSection(props: { task: TaskView; send: (command: RecurringCommand) => Promise<RecurringScreen | string> }) {
  const { task, send } = props;
  // 待っているあいだに押し直すと、そのたびに Generation を呼ぶ（課金される）ので、答えが返るまで押せなくする
  const [sending, setSending] = useState(false);
  // 下書きは main が後から書くので、応答が返ったあとも、書いている間（処理中が「下書き」）は押せなくする
  const drafting = sending || task.processing === "下書き";
  const draft = async () => {
    setSending(true);
    try {
      await send({ _tag: "DraftRecurringFromTask", taskId: task.id });
    } finally {
      setSending(false);
    }
  };
  return (
    <section className="ui-section" aria-labelledby="recurring-draft-title">
      <h3 id="recurring-draft-title" className="ui-section-title">
        定期の Task
      </h3>
      {task.recurringDraft === null ? (
        <div className="ui-stack-4">
          <p className="ui-sub">決まった時期にまたやる仕事なら、決まりにしておくと時期が来たら Task になります</p>
          <Button size="sm" tone="quiet" className="ui-self-start" disabled={drafting} onClick={() => void draft()}>
            定期の Task にする
          </Button>
          {drafting && (
            <p className="ui-sub" role="status">
              AI が決まりの下書きを書いています
            </p>
          )}
        </div>
      ) : (
        <>
          <p className="ui-sub">AI が書いた下書きです。確かめて、直してから作れます</p>
          <RuleForm
            key={JSON.stringify(task.recurringDraft)}
            label="定期の Task の下書き"
            initial={{ ...task.recurringDraft, note: "" }}
            editingId={null}
            send={send}
            submitLabel="この決まりで作る"
            cancelLabel="見送る"
            onCancel={() => void send({ _tag: "DismissRecurringDraft", taskId: task.id })}
            onSubmit={async (input, latest) => {
              const result = await send({ _tag: "ApproveRecurringDraft", taskId: task.id, input, latest });
              return typeof result === "string" ? result : null;
            }}
          />
        </>
      )}
    </section>
  );
}
