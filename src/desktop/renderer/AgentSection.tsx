import { useState } from "react";
import { Button, Pill } from "../../design/components.js";
import type { AgentRunView } from "../shared/api.js";
import { Markdown } from "./Markdown.js";

const STATUS_TONE = { 待ち行列: "outline", やっている: "ruri", 判断中: "ruri", 終わった: "seiji", 止まった: "bengara", 取り消した: "outline" } as const;

/** Task について Claude Code に依頼した作業（agent-run.spec）。答えは Task の言葉にもなるが、元の答え（Markdown）もここで読める */
export function AgentSection(props: {
  runs: ReadonlyArray<AgentRunView>;
  open: boolean;
  onAsk: (request: string) => void;
  onStop: (runId: string) => void;
  onCancel: (runId: string) => void;
}) {
  return (
    <section className="ui-section" aria-labelledby="agent-title">
      <h3 id="agent-title" className="ui-section-title">
        Claude Code
      </h3>
      {props.runs.length > 0 && (
        <ol className="ui-stack-4">
          {props.runs.map((run) => (
            <AgentRunRow key={run.id} run={run} onStop={props.onStop} onCancel={props.onCancel} />
          ))}
        </ol>
      )}
      {props.open && <Composer onAsk={props.onAsk} />}
    </section>
  );
}

/**
 * 依頼は 1 つの欄だけ（ADR-0027）。調べる・直す・PR にするのどれでも同じ道具を渡すので、やってよいことを選ばせない。
 * 外への書き込み（push・PR を作る）は、作業のあとに承認を待つ書き込みとして計画に足される
 */
function Composer(props: { onAsk: (request: string) => void }) {
  const [request, setRequest] = useState("");
  const send = () => {
    props.onAsk(request.trim());
    setRequest("");
  };
  return (
    <div className="ui-stack-4">
      <label className="ui-field">
        Claude Code に依頼すること
        <textarea className="ui-input" rows={2} value={request} onChange={(event) => setRequest(event.target.value)} />
      </label>
      <p className="ui-sub">作業場所で調べる・直す・確かめるまでします。push や PR を作るのは、あなたが承認してからです</p>
      <Button size="sm" tone="primary" className="ui-self-start" disabled={request.trim() === ""} onClick={send}>
        依頼する
      </Button>
    </div>
  );
}

function AgentRunRow(props: { run: AgentRunView; onStop: (runId: string) => void; onCancel: (runId: string) => void }) {
  const { run } = props;
  const [confirming, setConfirming] = useState(false);
  const active = run.status === "やっている" || run.status === "判断中";
  return (
    <li className="ui-stack-4">
      <div className="ui-row">
        <span>{run.request}</span>
        <Pill tone={STATUS_TONE[run.status]}>{run.status}</Pill>
        {run.stopReason && <span className="ui-sub">{run.stopReason}</span>}
      </div>
      {active && run.progress.length > 0 && <p className="ui-sub">{run.progress.at(-1)}</p>}
      {run.result && <Markdown text={run.result} />}
      {run.status === "待ち行列" && (
        <Button size="sm" tone="quiet" className="ui-self-start" onClick={() => props.onCancel(run.id)}>
          取り消す
        </Button>
      )}
      {active &&
        (confirming ? (
          <div className="ui-stack-4" role="alert">
            <p className="ui-sub">止めると、Claude Code は途中で終わります。途中までの様子はここに残ります</p>
            <div className="ui-row">
              <Button size="sm" tone="primary" onClick={() => props.onStop(run.id)}>
                止めることにする
              </Button>
              <Button size="sm" tone="quiet" onClick={() => setConfirming(false)}>
                続けさせる
              </Button>
            </div>
          </div>
        ) : (
          <Button size="sm" tone="quiet" className="ui-self-start" onClick={() => setConfirming(true)}>
            止める
          </Button>
        ))}
    </li>
  );
}
