import { useState } from "react";
import { Button, Pill } from "../../design/components.js";
import type { DueDate } from "../../domain/values.js";
import type { PlanRow } from "../shared/api.js";
import type { PanelCommand } from "./TaskPanel.js";

const pad = (n: number) => String(n).padStart(2, "0");
export const localDateOf = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** 日付だけを選ぶので、その日のうち（その地域の 0 時〜23 時 59 分）を期日にする */
export function dueOfDate(value: string): DueDate | null {
  if (value === "") return null;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return { text: `${m} 月 ${d} 日まで`, earliest: new Date(y, m - 1, d, 0, 0, 0).toISOString(), latest: new Date(y, m - 1, d, 23, 59, 59).toISOString(), precision: "日" };
}

const TURN_LABELS = { 番が来ている: "今できる", 番待ち: "番待ち", 済んだ: "済んだ", やらない: "やらない" } as const;
const STATE_CLASS = { 番が来ている: "now", 番待ち: "waiting", 済んだ: "done", やらない: "skipped" } as const;
/** 自分で済ませたときのボタン。Claude Code に任せられる項目は、任せずに自分でやったことが分かる言葉にする */
const doneLabelOf = (row: PlanRow) => (row.how !== "claude" ? "済んだ" : "自分でやった");
const HOW_LABELS = { human: null, claude: "Claude Code", condition: "待つ", write: "書き込み", decision: null } as const;

/**
 * 分かれ道で選ぶための材料。選ぶ分かれ道は選択肢ごとの得るもの・失うものと AI のおすすめ、確かめる分かれ道は確かめ方を見せる。
 * おすすめがあっても選ぶのはユーザーなので、どの選択肢にも同じ形のボタンを置く（おすすめだけを押しやすくしない）。
 */
function DecisionBody(props: { row: PlanRow; canChoose: boolean; canRechoose: boolean; onChoose: (index: number) => void; onRechoose: (index: number) => void }) {
  const { row } = props;
  const [rechoosing, setRechoosing] = useState<number | null>(null);
  const decision = row.decision;
  const options = decision?.options ?? row.options.map((label) => ({ label, gains: [], costs: [], unclear: [], then: "" }));
  // 名前の重なる選択肢を前の形で保存した計画もあるので、名前が合う最初の 1 つにだけ印を付ける
  const recommendedIndex = decision?.recommendation ? options.findIndex((option) => option.label === decision.recommendation?.label) : -1;
  return (
    <div className="ui-decision-body">
      {decision?.kind === "確かめる" && decision.howToCheck && (
        <div className="ui-howto">
          <p className="ui-howto-label">確かめ方</p>
          <p>{decision.howToCheck}</p>
        </div>
      )}
      {decision?.kind === "選ぶ" &&
        decision.compared &&
        (decision.recommendation ? (
          <div className="ui-ai">
            <p className="ui-ai-label">AI のおすすめ</p>
            <p className="ui-ai-body">
              <strong>{decision.recommendation.label}</strong>　{decision.recommendation.reason}
            </p>
          </div>
        ) : (
          <p className="ui-sub">AI はおすすめを決めきれませんでした</p>
        ))}
      <ul className="ui-options" aria-label={row.title}>
        {options.map((option, index) => {
          const recommended = index === recommendedIndex;
          return (
            <li key={index} className={`ui-option${recommended ? " ui-option--recommended" : ""}`}>
              <p className="ui-option-head">
                <strong>{option.label}</strong>
                {recommended && <Pill tone="seiji">おすすめ</Pill>}
              </p>
              {option.gains.length + option.costs.length > 0 && (
                <ul className="ui-tradeoffs" aria-label={`「${option.label}」を選ぶと`}>
                  {option.gains.map((point) => (
                    <li key={point.aspect} className="ui-tradeoff ui-tradeoff--gain">
                      <span className="ui-tradeoff-sign" aria-label="得るもの">
                        ＋
                      </span>
                      <span className="ui-tradeoff-aspect">{point.aspect}</span>
                      <span>{point.detail}</span>
                    </li>
                  ))}
                  {option.costs.map((point) => (
                    <li key={point.aspect} className="ui-tradeoff ui-tradeoff--cost">
                      <span className="ui-tradeoff-sign" aria-label="失うもの">
                        −
                      </span>
                      <span className="ui-tradeoff-aspect">{point.aspect}</span>
                      <span>{point.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
              {option.unclear.length > 0 && <p className="ui-sub">判断できなかった観点: {option.unclear.join("、")}</p>}
              {option.then && <p className="ui-option-then">{option.then}</p>}
              <Button
                size="sm"
                tone={row.chosen === index ? "primary" : "secondary"}
                className="ui-self-start ui-option-choose"
                disabled={!(props.canChoose || (props.canRechoose && row.chosen !== index))}
                onClick={() => (props.canChoose ? props.onChoose(index) : setRechoosing(index))}
              >
                {option.label}
              </Button>
              {rechoosing === index && (
                <div className="ui-stack-4" role="alert">
                  <p className="ui-sub">選び直すと、前に選んだ枝のまだの項目はやらなくなります（AI が作業中なら止めます）。済んだ項目は残ります</p>
                  <div className="ui-row">
                    <Button size="sm" tone="primary" className="ui-option-choose" onClick={() => (setRechoosing(null), props.onRechoose(index))}>
                      「{option.label}」に選び直す
                    </Button>
                    <Button size="sm" tone="quiet" onClick={() => setRechoosing(null)}>
                      やめる
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 計画。番が来ている Action Item にだけ操作を出す（番待ちのものは、押せても断られるだけなので出さない） */
export function PlanView(props: {
  rows: ReadonlyArray<PlanRow> | null;
  open: boolean;
  onCommand: (command: PanelCommand) => void;
  onRequestWrite?: (itemId: string) => void;
  onRequestAgent?: (itemId: string) => void;
  /** 終わっていない Claude Code の作業がある Action Item（もう一度は頼めない） */
  busyItems?: ReadonlySet<string>;
  /** AI が後から計画を考えている（その間は、もう一度は頼めない。頼むと AI を二度呼ぶ） */
  planning?: boolean;
}) {
  const { rows } = props;
  const items = rows?.filter((row) => row.kind === "item" || row.kind === "decision") ?? [];
  const done = items.filter((row) => row.turn === "済んだ" || row.turn === "やらない").length;
  return (
    <section className="ui-section" aria-labelledby="plan-title">
      <h3 id="plan-title" className="ui-section-title">
        計画
      </h3>
      {rows === null ? (
        <p className="ui-sub">まだ計画はありません</p>
      ) : (
        <div className="ui-plan">
          <div className="ui-plan-summary">
            <span className="ui-plan-now">
              今できる <strong className="ui-num">{items.filter((row) => row.turn === "番が来ている").length}</strong>
            </span>
            <span className="ui-sub ui-num">
              {items.length} 項目中 {done} 済み
            </span>
          </div>
          <ol className="ui-track">
            {rows.map((row) => (
              <li key={row.id} className={`ui-station ui-station--${row.turn ? STATE_CLASS[row.turn] : "done"}${row.kind === "decision" ? " ui-station--decision" : ""}`} style={{ marginInlineStart: `${row.depth * 1.25}rem` }}>
                <span className="ui-station-mark" aria-hidden="true" />
                <div className="ui-station-body">
                  <div className="ui-station-line">
                    <span>{row.title}</span>
                    {row.turn && row.kind !== "group" && <span className="ui-sub">{TURN_LABELS[row.turn]}</span>}
                    {row.completes && <Pill tone="outline">完了条件</Pill>}
                    {row.how && HOW_LABELS[row.how] && <span className="ui-sub">{HOW_LABELS[row.how]}</span>}
                    {row.added && <Pill tone="seiji">事実から足した</Pill>}
                  </div>
                  {props.open && row.kind === "item" && (row.how === "human" || row.how === "claude") && (row.turn === "番が来ている" || row.turn === "番待ち") && (
                    <div className="ui-row">
                      {/* Claude Code には番が来る前でも頼める（果たすのは番が来てから。action-item.spec） */}
                      {row.how === "claude" && props.onRequestAgent && !props.busyItems?.has(row.id) && (
                        <Button size="sm" tone="primary" onClick={() => props.onRequestAgent?.(row.id)}>
                          Claude Code に任せる
                        </Button>
                      )}
                      {row.turn === "番が来ている" && (
                        <>
                          <Button size="sm" tone={row.how === "claude" ? "secondary" : "primary"} onClick={() => props.onCommand({ _tag: "PlanAction", action: { _tag: "CompleteItem", itemId: row.id } })}>
                            {doneLabelOf(row)}
                          </Button>
                          <Button size="sm" tone="quiet" onClick={() => props.onCommand({ _tag: "PlanAction", action: { _tag: "SkipItem", itemId: row.id } })}>
                            やらない
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                  {props.open && (row.kind === "item" || row.kind === "decision") && (row.turn === "番が来ている" || row.turn === "番待ち") && (
                    <div className="ui-due-edit">
                      <span aria-hidden="true">期日</span>
                      <input
                        type="date"
                        className="ui-input ui-input--compact"
                        aria-label={`「${row.title}」の期日`}
                        value={row.due ? localDateOf(row.due.earliest) : ""}
                        onChange={(event) => props.onCommand({ _tag: "PlanAction", action: { _tag: "SetItemDue", itemId: row.id, due: dueOfDate(event.target.value) } })}
                      />
                    </div>
                  )}
                  {row.condition && (
                    <p className="ui-sub">
                      {row.condition.observed === "まだ"
                        ? `「${row.condition.label}」のを見張っています`
                        : row.condition.observed === "成り立った"
                          ? `「${row.condition.label}」は成り立ちました。番が来たら済みます`
                          : `「${row.condition.label}」は、もう成り立ちそうにありません。確かめてください`}
                    </p>
                  )}
                  {props.open && row.kind === "item" && row.turn === "番が来ている" && row.how === "write" && props.onRequestWrite && (
                    <Button size="sm" tone="primary" className="ui-self-start" onClick={() => props.onRequestWrite?.(row.id)}>
                      書き込みを頼む
                    </Button>
                  )}
                  {props.open && row.kind === "item" && row.turn === "済んだ" && (row.how === "human" || row.how === "claude") && (
                    <Button size="sm" tone="quiet" className="ui-self-start" onClick={() => props.onCommand({ _tag: "PlanAction", action: { _tag: "ReopenItem", itemId: row.id } })}>
                      戻す
                    </Button>
                  )}
                  {row.kind === "decision" && (
                    <DecisionBody
                      row={row}
                      canChoose={props.open && row.turn === "番が来ている"}
                      canRechoose={props.open && row.chosen !== null}
                      onChoose={(index) => props.onCommand({ _tag: "PlanAction", action: { _tag: "ChooseOption", itemId: row.id, option: index } })}
                      onRechoose={(index) => props.onCommand({ _tag: "PlanAction", action: { _tag: "RechooseOption", itemId: row.id, option: index } })}
                    />
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
      {props.open && (
        <Button size="sm" tone="quiet" className="ui-self-start" disabled={props.planning === true} onClick={() => props.onCommand({ _tag: "RevisePlan" })}>
          {rows === null ? "計画を立てる" : "計画を立て直す"}
        </Button>
      )}
      {props.planning === true && (
        <p className="ui-sub" role="status">
          AI が計画を考えています
        </p>
      )}
    </section>
  );
}
