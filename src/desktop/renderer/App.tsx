import { useCallback, useEffect, useRef, useState } from "react";
import { AppShell, type SyncView, type View } from "../../design/AppShell.js";
import type { PriorityLevel } from "../../llm/shared/vocabulary.js";
import type { AiCommand, AiSettingsView, BoardCard, InboxCommand, InboxView, LiveTodoApi, RecurringCommand, RecurringScreen, TaskView } from "../shared/api.js";
import { Recurring } from "./Recurring.js";
import { Approvals } from "./Approvals.js";
import { Proposals } from "./Proposals.js";
import { AddTaskDialog } from "./AddTaskDialog.js";
import { Kanban } from "./Kanban.js";
import { Horizon } from "./Horizon.js";
import { Settings } from "./Settings.js";
import { type PanelCommand, TaskPanel } from "./TaskPanel.js";

/** 最初の縦の一本: 手で足した Task とカンバン。ほかの画面は、それぞれの一本で足す */

/**
 * 取り込めていないアカウントがあれば、どの画面でも左のレールに印を出す（sync.spec の判断表「取り込めないことを知らせるか」の結果は main が種類ごとの failure に入れる）。
 * 取り込みは種類ごとなので、どれか 1 つの種類が知らせる状態なら出す。種類が 2 つ以上あるアカウントは、どの種類かも書く
 */
const syncViewOf = (accounts: InboxView["accounts"]): SyncView => {
  for (const account of accounts) {
    if (account.status === "つなぎ直しが要る") return { state: "problem", text: `${account.label} を取り込めていません（${account.problem ?? "理由が分からない"}）` };
    if (account.status !== "つないでいる") continue;
    const syncs = account.syncs ?? [];
    const failing = syncs.find((sync) => sync.failure !== undefined);
    if (failing?.failure === undefined) continue;
    const what = syncs.length > 1 ? `${account.label} の「${failing.stream}」` : account.label;
    return { state: "problem", text: `${what}を取り込めていません（${failing.failure.reason}）` };
  }
  return { state: "ok", text: "まだ取り込みはありません" };
};
export function App({ api }: { api: LiveTodoApi }) {
  const [view, setView] = useState<View>("見通し");
  const [cards, setCards] = useState<ReadonlyArray<BoardCard>>([]);
  const [selected, setSelected] = useState<TaskView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [ai, setAi] = useState<AiSettingsView | null>(null);
  const [inbox, setInbox] = useState<InboxView>({ proposals: [], undecided: [], accounts: [], writes: [], autonomy: [] });
  const [recurring, setRecurring] = useState<RecurringScreen>({ rules: [], previews: [], pending: null });
  const locked = ai !== null && ai.status !== "使える";
  // 知らせを受けたときに開いている Task を読み直すため（reload を作り直さずに今の選択を読む）
  const selectedId = useRef<string | null>(null);
  selectedId.current = selected?.id ?? null;

  useEffect(() => {
    void api.aiSettings().then((reply) => reply.ok && setAi(reply.value));
  }, [api]);

  const configureAi = async (command: AiCommand) => {
    const reply = await api.configureAi(command);
    if (!reply.ok) return reply.reason;
    setAi(reply.value);
    return null;
  };

  const reload = useCallback(async () => {
    const [board, current, rules, settings] = await Promise.all([api.board(), api.inbox(), api.recurring(null), api.aiSettings()]);
    // AI 設定は main が変えることもある（認証が通らなくて使えないにした）ので、知らせを受けるたびに読み直す
    if (settings.ok) setAi(settings.value);
    if (board.ok) setCards(board.value);
    else setProblem(board.reason);
    if (current.ok) setInbox(current.value);
    if (rules.ok) setRecurring(rules.value);
    const openId = selectedId.current;
    if (openId !== null) {
      const task = await api.task(openId);
      if (task.ok && selectedId.current === openId) setSelected(task.value);
    }
  }, [api]);

  const sendInbox = async (command: InboxCommand) => {
    const reply = await api.inboxCommand(command);
    if (!reply.ok) return reply.reason;
    setInbox(reply.value);
    await reload();
    return null;
  };

  const sendRecurring = useCallback(
    async (command: RecurringCommand) => {
      const reply = await api.recurring(command);
      if (!reply.ok) return reply.reason;
      // 作るか見送るかを聞くための読み出しでは、画面の今の姿を変えない
      if (command._tag !== "PendingRecurring") {
        setRecurring(reply.value);
        await reload();
      }
      return reply.value;
    },
    [api, reload],
  );

  // 頼んだだけでは書き込まない。中身を確かめて承認するよう、承認の画面へ移る
  const requestWrite = async (itemId: string) => {
    if (!selected) return;
    const problemText = await sendInbox({ _tag: "RequestWrite", taskId: selected.id, itemId });
    if (problemText) setProblem(problemText);
    else setView("承認");
  };

  useEffect(() => {
    void reload();
    return api.onChanged(() => void reload());
  }, [api, reload]);

  const open = async (id: string) => {
    setProblem(null);
    const reply = await api.command({ _tag: "ViewTask", id });
    if (reply.ok) setSelected(reply.value);
    else setProblem(reply.reason);
  };

  const run = async (command: PanelCommand) => {
    if (!selected) return;
    const reply = await api.command({ ...command, id: selected.id });
    if (reply.ok) {
      setProblem(null);
      setSelected(reply.value);
    } else setProblem(reply.reason);
    await reload();
  };

  // 完了待ちの操作は Task の今の姿を変えるので、送ったあとに開き直す
  const sendForTask = async (command: InboxCommand) => {
    if (!selected) return;
    const problemText = await sendInbox(command);
    if (problemText) setProblem(problemText);
    await open(selected.id);
  };

  const setPriority = async (id: string, level: PriorityLevel) => {
    const reply = await api.command({ _tag: "SetPriority", id, level });
    if (!reply.ok) setProblem(reply.reason);
    else if (selected?.id === id) setSelected(reply.value);
    await reload();
  };

  const hurry = async (id: string, level: "今すぐ" | "今日中") => {
    const reply = await api.command({ _tag: "Hurry", id, level });
    if (!reply.ok) setProblem(reply.reason);
    else if (selected?.id === id) setSelected(reply.value);
    await reload();
  };

  const add = async (input: { title: string; brief: string | null }) => {
    const reply = await api.command({ _tag: "CreateTask", ...input });
    if (reply.ok) setAdding(false);
    else setProblem(reply.reason);
    await reload();
  };

  return (
    <AppShell
      current={locked ? "設定" : view}
      locked={locked}
      counts={{ 提案: inbox.proposals.filter((p) => p.status === "提案中").length + inbox.undecided.length, 承認: inbox.writes.length }}
      sync={syncViewOf(inbox.accounts)}
      onNavigate={setView}
      inspector={selected && <TaskPanel task={selected} problem={problem} others={cards.filter((card) => card.status === "やること" && card.id !== selected.id)} onCommand={(command) => void run(command)} onRequestWrite={(itemId) => void requestWrite(itemId)}
            onEffect={(effectId, action) => void sendForTask({ _tag: "EffectAction", taskId: selected.id, effectId, action })}
            onConfirmCompletion={() =>
              void sendForTask({
                _tag: "ConfirmCompletion",
                taskId: selected.id,
                shown: selected.effects.filter((e) => e.delivery === "まだ" || e.delivery === "書き込めなかった").map(({ id, checked, target, operation }) => ({ id, checked, target, operation })),
              })
            }
            onAgent={(command) =>
              void sendForTask(
                command._tag === "AskAgent" || command._tag === "FixPullRequest" || command._tag === "RequestAgent" ? { ...command, taskId: selected.id } : command,
              )
            }
            onRecurring={async (command) => {
              const sentFrom = selected.id;
              const result = await sendRecurring(command);
              // 下書きを置いた・消したら Task の今の姿が変わるので開き直す（作るか見送るかを聞く読み出しでは開き直さない）。
              // 待つあいだに別の Task を開いた・閉じたなら、そちらを引き戻さず、見ていない Task に見たことも送らない
              if (command._tag !== "PendingRecurring" && selectedId.current === sentFrom) {
                if (typeof result === "string") setProblem(result);
                await open(sentFrom);
              }
              return result;
            }}
            onOpenTask={(id) => void open(id)}
            onClose={() => setSelected(null)} />}
    >
      {ai === null ? null : locked || view === "設定" ? (
        <Settings settings={ai} onConfigure={configureAi} accounts={inbox.accounts} autonomy={inbox.autonomy} onInbox={sendInbox} onAccount={(command) => api.account(command)} />
      ) : view === "提案" ? (
        <Proposals inbox={inbox} openTasks={cards.filter((card) => card.status === "やること")} onCommand={(command) => void sendInbox(command)} onOpenTask={(id) => void open(id)} />
      ) : view === "承認" ? (
        <Approvals writes={inbox.writes} onCommand={(command) => void sendInbox(command)} />
      ) : view === "見通し" ? (
        <Horizon cards={cards} selectedId={selected?.id ?? null} onOpen={(id) => void open(id)} onAdd={() => setAdding(true)} onSetPriority={(id, level) => void setPriority(id, level)} onHurry={(id, level) => void hurry(id, level)} />
      ) : view === "カンバン" ? (
        <Kanban
          cards={cards}
          selectedId={selected?.id ?? null}
          onOpen={(id) => void open(id)}
          onAdd={() => setAdding(true)}
          previews={recurring.previews}
          onCreateNow={(id) =>
            void sendRecurring({ _tag: "CreateRecurringNow", id }).then((result) => {
              if (typeof result === "string") setProblem(result);
            })
          }
        />
      ) : view === "定期" ? (
        <Recurring screen={recurring} send={sendRecurring} />
      ) : (
        <p className="ui-empty">「{view}」はまだ作っていません</p>
      )}
      <AddTaskDialog open={adding} onClose={() => setAdding(false)} onSubmit={(input) => void add(input)} />
    </AppShell>
  );
}
