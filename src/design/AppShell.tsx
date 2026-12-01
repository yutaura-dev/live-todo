import type { ReactNode } from "react";
import { proposals, undecidedFacts, writeRequests, writeTroubles } from "../wireframes/fixtures.js";
import { Icon, Logo } from "./components.js";
import "./tokens.css";
import "./components.css";
import "./screens.css";

/** 取り込みの様子は、レールの項目には並べず、レールの下端の様子を押して開く（毎日開く画面ではなく、気になったときに確かめる画面なので） */
export type View = "見通し" | "提案" | "承認" | "カンバン" | "定期" | "設定" | "取り込みの様子";

const VIEWS: View[] = ["見通し", "提案", "承認", "カンバン", "定期", "設定"];

export type Counts = Partial<Record<View, number>>;

/** 件数はサンプルデータから 1 か所で数える（画面ごとに持つと、画面によって数が食い違うため） */
const DEFAULT_COUNTS: Counts = {
  提案: proposals.filter((proposal) => proposal.status === "提案中").length + undecidedFacts.length,
  承認: writeRequests.length + writeTroubles.length,
};

/** 取り込みの様子。sub は 2 行目（振り分け待ちの数）。困りごとがなくても出す（specs/sync.spec.ts の判断表「レールに出す取り込みの様子」） */
export type SyncView = { state: "ok" | "problem"; text: string; sub?: string };

/**
 * 画面の骨組み。左のレールで画面を切り替え、右に詳細（inspector）を並べる。
 * 詳細をドロワー（モーダル）にしない理由: 一覧を見比べながら次々に Task を開くので、一覧を不活性にしたくない。
 * レールの上端を空けておく理由: 窓を titleBarStyle: "hiddenInset" にして、信号の 3 つのボタンをレールの上に置くため。
 */
export function AppShell(props: {
  current: View;
  counts?: Counts;
  sync?: SyncView;
  locked?: boolean;
  onNavigate?: (view: View) => void;
  inspector?: ReactNode;
  inspectorLabel?: string;
  children: ReactNode;
}) {
  const counts = props.counts ?? DEFAULT_COUNTS;
  return (
    <div lang="ja" className={`ui ui-app${props.inspector ? " ui-app--inspector" : ""}`}>
      <nav className="ui-rail" aria-label="画面">
        <p className="ui-wordmark">
          <Logo />
          live-todo
        </p>
        <ul className="ui-rail-list">
          {VIEWS.map((view) => {
            const disabled = props.locked === true && view !== "設定";
            const count = counts[view] ?? 0;
            return (
              <li key={view}>
                <button
                  type="button"
                  className="ui-rail-item"
                  aria-current={props.current === view ? "page" : undefined}
                  disabled={disabled}
                  onClick={() => props.onNavigate?.(view)}
                >
                  <span>{view}</span>
                  {!disabled && count > 0 && (
                    <span className="ui-rail-count ui-num" aria-label={`${count} 件`}>
                      {count}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="ui-rail-foot">
          {props.locked ? (
            <p className="ui-rail-status ui-rail-status--stopped">AI を設定するまで止めています</p>
          ) : (
            <button
              type="button"
              className={`ui-rail-sync${props.sync?.state === "problem" ? " ui-rail-sync--problem" : ""}`}
              aria-current={props.current === "取り込みの様子" ? "page" : undefined}
              {...(props.sync?.state === "problem" ? { role: "alert" } : {})}
              onClick={() => props.onNavigate?.("取り込みの様子")}
            >
              <span className="ui-rail-sync-text ui-num">
                {props.sync?.state === "problem" && <Icon name="warn" size={14} />}
                {props.sync?.text ?? "9:02 に取り込みました"}
              </span>
              {props.sync?.sub && <span className="ui-rail-sync-sub ui-num">{props.sync.sub}</span>}
            </button>
          )}
        </div>
      </nav>
      <main className="ui-main">
        <div className="ui-main-inner">{props.children}</div>
      </main>
      {props.inspector && (
        <aside className="ui-inspector" aria-label={props.inspectorLabel ?? "Task の詳細"}>
          {props.inspector}
        </aside>
      )}
    </div>
  );
}

export function ScreenHead(props: { title: string; subtitle?: string | undefined; actions?: ReactNode }) {
  return (
    <header className="ui-head">
      <div className="ui-head-text">
        <h1 className="ui-title">{props.title}</h1>
        {props.subtitle && <p className="ui-sub">{props.subtitle}</p>}
      </div>
      {props.actions && <div className="ui-row">{props.actions}</div>}
    </header>
  );
}
