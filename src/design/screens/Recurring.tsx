import { AppShell, ScreenHead, type View } from "../AppShell.js";
import { Button, Icon, Menu, OpenDialog, Pill } from "../components.js";

/** 定期の Task の決まり（specs/recurring-task.spec.ts）。次の回は、決まり方と最後に作った回から出す */
export type RuleView = { title: string; rule: string; detail: string; next: string; status: "使っている" | "止めている"; made: number };

const RULES: RuleView[] = [
  { title: "経費の領収書をまとめる", rule: "毎月 5 日", detail: "3 日前に作る・期日は予定日の 3 日後", next: "次は 12 月 2 日に「12 月分」を作る", status: "使っている", made: 3 },
  { title: "請求書を送る", rule: "毎月 1 日", detail: "当日に作る・期日は予定日の 5 日後", next: "12 月 1 日に「12 月分」を作った。次は 1 月 1 日", status: "使っている", made: 12 },
  { title: "年末調整の書類を出す", rule: "毎年 11 月 20 日", detail: "7 日前に作る・期日は予定日の 10 日後", next: "次は来年 11 月 13 日に「2027 年分」を作る", status: "使っている", made: 1 },
  { title: "週報を書く", rule: "毎週金曜日", detail: "当日に作る・期日なし", next: "止めている（11 月 21 日の週まで作った）", status: "止めている", made: 8 },
];

/**
 * 定期の Task。決まりの一覧で、次にいつ何ができるかを見せる。
 * 決まりの文だけを並べない理由: 「毎月 5 日・3 日前」からは、次の回がいつかを頭で数えないと分からないため。
 */
export function Recurring(props: { rules?: RuleView[]; onNavigate?: (view: View) => void }) {
  const rules = props.rules ?? RULES;
  return (
    <AppShell current="定期" {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}>
      <ScreenHead
        title="定期の Task"
        subtitle="決まった時期に、決まった手順つきの Task を作ります"
        actions={
          rules.length > 0 && (
            <Button tone="primary">
              <Icon name="plus" size={14} />
              定期の Task を足す
            </Button>
          )
        }
      />
      {rules.length === 0 ? (
        <div className="ui-empty">
          <p className="ui-list-title">定期の Task はまだありません</p>
          <p className="ui-sub">毎月の請求書のように、どこからも知らせが来ない決まった仕事を足しておくと、時期が来たら手順つきで Task を作ります。Task の詳細から「定期の Task にする」でも作れます</p>
          <Button tone="primary" className="ui-self-start">
            <Icon name="plus" size={14} />
            定期の Task を足す
          </Button>
        </div>
      ) : (
        <ul className="ui-list ui-list--recurring">
          {rules.map((rule) => (
            <li key={rule.title} className={`ui-list-item${rule.status === "止めている" ? " ui-list-item--off" : ""}`}>
              <span className="ui-recurring-rule ui-num">{rule.rule}</span>
              <div className="ui-stack-4">
                <p className="ui-row">
                  <span className="ui-list-title">{rule.title}</span>
                  {rule.status === "止めている" && <Pill tone="outline">止めている</Pill>}
                </p>
                <p className="ui-sub">{rule.detail}</p>
                <p className={rule.status === "使っている" ? "ui-recurring-next ui-num" : "ui-sub"}>{rule.next}</p>
              </div>
              <div className="ui-row ui-row--end">
                <Button size="sm" tone="quiet">
                  直す
                </Button>
                <Menu
                  label={`${rule.title}の操作`}
                  items={[{ label: rule.status === "使っている" ? "止める" : "また使う" }, { label: "消す", tone: "danger" }]}
                  note={`これまでに作った Task ${rule.made} 件は、消しても残ります`}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </AppShell>
  );
}

export type RecurringMode = "足す" | "タイトルが空" | "直す" | "また使う" | "消す";

const RULE_TYPES = ["毎日", "毎週", "毎月", "毎年"] as const;

export function RecurringDialog({ mode }: { mode: RecurringMode }) {
  return (
    <>
      <Recurring />
      {mode === "また使う" ? <ResumeDialog /> : mode === "消す" ? <RemoveDialog /> : <RuleForm mode={mode} />}
    </>
  );
}

/**
 * 決まりのフォーム。直近の回が過ぎていたら、作るか見送るかを既定なしで選ばせる。
 * 既定を置かない理由: 作れば Task が増え、見送ればその回はもう作らないので、どちらも知らないうちに決まると困るため。
 */
function RuleForm({ mode }: { mode: "足す" | "タイトルが空" | "直す" }) {
  const editing = mode === "直す";
  const emptyTitle = mode === "タイトルが空";
  return (
    <OpenDialog
      title={editing ? "決まりを直す" : "定期の Task を足す"}
      wide
      footer={
        <div className="ui-row ui-row--end">
          <Button tone="quiet">やめる</Button>
          <Button tone="primary">{editing ? "決まりを直す" : "定期の Task を足す"}</Button>
        </div>
      }
    >
      <div className="ui-field">
        <label htmlFor="ui-rule-title">タイトル</label>
        <input id="ui-rule-title" className="ui-input" data-autofocus defaultValue={emptyTitle ? "" : "経費の領収書をまとめる"} aria-invalid={emptyTitle} aria-describedby="ui-rule-title-help" />
        {emptyTitle ? (
          <p id="ui-rule-title-help" className="ui-field-error" role="alert">
            <Icon name="warn" size={14} />
            タイトルを入れてください。作る Task の名前になります
          </p>
        ) : (
          <p id="ui-rule-title-help" className="ui-sub">
            作る Task の名前。回（12 月分など）は自動で付きます
          </p>
        )}
      </div>
      <div className="ui-field">
        <label htmlFor="ui-rule-note">メモ</label>
        <textarea id="ui-rule-note" className="ui-textarea" defaultValue="レシートは財布と Gmail の「レシート」ラベルにある" />
      </div>

      <fieldset className="ui-field">
        <legend className="ui-field-legend">いつ作るか</legend>
        <div className="ui-segmented ui-segmented--4" role="group" aria-label="決まり方">
          {RULE_TYPES.map((type) => (
            <button key={type} type="button" aria-pressed={type === "毎月"}>
              {type}
            </button>
          ))}
        </div>
        <div className="ui-sentence">
          毎月
          <input className="ui-input ui-input--num ui-num" defaultValue={editing ? 30 : 5} aria-label="日" />日
          <span className="ui-sub">その月にない日は月末</span>
        </div>
        <div className="ui-sentence">
          予定日の
          <input className="ui-input ui-input--num ui-num" defaultValue={3} aria-label="前倒しの日数" />
          日前に作る
          <span className="ui-sub">毎月なら 27 日前まで</span>
        </div>
        <div className="ui-sentence">
          期日は
          <label className="ui-radio">
            <input type="radio" name="ui-due" />
            なし
          </label>
          <label className="ui-radio">
            <input type="radio" name="ui-due" defaultChecked />
            予定日の
          </label>
          <input className="ui-input ui-input--num ui-num" defaultValue={3} aria-label="期日の日数" />
          日後
        </div>
      </fieldset>

      <fieldset className="ui-field">
        <legend className="ui-field-legend">計画のひな形</legend>
        <ol className="ui-template">
          <li>
            <span className="ui-template-n ui-num">1</span>
            財布と Gmail からレシートを集める
            <Pill tone="outline">自分でやる</Pill>
          </li>
          <li>
            <span className="ui-template-n ui-num">2</span>
            経費精算に申請する
            <Pill tone="outline">自分でやる・済んだら終える</Pill>
          </li>
        </ol>
        <Button size="sm" tone="quiet" className="ui-self-start">
          <Icon name="plus" size={14} />
          項目を足す
        </Button>
      </fieldset>

      <div className="ui-preview">
        <p className="ui-preview-label">次の回</p>
        <p className="ui-num">
          {editing ? "12 月 27 日に「経費の領収書をまとめる（12 月分）」を作る。期日は 1 月 2 日" : "12 月 2 日に「経費の領収書をまとめる（12 月分）」を作る。期日は 12 月 8 日"}
        </p>
      </div>

      {!emptyTitle && (
        <fieldset className="ui-notice ui-notice--stack">
          <legend className="ui-list-title ui-notice-legend">
            {editing ? "日を変えたので、11 月 30 日の回が過ぎた扱いになります" : "11 月 5 日の回（作る日 11 月 2 日）は、もう過ぎています"}
          </legend>
          {editing && <p className="ui-sub">11 月分は、11 月 2 日にもう作っています</p>}
          <div className="ui-row">
            <label className="ui-radio">
              <input type="radio" name="ui-latest" required />
              {editing ? "今作る（11 月分の 2 つ目ができる）" : "今作る（11 月分）"}
            </label>
            <label className="ui-radio">
              <input type="radio" name="ui-latest" required />
              {editing ? "見送る（次は 12 月分）" : "見送る（12 月分から作る）"}
            </label>
          </div>
        </fieldset>
      )}
    </OpenDialog>
  );
}

function ResumeDialog() {
  return (
    <OpenDialog
      title="「週報を書く」をまた使いますか？"
      footer={
        <div className="ui-row ui-row--end">
          <Button tone="quiet">やめる</Button>
          <Button tone="primary">また使う</Button>
        </div>
      }
    >
      <p>止めていた間の回（11 月 28 日の週まで）は、まとめて作りません。</p>
      <fieldset className="ui-notice ui-notice--stack">
        <legend className="ui-list-title ui-notice-legend">直近の 11 月 28 日の週は、作る日をもう過ぎています</legend>
        <div className="ui-row">
          <label className="ui-radio">
            <input type="radio" name="ui-resume" required />
            今作る
          </label>
          <label className="ui-radio">
            <input type="radio" name="ui-resume" required />
            見送る（次は 12 月 5 日の週）
          </label>
        </div>
      </fieldset>
    </OpenDialog>
  );
}

function RemoveDialog() {
  return (
    <OpenDialog
      title="「経費の領収書をまとめる」の決まりを消しますか？"
      footer={
        <div className="ui-row ui-row--end">
          <Button tone="quiet">代わりに止める</Button>
          <Button autoFocus>消さない</Button>
          <Button tone="danger">消す</Button>
        </div>
      }
    >
      <p>消すと戻せません。これまでに作った Task 3 件は残ります。</p>
      <p className="ui-sub">しばらく作らないだけなら、止めておけば、あとでまた使えます。</p>
    </OpenDialog>
  );
}
