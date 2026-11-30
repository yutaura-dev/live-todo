import { useState } from "react";
import { Button, Pill } from "../../design/components.js";
import type { AgentRunView, FactView } from "../shared/api.js";

const STATUS_TONE = { 待ち行列: "outline", やっている: "ruri", 判断中: "ruri", 終わった: "seiji", 止まった: "bengara", 取り消した: "outline" } as const;

/** Task について Claude Code に頼んだ作業（agent-run.spec）。答えは Task の言葉にもなるが、元の答えもここで読める */
export function AgentSection(props: {
  runs: ReadonlyArray<AgentRunView>;
  open: boolean;
  pulls: ReadonlyArray<FactView>;
  onAsk: (request: string) => void;
  onFix: (factId: string, request: string) => void;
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
      {props.open && <Composer pulls={props.pulls} onAsk={props.onAsk} onFix={props.onFix} />}
    </section>
  );
}

const ANSWER_ONLY = "answer";

/**
 * 頼む入力は 1 つにし、やってよいこと（調べて答えるだけ・どの PR を直すか）をえらばせる。
 * PR ごとに入力を並べると、事実に PR が多い Task で何の欄か分からなくなるため。
 * 渡す道具は作業を始める前に決まる（agent-run.spec）ので、AI に頼んだ言葉から決めさせず、ユーザーがえらぶ。
 */
function Composer(props: { pulls: ReadonlyArray<FactView>; onAsk: (request: string) => void; onFix: (factId: string, request: string) => void }) {
  const [request, setRequest] = useState("");
  const [scope, setScope] = useState(ANSWER_ONLY);
  const target = props.pulls.find((pull) => pull.id === scope);
  const send = () => {
    if (target === undefined) props.onAsk(request.trim());
    else props.onFix(target.id, request.trim());
    setRequest("");
  };
  return (
    <div className="ui-stack-4">
      <label className="ui-field">
        Claude Code に頼むこと
        <textarea className="ui-input" rows={2} value={request} onChange={(event) => setRequest(event.target.value)} />
      </label>
      {props.pulls.length > 0 && (
        <fieldset className="ui-agent-scope">
          <legend className="ui-sub">やってよいこと</legend>
          {[{ id: ANSWER_ONLY, label: "調べて答えるだけ" }, ...props.pulls.map((pull) => ({ id: pull.id, label: `「${pull.title}」を直す` }))].map((option) => (
            <label key={option.id} className="ui-agent-scope-option">
              <input type="radio" name="agent-scope" value={option.id} checked={scope === option.id} onChange={() => setScope(option.id)} />
              {option.label}
            </label>
          ))}
        </fieldset>
      )}
      <p className="ui-sub">{target === undefined ? "調べて答えるだけで、ファイルを直したり外へ書き込んだりはしません" : "PR のブランチを手元に取り出して直し、手元で commit します。push はしません"}</p>
      <Button size="sm" tone="primary" className="ui-self-start" disabled={request.trim() === ""} onClick={send}>
        頼む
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
      {run.result && <p>{run.result}</p>}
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
