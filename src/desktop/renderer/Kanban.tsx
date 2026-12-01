import { TaskNumber } from "./TaskNumber.js";
import { ScreenHead } from "../../design/AppShell.js";
import { Button, Pill, ProcessingPill, SourceMarks, WorkingPill } from "../../design/components.js";
import type { BoardCard, RecurringPreview } from "../shared/api.js";
import { byPriority } from "./horizon-groups.js";

const COLUMNS = [
  { name: "Todo", status: "やること" },
  { name: "完了待ち", status: "完了待ち" },
  { name: "完了", status: "終わった" },
] as const;

/** カンバン。列は Task の status の 3 つ。やらないことにした Task は main 側で除いてから届く */
export function Kanban(props: {
  cards: ReadonlyArray<BoardCard>;
  selectedId: string | null;
  onOpen: (id: string) => void;
  onAdd: () => void;
  previews?: ReadonlyArray<RecurringPreview>;
  onCreateNow?: (recurringTaskId: string) => void;
}) {
  return (
    <>
      <ScreenHead
        title="カンバン"
        subtitle="Task をどこまで進めたかで並べています"
        actions={
          <Button tone="primary" size="sm" onClick={props.onAdd}>
            Task を足す
          </Button>
        }
      />
      <div className="ui-board">
        {COLUMNS.map((column) => {
          const cards = byPriority(props.cards.filter((card) => card.status === column.status));
          return (
            <section key={column.name} className="ui-column" aria-labelledby={`col-${column.status}`}>
              <h2 id={`col-${column.status}`} className="ui-column-head">
                {column.name}
                <span className="ui-sub ui-num">{cards.length}</span>
              </h2>
              <ul className="ui-column-cards">
                {column.status === "やること" &&
                  (props.previews ?? []).map((preview) => (
                    // 予告は本当の Task ではないので、開けない・動かせない（recurring-task.spec）
                    <li key={`preview-${preview.recurringTaskId}`} className="ui-kcard ui-kcard--preview">
                      <Pill>予告</Pill>
                      <p className="ui-kcard-title">{preview.title}</p>
                      <p className="ui-kcard-foot ui-sub">{`${Number(preview.createOn.slice(5, 7))}/${Number(preview.createOn.slice(8, 10))} に作る予定`}</p>
                      <Button size="sm" tone="quiet" onClick={() => props.onCreateNow?.(preview.recurringTaskId)}>
                        今すぐ作る
                      </Button>
                    </li>
                  ))}
                {cards.map((card) => (
                  <li key={card.id} className={`ui-kcard${card.working || card.processing !== null ? " ui-kcard--working" : ""}${column.status === "終わった" ? " ui-kcard--done" : ""}`}>
                    {(card.mark !== "なし" || card.working || card.processing !== null) && (
                      <div className="ui-row">
                        {card.mark !== "なし" && <Pill tone={card.mark === "新着" ? "ruri" : "seiji"}>{card.mark === "新着" ? "新着" : "更新"}</Pill>}
                        {/* 両方なら AI 作業中だけを見せる（止めるかを確かめるのは Claude Code の作業のほうなので） */}
                        {card.working ? <WorkingPill /> : card.processing !== null && <ProcessingPill kind={card.processing} />}
                      </div>
                    )}
                    <button type="button" className="ui-task-open ui-kcard-title" aria-current={props.selectedId === card.id ? "true" : undefined} onClick={() => props.onOpen(card.id)}>
                      <TaskNumber number={card.number} hidden /> {card.title}
                    </button>
                    {card.sources.length > 0 && <SourceMarks sources={[...card.sources]} />}
                    {(card.due || card.priority.level) && (
                      <p className="ui-kcard-foot ui-sub">{[card.due, column.status === "やること" ? card.priority.level : null].filter(Boolean).join("・")}</p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
