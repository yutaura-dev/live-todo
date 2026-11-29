import { Button, Icon, Pill, SourceMarks } from "../../design/components.js";
import type { PriorityLevel } from "../../llm/shared/vocabulary.js";
import type { DueDate } from "../../domain/values.js";
import type { BoardCard, Command, RecurringCommand, RecurringScreen, TaskView } from "../shared/api.js";
import { RecurringDraftSection } from "./RecurringDraftSection.js";
import { AgentSection } from "./AgentSection.js";
import { SplitMergeSection } from "./SplitMergeSection.js";
import { CompletionChecklist } from "./CompletionChecklist.js";
import { PlanView } from "./PlanView.js";
import { LEVELS } from "./horizon-groups.js";

// 直せるのは GitHub の PR だけ（作業場所に PR のブランチを取り出すため）
const PULL_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/;

export type PanelCommand =
  | { _tag: "CompleteTask" | "DismissTask" | "ReopenTask" | "DefineCompletion" | "ClearPriority" | "RevisePlan" }
  | { _tag: "PlanAction"; action: Extract<Command, { _tag: "PlanAction" }>["action"] }
  | { _tag: "SetPriority"; level: PriorityLevel }
  | { _tag: "SetDue"; due: DueDate | null }
  | { _tag: "SplitOut"; itemIds: ReadonlyArray<string>; title: string }
  | { _tag: "MergeInto"; into: string }
  | { _tag: "DetachFact"; sourceItemId: string };

const pad = (n: number) => String(n).padStart(2, "0");
const localDateOf = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** 日付だけを選ぶので、その日のうち（その地域の 0 時〜23 時 59 分）を期日にする */
export function dueOfDate(value: string): DueDate | null {
  if (value === "") return null;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return { text: `${m} 月 ${d} 日まで`, earliest: new Date(y, m - 1, d, 0, 0, 0).toISOString(), latest: new Date(y, m - 1, d, 23, 59, 59).toISOString(), precision: "日" };
}

const CLOSURE_LABELS = { done: "やり終えた", dismissed: "やらないことにした", merged: "別の Task にまとめた" } as const;

const timeOf = (iso: string) => new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/** まとめ先の履歴の「〇〇をまとめた」は、まとめた Task の ID を target に持つ */
const mergedTaskOf = (change: { readonly field: string; readonly after: string | null; readonly target: string | null }) =>
  change.field === "計画" && change.target !== null && change.after?.endsWith("をまとめた") === true ? change.target : null;

/** Task の詳細。手で足した Task は計画を持たないので、完了条件と操作・履歴だけを見せる */
export function TaskPanel(props: {
  task: TaskView;
  problem: string | null;
  onCommand: (command: PanelCommand) => void;
  onRequestWrite?: (itemId: string) => void;
  onEffect?: (effectId: string, action: "check" | "uncheck" | "retry") => void;
  onConfirmCompletion?: () => void;
  onAgent?: (
    command: { _tag: "AskAgent"; request: string } | { _tag: "FixPullRequest"; factId: string; request: string } | { _tag: "RequestAgent"; itemId: string } | { _tag: "StopAgent" | "CancelAgent"; id: string },
  ) => void;
  onRecurring?: (command: RecurringCommand) => Promise<RecurringScreen | string>;
  onClose: () => void;
  /** まとめ先に選べる、ほかのやることの Task */
  others?: ReadonlyArray<BoardCard>;
  /** 履歴から別の Task（まとめた Task）を開く */
  onOpenTask?: (id: string) => void;
}) {
  const { task } = props;
  const open = task.status === "やること";
  return (
    <article className="ui-detail" aria-labelledby="detail-title">
      <header className="ui-detail-head">
        <div className="ui-detail-bar">
          <span className="ui-row">{task.closure ? <Pill tone="outline">{CLOSURE_LABELS[task.closure.outcome]}</Pill> : task.status !== "やること" && <Pill tone="outline">{task.status}</Pill>}</span>
          <Button tone="quiet" size="sm" className="ui-button--icon" onClick={props.onClose} aria-label="詳細を閉じる">
            <Icon name="close" />
          </Button>
        </div>
        <h2 id="detail-title" className="ui-detail-title">
          {task.title}
        </h2>
        {open && (
          <div className="ui-priority">
            <div className="ui-segmented" role="group" aria-label="いつまでに手を付けるか">
              {LEVELS.map((level) => (
                <button key={level} type="button" aria-pressed={task.priority.level === level} onClick={() => props.onCommand({ _tag: "SetPriority", level })}>
                  {level}
                </button>
              ))}
            </div>
            <p className="ui-sub">
              {task.priority.status === "ラベル未定"
                ? "アプリでは決められませんでした。選んでください"
                : task.priority.status === "未判定" && task.priority.level === null
                  ? "アプリが優先度を決めています"
                  : task.priority.reason}
              {task.priority.status === "ユーザーが決めた" && (
                <Button tone="quiet" size="sm" onClick={() => props.onCommand({ _tag: "ClearPriority" })}>
                  アプリに任せる
                </Button>
              )}
            </p>
          </div>
        )}
        {open ? (
          <label className="ui-field ui-due">
            期日
            <input type="date" className="ui-input" value={task.due ? localDateOf(task.due.earliest) : ""} onChange={(event) => props.onCommand({ _tag: "SetDue", due: dueOfDate(event.target.value) })} />
          </label>
        ) : (
          task.due && <p className="ui-due ui-sub">期日: {task.due.text}</p>
        )}
        <div className="ui-row">
          {open ? (
            <>
              <Button tone="primary" size="sm" onClick={() => props.onCommand({ _tag: "CompleteTask" })}>
                完了にする
              </Button>
              <Button tone="quiet" size="sm" onClick={() => props.onCommand({ _tag: "DismissTask" })}>
                やらないことにする
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => props.onCommand({ _tag: "ReopenTask" })}>
              やり直す
            </Button>
          )}
        </div>
        {props.problem && (
          <p className="ui-problem" role="alert">
            {props.problem}
          </p>
        )}
      </header>

      {task.brief && (
        <section className="ui-section" aria-labelledby="brief-title">
          <h3 id="brief-title" className="ui-section-title">
            今の状況
          </h3>
          <p>{task.brief}</p>
        </section>
      )}

      {task.status === "完了待ち" && task.effects.length > 0 && (
        <CompletionChecklist effects={task.effects} onAction={(id, action) => props.onEffect?.(id, action)} onConfirm={() => props.onConfirmCompletion?.()} />
      )}

      <PlanView
        rows={task.plan}
        open={open}
        onCommand={props.onCommand}
        {...(props.onRequestWrite ? { onRequestWrite: props.onRequestWrite } : {})}
        onRequestAgent={(itemId) => props.onAgent?.({ _tag: "RequestAgent", itemId })}
        busyItems={new Set(task.agentRuns.filter((run) => ["待ち行列", "やっている", "判断中"].includes(run.status) && run.actionItemId !== null).map((run) => run.actionItemId!))}
      />

      <AgentSection
        runs={task.agentRuns}
        open={open}
        pulls={task.facts.filter((fact) => fact.present && fact.url !== null && PULL_URL.test(fact.url))}
        onAsk={(request) => props.onAgent?.({ _tag: "AskAgent", request })}
        onFix={(factId, request) => props.onAgent?.({ _tag: "FixPullRequest", factId, request })}
        onStop={(id) => props.onAgent?.({ _tag: "StopAgent", id })}
        onCancel={(id) => props.onAgent?.({ _tag: "CancelAgent", id })}
      />

      {open && (
        <SplitMergeSection
          key={task.id}
          plan={task.plan}
          others={props.others ?? []}
          onSplit={(itemIds, title) => props.onCommand({ _tag: "SplitOut", itemIds, title })}
          onMerge={(into) => props.onCommand({ _tag: "MergeInto", into })}
        />
      )}

      {props.onRecurring && <RecurringDraftSection task={task} send={props.onRecurring} />}

      {task.plan === null && (
      <section className="ui-section" aria-labelledby="completion-title">
        <h3 id="completion-title" className="ui-section-title">
          完了条件
        </h3>
        {task.completion === "未定" ? (
          <div className="ui-stack-4">
            <p className="ui-sub">まだ決めていません</p>
            {open && (
              <Button size="sm" tone="quiet" className="ui-self-start" onClick={() => props.onCommand({ _tag: "DefineCompletion" })}>
                やり終えたら自分で確かめる
              </Button>
            )}
          </div>
        ) : (
          <p>{task.completion === "満たした" ? "満たしました" : "やり終えたら、自分で確かめて完了にします"}</p>
        )}
      </section>
      )}

      {task.facts.length > 0 && (
        <section className="ui-section" aria-labelledby="facts-title">
          <h3 id="facts-title" className="ui-section-title">
            事実
          </h3>
          <ul className="ui-facts">
            {task.facts.map((fact) => (
              <li key={fact.id} className="ui-fact">
                <SourceMarks sources={[fact.source]} />
                <span className="ui-fact-text">
                  <span>{fact.title}</span>
                  <span className="ui-sub">{fact.lines.join("・")}</span>
                  {!fact.present && <span className="ui-sub">（元の項目は見えなくなりました）</span>}
                </span>
                <Button tone="quiet" size="sm" aria-label="この Task から外す" onClick={() => props.onCommand({ _tag: "DetachFact", sourceItemId: fact.id })}>
                  外す
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="ui-section" aria-labelledby="history-title">
        <h3 id="history-title" className="ui-section-title">
          履歴
        </h3>
        <ol className="ui-history">
          {[...task.history].reverse().map((activity, i) => (
            <li key={`${activity.occurredAt}-${i}`}>
              <span className="ui-history-by">{activity.by}</span>
              {activity.kind === "できた"
                ? `Task ができた（${activity.cause ?? ""}）`
                : activity.changes.map((change) => `${change.field}: ${change.before ?? "なし"} → ${change.after ?? "なし"}`).join("、")}
              {activity.changes.flatMap((change) => (mergedTaskOf(change) === null ? [] : [mergedTaskOf(change)!])).map((id) => (
                <Button key={id} size="sm" tone="quiet" onClick={() => props.onOpenTask?.(id)}>
                  まとめた Task を開く
                </Button>
              ))}
              <span className="ui-sub ui-num"> {timeOf(activity.occurredAt)}</span>
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}
