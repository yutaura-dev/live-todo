import { useEffect, useState } from "react";
import { ScreenHead } from "../../design/AppShell.js";
import { Button, Pill } from "../../design/components.js";
import type { RecurringCommand, RecurringScreen, RecurringView } from "../shared/api.js";

type Schedule = RecurringView["schedule"];
type RuleType = Schedule["rule"]["type"];
const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"] as const;
const RULE_TYPES: RuleType[] = ["毎日", "毎週", "毎月", "毎年"];

const shortDate = (date: string) => {
  const [, month, day] = date.split("-").map(Number);
  return `${month}/${day}`;
};

type Draft = { title: string; note: string; steps: string; type: RuleType; weekday: (typeof WEEKDAYS)[number]; month: string; day: string; advanceDays: string; dueAfterDays: string };
const emptyDraft: Draft = { title: "", note: "", steps: "", type: "毎月", weekday: "月", month: "1", day: "1", advanceDays: "0", dueAfterDays: "" };
export type RuleContent = Pick<RecurringView, "title" | "note" | "steps" | "schedule">;
type Input = Extract<RecurringCommand, { _tag: "DefineRecurring" }>["input"];
type Latest = Extract<RecurringCommand, { _tag: "DefineRecurring" }>["latest"];

const draftOf = (rule: RuleContent): Draft => ({
  title: rule.title,
  note: rule.note,
  steps: rule.steps.join("\n"),
  type: rule.schedule.rule.type,
  weekday: rule.schedule.rule.type === "毎週" ? rule.schedule.rule.weekday : "月",
  month: rule.schedule.rule.type === "毎年" ? String(rule.schedule.rule.month) : "1",
  day: rule.schedule.rule.type === "毎月" || rule.schedule.rule.type === "毎年" ? String(rule.schedule.rule.day) : "1",
  advanceDays: String(rule.schedule.advanceDays),
  dueAfterDays: rule.schedule.dueAfterDays === null ? "" : String(rule.schedule.dueAfterDays),
});
const scheduleOf = (draft: Draft): Schedule => ({
  rule:
    draft.type === "毎日"
      ? { type: "毎日" }
      : draft.type === "毎週"
        ? { type: "毎週", weekday: draft.weekday }
        : draft.type === "毎月"
          ? { type: "毎月", day: Number(draft.day) }
          : { type: "毎年", month: Number(draft.month), day: Number(draft.day) },
  advanceDays: draft.advanceDays.trim() === "" ? 0 : Number(draft.advanceDays),
  dueAfterDays: draft.dueAfterDays.trim() === "" ? null : Number(draft.dueAfterDays),
});

/** 決まりのフォーム（足す・直す・AI の下書きを承認する）。直近の回の作る日をもう過ぎていれば、その回を作るか聞く（選ばなければ見送る） */
export function RuleForm(props: {
  label: string;
  initial: RuleContent | null;
  editingId: string | null;
  /** 止めている決まりを直すときは false（止めている間は作らないので、今すぐ作るを選んでも Task はできない） */
  asksLatest?: boolean;
  send: (command: RecurringCommand) => Promise<RecurringScreen | string>;
  submitLabel: string;
  cancelLabel: string;
  onSubmit: (input: Input, latest: Latest) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(props.initial === null ? emptyDraft : draftOf(props.initial));
  const [pending, setPending] = useState<RecurringScreen["pending"]>(null);
  const [createLatest, setCreateLatest] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const schedule = scheduleOf(draft);
  const scheduleKey = JSON.stringify(schedule);
  const { send } = props;
  const { editingId } = props;
  const asksLatest = props.asksLatest ?? true;

  useEffect(() => {
    let current = true;
    void send({ _tag: "PendingRecurring", id: editingId, schedule: JSON.parse(scheduleKey) as Schedule }).then((screen) => {
      if (current && typeof screen !== "string") setPending(screen.pending);
    });
    return () => {
      current = false;
    };
  }, [send, editingId, scheduleKey]);

  const set = (patch: Partial<Draft>) => setDraft((before) => ({ ...before, ...patch }));
  const submit = async () => {
    const input = { title: draft.title.trim(), note: draft.note.trim(), steps: draft.steps.split("\n").map((line) => line.trim()).filter((line) => line !== ""), schedule };
    const latest = asksLatest && pending !== null && createLatest ? "作る" : "見送る";
    setProblem(await props.onSubmit(input, latest));
  };

  return (
    <form
      className="ui-settings-section ui-stack-4"
      aria-label={props.label}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="ui-field">
        タイトル
        <input className="ui-input" value={draft.title} onChange={(event) => set({ title: event.target.value })} autoFocus />
      </label>
      <label className="ui-field">
        メモ（作った Task の状況に載せる）
        <textarea className="ui-textarea" rows={2} value={draft.note} onChange={(event) => set({ note: event.target.value })} />
      </label>
      <label className="ui-field">
        手順（1 行に 1 つ）
        <textarea className="ui-textarea" rows={3} value={draft.steps} onChange={(event) => set({ steps: event.target.value })} />
      </label>
      <div className="ui-row">
        <label className="ui-field">
          決まり方
          <select className="ui-select" value={draft.type} onChange={(event) => set({ type: event.target.value as RuleType })}>
            {RULE_TYPES.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </label>
        {draft.type === "毎週" && (
          <label className="ui-field">
            曜日
            <select className="ui-select" value={draft.weekday} onChange={(event) => set({ weekday: event.target.value as Draft["weekday"] })}>
              {WEEKDAYS.map((weekday) => (
                <option key={weekday}>{weekday}</option>
              ))}
            </select>
          </label>
        )}
        {draft.type === "毎年" && (
          <label className="ui-field">
            月
            <input className="ui-input" type="number" min={1} max={12} value={draft.month} onChange={(event) => set({ month: event.target.value })} />
          </label>
        )}
        {(draft.type === "毎月" || draft.type === "毎年") && (
          <label className="ui-field">
            日（その月にない日は月末）
            <input className="ui-input" type="number" min={1} max={31} value={draft.day} onChange={(event) => set({ day: event.target.value })} />
          </label>
        )}
      </div>
      <div className="ui-row">
        <label className="ui-field">
          何日前に作るか
          <input className="ui-input" type="number" min={0} value={draft.advanceDays} onChange={(event) => set({ advanceDays: event.target.value })} />
        </label>
        <label className="ui-field">
          期日（予定日の何日後。空ならなし）
          <input className="ui-input" type="number" min={0} value={draft.dueAfterDays} onChange={(event) => set({ dueAfterDays: event.target.value })} />
        </label>
      </div>
      {asksLatest && pending !== null && (
        <label className="ui-row">
          <input type="checkbox" checked={createLatest} onChange={(event) => setCreateLatest(event.target.checked)} />
          直近の回（{pending.label}）も今すぐ作る
        </label>
      )}
      {problem && (
        <p className="ui-sub" role="alert">
          {problem}
        </p>
      )}
      <div className="ui-row ui-row--end">
        <Button tone="quiet" type="button" onClick={props.onCancel}>
          {props.cancelLabel}
        </Button>
        <Button tone="primary" type="submit" disabled={draft.title.trim() === ""}>
          {props.submitLabel}
        </Button>
      </div>
    </form>
  );
}

function RuleRow(props: { rule: RecurringView; send: (command: RecurringCommand) => Promise<RecurringScreen | string>; onEdit: () => void }) {
  const { rule } = props;
  const [removing, setRemoving] = useState(false);
  const [resuming, setResuming] = useState<RecurringScreen["pending"] | undefined>(undefined);
  const resume = async () => {
    const screen = await props.send({ _tag: "PendingRecurring", id: rule.id, schedule: rule.schedule });
    if (typeof screen === "string") return;
    if (screen.pending === null) await props.send({ _tag: "ResumeRecurring", id: rule.id, latest: "見送る" });
    else setResuming(screen.pending);
  };
  return (
    <li className="ui-kcard ui-stack-4">
      <div className="ui-row">
        <strong>{rule.title}</strong>
        {rule.status === "止めている" && <Pill>止めている</Pill>}
      </div>
      <p className="ui-sub">
        {rule.scheduleText}・{rule.status === "止めている" ? "止めている間は作りません" : `次は ${rule.next.label}（${shortDate(rule.next.createOn)} に作る）`}
        {rule.lastOccurrence !== null && `・最後に作ったのは ${rule.lastOccurrence}`}
      </p>
      {rule.steps.length > 0 && <p className="ui-sub">手順: {rule.steps.join(" → ")}</p>}
      {resuming !== undefined && resuming !== null ? (
        <div className="ui-row" role="group" aria-label="また使う">
          <span>直近の回（{resuming.label}）を作りますか</span>
          <Button size="sm" onClick={() => void props.send({ _tag: "ResumeRecurring", id: rule.id, latest: "作る" })}>
            作る
          </Button>
          <Button size="sm" tone="quiet" onClick={() => void props.send({ _tag: "ResumeRecurring", id: rule.id, latest: "見送る" })}>
            見送る
          </Button>
        </div>
      ) : removing ? (
        <div className="ui-row" role="group" aria-label="決まりを消す">
          <span>決まりを消します（作った Task は残ります）</span>
          <Button size="sm" tone="danger" onClick={() => void props.send({ _tag: "RemoveRecurring", id: rule.id })}>
            消すことにする
          </Button>
          <Button size="sm" tone="quiet" onClick={() => setRemoving(false)}>
            やめる
          </Button>
        </div>
      ) : (
        <div className="ui-row">
          <Button size="sm" tone="quiet" onClick={props.onEdit}>
            直す
          </Button>
          {rule.status === "使っている" ? (
            <Button size="sm" tone="quiet" onClick={() => void props.send({ _tag: "PauseRecurring", id: rule.id })}>
              止める
            </Button>
          ) : (
            <Button size="sm" tone="quiet" onClick={() => void resume()}>
              また使う
            </Button>
          )}
          <Button size="sm" tone="quiet" onClick={() => setRemoving(true)}>
            消す
          </Button>
        </div>
      )}
    </li>
  );
}

/** 定期の Task の決まり（ADR-0011）。決まった時期に、決まった手順つきの Task を作る */
export function Recurring(props: { screen: RecurringScreen; send: (command: RecurringCommand) => Promise<RecurringScreen | string> }) {
  const [form, setForm] = useState<{ editing: RecurringView | null } | null>(null);
  return (
    <>
      <ScreenHead
        title="定期の Task"
        subtitle="決まった時期に、決まった手順つきの Task を作ります"
        actions={
          <Button tone="primary" size="sm" onClick={() => setForm({ editing: null })}>
            決まりを足す
          </Button>
        }
      />
      {form !== null && (
        <RuleForm
          key={form.editing?.id ?? "new"}
          label={form.editing === null ? "決まりを足す" : "決まりを直す"}
          initial={form.editing}
          editingId={form.editing?.id ?? null}
          asksLatest={form.editing?.status !== "止めている"}
          send={props.send}
          submitLabel={form.editing === null ? "登録する" : "直す"}
          cancelLabel="やめる"
          onCancel={() => setForm(null)}
          onSubmit={async (input, latest) => {
            const result = await props.send(form.editing === null ? { _tag: "DefineRecurring", input, latest } : { _tag: "EditRecurring", id: form.editing.id, input, latest });
            if (typeof result === "string") return result;
            setForm(null);
            return null;
          }}
        />
      )}
      {props.screen.rules.length === 0 && form === null ? (
        <p className="ui-empty">まだ決まりはありません。毎月の請求書のような、決まった時期の仕事を足しておくと、時期が来たら Task になります</p>
      ) : (
        <ul className="ui-stack-4">
          {props.screen.rules.map((rule) => (
            <RuleRow key={rule.id} rule={rule} send={props.send} onEdit={() => setForm({ editing: rule })} />
          ))}
        </ul>
      )}
    </>
  );
}
