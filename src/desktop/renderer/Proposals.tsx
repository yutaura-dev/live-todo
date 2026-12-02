import { useState } from "react";
import { FactTitle } from "./FactTitle.js";
import { ScreenHead } from "../../design/AppShell.js";
import { Button, Icon, SourceMarks } from "../../design/components.js";
import type { BoardCard, FactView, InboxCommand, InboxView, ProposalView } from "../shared/api.js";

/** 提案。AI が決めきれなかったもの（提案）と、どの Task のものか決められなかった事実を、ユーザーが決める */
export function Proposals(props: { inbox: InboxView; openTasks: ReadonlyArray<BoardCard>; onCommand: (command: InboxCommand) => unknown; onOpenTask?: (taskId: string) => void }) {
  const open = props.inbox.proposals.filter((p) => p.status === "提案中");
  const declined = props.inbox.proposals.filter((p) => p.status === "見送った");
  return (
    <>
      <ScreenHead title="提案" subtitle="AI が自動では決めなかったものです。Task にするか、見送るかを決めてください" />
      {open.length === 0 && props.inbox.undecided.length === 0 && <p className="ui-empty">いま決めることはありません</p>}
      <div className="ui-stack-8">
        {open.map((proposal) => (
          <ProposalCard key={proposal.id} proposal={proposal} onCommand={props.onCommand} {...(props.onOpenTask === undefined ? {} : { onOpenTask: props.onOpenTask })} />
        ))}
      </div>
      {props.inbox.undecided.length > 0 && (
        <section className="ui-section" aria-labelledby="undecided-title">
          <h2 id="undecided-title" className="ui-section-title">
            どの Task のものか、決めてください
          </h2>
          <ul className="ui-plain-list">
            {props.inbox.undecided.map((fact) => (
              <UndecidedFact key={fact.id} fact={fact} openTasks={props.openTasks} onCommand={props.onCommand} />
            ))}
          </ul>
        </section>
      )}
      {declined.length > 0 && (
        <details className="ui-disclosure">
          <summary>
            <Icon name="chevron" />
            <span>見送った提案</span>
            <span className="ui-sub ui-num">{declined.length} 件</span>
          </summary>
          <ul className="ui-plain-list">
            {declined.map((proposal) => (
              <li key={proposal.id}>{proposal.title}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Facts({ facts }: { facts: ReadonlyArray<FactView> }) {
  return (
    <ul className="ui-facts">
      {facts.map((fact) => (
        <li key={fact.id} className="ui-fact">
          <SourceMarks sources={[fact.source]} />
          <span className="ui-fact-text">
            <FactTitle fact={fact} />
            <span className="ui-sub">{fact.lines.join("・")}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const URL_IN_TEXT = /(https:\/\/[^\s）)」』、。]+)/;

/** 作業の中身。中にある https のリンクは押せるようにする（開いてよいかは main が確かめ直すので、知らないサイトは開かない） */
function LinkedText({ text }: { text: string }) {
  return (
    <>
      {text.split(URL_IN_TEXT).map((part, index) =>
        index % 2 === 1 ? (
          <a key={index} className="ui-fact-link" href={part} target="_blank" rel="noreferrer">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

function ProposalCard({ proposal, onCommand, onOpenTask }: { proposal: ProposalView; onCommand: (command: InboxCommand) => unknown; onOpenTask?: (taskId: string) => void }) {
  // 送っている間は押せなくする（押しても反応がないように見えて押し直すと、同じ提案を二度送るため）
  const [sending, setSending] = useState(false);
  const send = async (command: InboxCommand) => {
    if (sending) return;
    setSending(true);
    try {
      await onCommand(command);
    } finally {
      setSending(false);
    }
  };
  const headingId = `proposal-${proposal.id}`;
  const targetName = `${proposal.targetNumber === null ? "" : `#${proposal.targetNumber} `}${proposal.targetTitle ?? "既存の Task"}`;
  // 足す提案は寄せ先ごとに 1 つの見直し案で、項目を並べて 1 つずつ外せる（ADR-0028）
  const isAdd = proposal.kind === "既存の Task に足す";
  return (
    <article className="ui-card" aria-labelledby={headingId}>
      <p className="ui-sub">
        {proposal.kind === "新しい Task" ? (
          "新しい Task にしませんか"
        ) : (
          <>
            {proposal.targetTaskId !== null && onOpenTask !== undefined ? (
              <button type="button" className="ui-link-button" aria-label={`${targetName} を開く`} onClick={() => onOpenTask(proposal.targetTaskId!)}>
                「{targetName}」
              </button>
            ) : (
              <>「{targetName}」</>
            )}
            の計画に足しませんか
          </>
        )}
      </p>
      <h3 id={headingId} className="ui-card-head">
        {isAdd ? `「${targetName}」の計画に足す ${proposal.items.length} 項目` : proposal.title}
      </h3>
      <p>{proposal.brief}</p>
      {isAdd && (
        <ul className="ui-plain-list" aria-label="計画に足す項目">
          {proposal.items.map((item) => (
            <li key={item.id} className="ui-row ui-row--split">
              <span>
                <strong>{item.title}</strong>
                {item.detail !== "" && (
                  <span className="ui-proposal-work">
                    <span className="ui-sub"> 作業の中身: </span>
                    <LinkedText text={item.detail} />
                  </span>
                )}
              </span>
              <Button tone="quiet" size="sm" aria-label={`「${item.title}」を外す`} onClick={() => onCommand({ _tag: "RemoveProposalItem", id: proposal.id, itemId: item.id })}>
                外す
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!isAdd && proposal.work !== null && proposal.work.detail !== "" && (
        <p className="ui-proposal-work">
          <span className="ui-sub">作業の中身: </span>
          <LinkedText text={proposal.work.detail} />
        </p>
      )}
      {proposal.kind !== "新しい Task" && proposal.targetPlan.length > 0 && (
        <details className="ui-disclosure">
          <summary>
            <Icon name="chevron" />
            <span>足し先の今の計画</span>
            <span className="ui-sub ui-num">{proposal.targetPlan.length} 項目</span>
          </summary>
          <ul className="ui-plain-list" aria-label={`「${proposal.targetTitle ?? "既存の Task"}」の今の計画`}>
            {proposal.targetPlan.map((line, index) => (
              <li key={index} className={line.status === "まだ" ? undefined : "ui-sub"}>
                {line.title}
                {line.completes && <span className="ui-sub">完了条件</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <Facts facts={proposal.facts} />
      <div className="ui-row">
        <Button tone="primary" size="sm" disabled={sending} onClick={() => void send({ _tag: "AcceptProposal", id: proposal.id })}>
          {proposal.kind === "新しい Task" ? "Task にする" : "計画に足す"}
        </Button>
        <Button tone="quiet" size="sm" disabled={sending} onClick={() => void send({ _tag: "DeclineProposal", id: proposal.id })}>
          見送る
        </Button>
        {sending && (
          <span className="ui-sub" role="status">
            送っています
          </span>
        )}
      </div>
    </article>
  );
}

function UndecidedFact({ fact, openTasks, onCommand }: { fact: FactView; openTasks: ReadonlyArray<BoardCard>; onCommand: (command: InboxCommand) => void }) {
  const selectId = `attach-${fact.id}`;
  return (
    <li className="ui-row ui-row--split">
      <span className="ui-row">
        <SourceMarks sources={[fact.source]} />
        <FactTitle fact={fact} />
      </span>
      <span className="ui-row">
        <Button size="sm" onClick={() => onCommand({ _tag: "RouteFact", id: fact.id, to: { _tag: "NewTask" } })}>
          新しい Task にする
        </Button>
        {openTasks.length > 0 && (
          <label className="ui-select" htmlFor={selectId}>
            <span className="ui-visually-hidden">「{fact.title}」を持たせる Task</span>
            <select id={selectId} value="" onChange={(event) => event.target.value !== "" && onCommand({ _tag: "RouteFact", id: fact.id, to: { _tag: "AttachTo", taskId: event.target.value } })}>
              <option value="">既存の Task に持たせる</option>
              {openTasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {task.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <Button tone="quiet" size="sm" onClick={() => onCommand({ _tag: "RouteFact", id: fact.id, to: { _tag: "Ignore" } })}>
          対象外にする
        </Button>
      </span>
    </li>
  );
}
