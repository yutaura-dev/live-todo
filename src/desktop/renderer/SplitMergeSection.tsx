import { useState } from "react";
import { Button } from "../../design/components.js";
import type { BoardCard, PlanRow } from "../shared/api.js";

/** 寄せすぎた項目を別の Task に切り出す・分けすぎた Task をまとめる（task.spec の splitOut・mergeInto） */
export function SplitMergeSection(props: {
  plan: ReadonlyArray<PlanRow> | null;
  others: ReadonlyArray<BoardCard>;
  onSplit: (itemIds: ReadonlyArray<string>, title: string) => void;
  onMerge: (into: string) => void;
}) {
  // 切り出せるのは、まだの Action Item だけ（済んだものは、この Task でやったことなので残す）
  const pending = (props.plan ?? []).filter((row) => row.kind === "item" && (row.turn === "番が来ている" || row.turn === "番待ち"));
  const [chosen, setChosen] = useState<ReadonlyArray<string>>([]);
  const [title, setTitle] = useState("");
  const [into, setInto] = useState("");
  const toggle = (id: string) => setChosen((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  return (
    <section className="ui-section" aria-labelledby="split-merge-title">
      <h3 id="split-merge-title" className="ui-section-title">
        分ける・まとめる
      </h3>
      {pending.length > 0 && (
        <div className="ui-stack-4">
          <p className="ui-sub">この Task が終わっても残る項目は、別の Task に切り出せます</p>
          {pending.map((row) => (
            <label key={row.id} className="ui-row">
              <input type="checkbox" checked={chosen.includes(row.id)} onChange={() => toggle(row.id)} />
              {row.title}
            </label>
          ))}
          <label className="ui-field">
            切り出す Task の題
            <input className="ui-input" value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <Button
            size="sm"
            className="ui-self-start"
            disabled={chosen.length === 0 || title.trim() === ""}
            onClick={() => {
              props.onSplit(chosen, title.trim());
              setChosen([]);
              setTitle("");
            }}
          >
            切り出す
          </Button>
        </div>
      )}
      {props.others.length > 0 && (
        <div className="ui-stack-4">
          <p className="ui-sub">一緒に終わる Task なら、事実とまだの項目をまとめ先に移して、この Task は終えます</p>
          <label className="ui-field">
            まとめ先
            <select className="ui-input" value={into} onChange={(event) => setInto(event.target.value)}>
              <option value="">選んでください</option>
              {props.others.map((card) => (
                <option key={card.id} value={card.id}>
                  {card.title}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" className="ui-self-start" disabled={into === ""} onClick={() => props.onMerge(into)}>
            まとめる
          </Button>
        </div>
      )}
    </section>
  );
}
