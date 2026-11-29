import type { ReactNode } from "react";
import { Box, Button, DialogOver, HowTag, Mark } from "../parts.js";
import { Settings } from "./Settings.js";

/** 定期の Task の決まりの、足す・直す・また使う・消す（specs/recurring-task.spec.ts） */
export type RecurringMode = "足す" | "タイトルが空" | "直す" | "また使う" | "消す";

const RULE_TYPES = ["毎日", "毎週", "毎月", "毎年"] as const;

export function RecurringDialog({ mode }: { mode: RecurringMode }) {
  const behind = <Settings annotate={false} />;
  if (mode === "また使う") return <ResumeDialog behind={behind} />;
  if (mode === "消す") return <RemoveDialog behind={behind} />;
  return <RuleForm behind={behind} mode={mode} />;
}

function RuleForm({ behind, mode }: { behind: ReactNode; mode: "足す" | "タイトルが空" | "直す" }) {
  const editing = mode === "直す";
  const emptyTitle = mode === "タイトルが空";
  const day = editing ? 30 : 5;
  return (
    <DialogOver behind={behind} title={editing ? "定期の Task の決まりを直す" : "定期の Task を足す"} wide>
      <label className="wf-field">
        <span>タイトル（作る Task の名前。回は自動で付く）</span>
        <input defaultValue={emptyTitle ? "" : "経費の領収書をまとめる"} aria-invalid={emptyTitle} />
        {emptyTitle && (
          <span className="wf-error-text" role="alert">
            ⚠ タイトルを入れてください。作る Task の名前になります <Mark n={6} />
          </span>
        )}
      </label>
      <label className="wf-field">
        <span>メモ（作る Task の状況に載せる）</span>
        <textarea defaultValue="レシートは財布と Gmail の「レシート」ラベルにある" rows={2} />
      </label>

      <fieldset className="wf-field">
        <legend className="wf-task-top">
          いつ作るか <Mark n={1} />
        </legend>
        <span className="wf-segmented" role="radiogroup" aria-label="決まり方">
          {RULE_TYPES.map((type) => (
            <label key={type}>
              <input type="radio" name="wf-rule-type" defaultChecked={type === "毎月"} />
              {type}
            </label>
          ))}
        </span>
        <span className="wf-inline-fields">
          毎月 <input defaultValue={day} aria-label="日" /> 日 <span className="wf-task-reason">（その月にない日は月末）</span>
        </span>
        <span className="wf-inline-fields">
          予定日の <input defaultValue={3} aria-label="前倒しの日数" /> 日前に作る <span className="wf-task-reason">（毎月なら 27 日前まで）</span> <Mark n={2} />
        </span>
        <span className="wf-inline-fields">
          期日:
          <label>
            <input type="radio" name="wf-due" /> なし
          </label>
          <label>
            <input type="radio" name="wf-due" defaultChecked /> 予定日の <input defaultValue={3} aria-label="期日の日数" /> 日後
          </label>
          <Mark n={3} />
        </span>
      </fieldset>

      <section className="wf-field" aria-label="計画のひな形">
        <span>計画のひな形（作る Task の計画になる）</span>
        <ul className="wf-stack" style={{ gap: 4 }}>
          <li className="wf-task-top">
            <HowTag how="human" /> 財布と Gmail からレシートを集める
          </li>
          <li className="wf-task-top">
            <HowTag how="human" /> 経費精算に申請する（済んだら Task を終える）
          </li>
        </ul>
        <span className="wf-button-row">
          <Button tone="quiet">項目を足す</Button>
        </span>
      </section>

      <Box kind="quiet">
        <span className="wf-task-top">
          <strong>次の回</strong> <Mark n={4} />
        </span>
        <p className="wf-task-reason">
          {editing
            ? "12 月 30 日の回を、12 月 27 日に「経費の領収書をまとめる（12 月分）」として作る。期日は 1 月 2 日"
            : "12 月 5 日の回を、12 月 2 日に「経費の領収書をまとめる（12 月分）」として作る。期日は 12 月 8 日"}
        </p>
      </Box>

      {!emptyTitle && (
        <Box kind="mine">
          <span className="wf-task-top">
            <strong>
              {editing ? "日を変えたので、11 月 30 日の回（作る日 11 月 27 日）が過ぎた扱いになります" : "11 月 5 日の回（作る日 11 月 2 日）は、もう過ぎています"}
            </strong>
            <Mark n={5} />
          </span>
          {editing && <p className="wf-task-reason">11 月分は、11 月 2 日にもう作っています</p>}
          <fieldset className="wf-inline-fields">
            <legend className="wf-sub">どちらか選んでください</legend>
            <label>
              <input type="radio" name="wf-latest" /> {editing ? "今作る（11 月分の 2 つ目ができる）" : "今作る（11 月分）"}
            </label>
            <label>
              <input type="radio" name="wf-latest" /> {editing ? "見送る（次は 12 月分）" : "見送る（12 月分から作る）"}
            </label>
          </fieldset>
        </Box>
      )}

      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button tone="primary">{editing ? "決まりを直す" : "定期の Task を足す"}</Button>
      </div>
    </DialogOver>
  );
}

function ResumeDialog({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="「週報を書く」をまた使いますか？">
      <p className="wf-task-top">
        止めていた間の回（11 月 28 日の週まで）はまとめて作りません <Mark n={7} />
      </p>
      <Box kind="mine">
        <strong>直近の 11 月 28 日の週（作る日 11 月 28 日）は、もう過ぎています</strong>
        <fieldset className="wf-inline-fields">
          <legend className="wf-sub">どちらか選んでください</legend>
          <label>
            <input type="radio" name="wf-resume" /> 今作る
          </label>
          <label>
            <input type="radio" name="wf-resume" /> 見送る（次は 12 月 5 日の週）
          </label>
        </fieldset>
      </Box>
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button tone="primary">また使う</Button>
      </div>
    </DialogOver>
  );
}

function RemoveDialog({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="「経費の領収書をまとめる」の決まりを消しますか？">
      <p className="wf-task-top">
        消すと戻せません。これまでに作った Task 3 件は残ります <Mark n={8} />
      </p>
      <p className="wf-task-reason">しばらく作らないだけなら、止めておけば、あとでまた使えます</p>
      <div className="wf-dialog-actions">
        <Button autoFocus>消さない</Button>
        <Button>代わりに止める</Button>
        <Button tone="danger">消す</Button>
      </div>
    </DialogOver>
  );
}

export const RECURRING_DIALOG_NOTES = [
  { n: 1, text: "決まり方で、下の欄を変える（毎週は曜日、毎月は日、毎年は月と日、毎日は欄なし）。cron の文字列は見せない" },
  { n: 2, text: "前倒しの上限は決まり方で変わる（毎週 6・毎月 27・毎年 364 日）ので、欄の横に今の上限を出す" },
  { n: 3, text: "期日は予定日から数える（作った日からではない）。前倒しを変えても期日は動かない" },
  { n: 4, text: "決まりの文を、次にいつ・どんな名前の Task ができるかに直して見せる。欄を変えるたびに変わる" },
  { n: 5, text: "直近の回が過ぎているときは、既定を置かずに選ばせる。作れば Task が増え、見送ればその回はもう作らないので、どちらも知らないうちに決まると困る" },
  { n: 6, text: "入力の誤りは欄の下に出し、ほかの欄の入力は残す。保存のボタンは止めずに、押したら足りない欄を知らせる" },
  { n: 7, text: "止めていた間の回はまとめて作らず、直近の回だけを、足すときと同じく作るか見送るかを選ぶ" },
  { n: 8, text: "消すと戻せないので確かめる。しばらく作らないだけの人のために「代わりに止める」を並べる。初めのフォーカスは「消さない」" },
];

export const RECURRING_DIALOG_QUESTIONS = [
  "ひな形に「書き込む（承認）」の項目（請求書のメールを送る など）を入れるとき、文面はどこで書くか？（毎回 AI が下書きするか、ひな形に持つか）",
  "Task から定期の Task にするとき（AI の下書きを確かめる）も、このダイアログを使うか？ それとも Task の詳細の中で確かめるか？",
];
