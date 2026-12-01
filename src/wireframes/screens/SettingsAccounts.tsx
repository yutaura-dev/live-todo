import type { ReactNode } from "react";
import { Box, Button, DialogOver, Mark, SourceMarks, Steps } from "../parts.js";
import { Settings } from "./Settings.js";

type Connectable = "github" | "slack" | "outlook";

/** アカウントの足す・範囲を変える・外す（specs/account.spec.ts）。どの段の、どの状態を描くか */
export type AccountFlow =
  | { kind: "足す"; step: "選ぶ"; selected?: string }
  | { kind: "足す"; step: "つなぐ"; source: Connectable; check?: "確かめている" | "通らない" | "保存できない" }
  | { kind: "つなぎ直す"; source: "github" }
  | { kind: "足す"; step: "範囲と名前"; source?: "github" | "slack" }
  | { kind: "足す"; step: "同じアカウント"; which: "外した" | "足している" }
  | { kind: "範囲を変える"; source: "github" | "outlook" }
  | { kind: "範囲を変える"; source: "slack"; canvas: "外す" | "足す" }
  | { kind: "外す" };

const ADD_STEPS = ["種類を選ぶ", "つなぐ", "範囲と名前"];

/** Source ごとのつなぎ方。何を用意すればよいかを、選ぶ前に分かるように 1 行で出す */
const SOURCES = [
  { source: "github", name: "GitHub", how: "GitHub で作ったトークンを貼り付ける" },
  { source: "slack", name: "Slack", how: "アプリが開くログイン画面でログインする" },
  { source: "gmail", name: "Gmail・Google Calendar", how: "ブラウザで Google にサインインする" },
  { source: "outlook", name: "Outlook・Teams", how: "表示されたコードを Microsoft のページに入れてサインインする（Entra ID に登録したアプリが要る）" },
  { source: "notion", name: "Notion", how: "アプリが開くログイン画面でログインする" },
];

export function AccountDialog({ flow }: { flow: AccountFlow }) {
  const behind = <Settings annotate={false} />;
  if (flow.kind === "外す") return <RemoveDialog behind={behind} />;
  if (flow.kind === "つなぎ直す") return <ReconnectGitHub behind={behind} />;
  if (flow.kind === "範囲を変える") {
    if (flow.source === "slack") return <SlackScope behind={behind} canvas={flow.canvas} />;
    return flow.source === "github" ? <NarrowScope behind={behind} /> : <WidenScope behind={behind} />;
  }
  if (flow.step === "選ぶ") return <ChooseSource behind={behind} {...(flow.selected ? { selected: flow.selected } : {})} />;
  if (flow.step === "つなぐ") {
    if (flow.source === "github") return <ConnectGitHub behind={behind} {...(flow.check === "通らない" || flow.check === "保存できない" ? { check: flow.check } : {})} />;
    if (flow.source === "slack") return <ConnectSlack behind={behind} />;
    return <ConnectMicrosoft behind={behind} />;
  }
  if (flow.step === "範囲と名前") return flow.source === "slack" ? <SlackScopeAndName behind={behind} /> : <ScopeAndName behind={behind} />;
  return <SameAccount behind={behind} which={flow.which} />;
}

function ChooseSource({ behind, selected }: { behind: ReactNode; selected?: string }) {
  return (
    <DialogOver behind={behind} title="アカウントを足す" wide>
      <span className="wf-task-top">
        <Steps steps={ADD_STEPS} current={0} />
        <Mark n={1} />
      </span>
      <fieldset className="wf-choices">
        <legend className="wf-sub">どのツールのアカウントか</legend>
        {SOURCES.map((source) => (
          <label key={source.source} className="wf-choice">
            <input type="radio" name="wf-add-source" defaultChecked={source.source === selected} />
            <SourceMarks sources={[source.source]} />
            <span>
              <strong>{source.name}</strong>
              <br />
              <span className="wf-task-reason">{source.how}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {selected === undefined && (
        <span className="wf-task-top">
          <span className="wf-sub">つなぎ方を先に見せ、何を用意すればよいかを選ぶ前に分かるようにする</span>
          <Mark n={2} />
        </span>
      )}
      {selected === "slack" && (
        <Box kind="mine">
          <span className="wf-task-top">
            <strong>会社のワークスペースなら、管理者に確かめてから使ってください</strong>
            <Mark n={3} />
          </span>
          <p className="wf-task-reason">ブラウザのセッションで、公開されていない API（To-do・あとで）を読みます。私用のワークスペースなら、そのまま使えます</p>
        </Box>
      )}
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button tone="primary" disabled={selected === undefined}>
          次へ
        </Button>
      </div>
    </DialogOver>
  );
}

/** トークンを入れる欄。値は main に渡してキーチェーンで暗号化して保存し、画面には二度と出さない */
function TokenField({ invalid }: { invalid: boolean }) {
  return (
    <label className="wf-field">
      <span className="wf-task-top">
        トークン（Personal access token） <Mark n={4} />
      </span>
      <span className="wf-inline-fields">
        <input type="password" defaultValue="github_pat_11AB…" aria-invalid={invalid} style={{ inlineSize: 360 }} />
        <Button tone="quiet">表示する</Button>
      </span>
      <span className="wf-task-reason">要る権限（読むだけ）: Pull requests・Issues・Checks・Commit statuses・Metadata。fine-grained でも classic でも使えます</span>
    </label>
  );
}

function ConnectGitHub({ behind, check }: { behind: ReactNode; check?: "通らない" | "保存できない" }) {
  return (
    <DialogOver behind={behind} title="GitHub のアカウントを足す" wide>
      <Steps steps={ADD_STEPS} current={1} />
      <TokenField invalid={check === "通らない"} />
      <span className="wf-button-row">
        <Button>GitHub でトークンを作る ↗</Button>
      </span>
      <Box kind="quiet">
        <p className="wf-task-reason">トークンは、この Mac のキーチェーンで暗号化して保存します。保存したあとは画面に出しません。外すと消します</p>
      </Box>
      {check === "通らない" && (
        <p role="alert">
          <span className="wf-error-text">⚠ トークンが通りません（期限が切れているか、貼り付け間違い）</span>
          <br />
          <span className="wf-task-reason">GitHub でトークンを確かめて、貼り付け直してください。トークンはまだ保存していません</span>
        </p>
      )}
      {check === "保存できない" && (
        <p role="alert">
          <span className="wf-error-text">⚠ この Mac のキーチェーンが使えないため、トークンを保存できません</span>
          <br />
          <span className="wf-task-reason">平文では保存しません。キーチェーンにアクセスできるようにしてから、もう一度試してください</span>
        </p>
      )}
      <div className="wf-dialog-actions">
        <Button tone="quiet">戻る</Button>
        <Button tone="primary">{check ? "もう一度確かめる" : "確かめて次へ"}</Button>
      </div>
    </DialogOver>
  );
}

function ReconnectGitHub({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="会社の GitHub をつなぎ直す" wide>
      <Box kind="mine">
        <span className="wf-task-top">
          <strong>保存していたトークンが通らなくなりました（トークンが切れた）</strong>
          <Mark n={11} />
        </span>
        <p className="wf-task-reason">新しいトークンを貼り付けると、前のトークンと置き換えます。取り込み・見張りは、止めたところの続きから始めます</p>
      </Box>
      <TokenField invalid={false} />
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button tone="primary">確かめて置き換える</Button>
      </div>
    </DialogOver>
  );
}

function ConnectSlack({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="Slack のアカウントを足す" wide>
      <Steps steps={ADD_STEPS} current={1} />
      <Box kind="waiting">
        <span className="wf-task-top">
          <strong>Slack のログイン画面を別の窓で開きました</strong>
          <Mark n={5} />
        </span>
        <p className="wf-task-reason">ログインが済むと、自動で次へ進みます。Google でのログインは使えないので、メールアドレスと確認コードでログインしてください</p>
        <p className="wf-sub">ログインを待っています…</p>
      </Box>
      <p className="wf-task-reason">このアプリ専用のログインになり、ふだんのブラウザのログインには影響しません</p>
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button>ログイン画面をもう一度開く</Button>
      </div>
    </DialogOver>
  );
}

function ConnectMicrosoft({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="Outlook・Teams のアカウントを足す" wide>
      <Steps steps={ADD_STEPS} current={1} />
      <div className="wf-inline-fields">
        <label className="wf-field">
          <span>client ID</span>
          <input defaultValue="3f2c…a91e" style={{ inlineSize: 200 }} />
        </label>
        <label className="wf-field">
          <span>テナント ID</span>
          <input defaultValue="acme.onmicrosoft.com" style={{ inlineSize: 240 }} />
        </label>
      </div>
      <p className="wf-task-reason">Entra ID に登録したアプリの ID です（手順: docs/setup/microsoft.md）</p>
      <Box kind="waiting">
        <span className="wf-task-top">
          <strong>Microsoft のページで、このコードを入れてください</strong>
          <Mark n={5} />
        </span>
        <span className="wf-task-top">
          <span className="wf-code">WDJB-MJHT</span>
          <Button>コードを写す</Button>
          <Button>ページを開く</Button>
        </span>
        <p className="wf-task-reason">microsoft.com/devicelogin・あと 14 分使えます。サインインが済むと、自動で次へ進みます</p>
        <p className="wf-sub">サインインを待っています…</p>
      </Box>
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
      </div>
    </DialogOver>
  );
}

function ScopeAndName({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="GitHub のアカウントを足す" wide>
      <Steps steps={ADD_STEPS} current={2} />
      <p>
        <span aria-hidden="true">✓ </span>yutaura@github.com としてつながりました
      </p>
      <label className="wf-field">
        <span className="wf-task-top">
          画面に出す名前 <Mark n={6} />
        </span>
        <input defaultValue="GitHub（yutaura）" />
      </label>
      <fieldset className="wf-choices">
        <legend className="wf-sub">取り込む範囲</legend>
        <label className="wf-choice">
          <input type="radio" name="wf-scope" />
          <span />
          <span>自分が関わる PR・issue すべて</span>
        </label>
        <label className="wf-choice">
          <input type="radio" name="wf-scope" defaultChecked />
          <span />
          <span>
            選んだ組織・リポジトリだけ
            <br />
            <span className="wf-inline-fields">
              <input defaultValue="acme/*" style={{ inlineSize: 200 }} aria-label="リポジトリの形" />
              <span className="wf-task-reason">当てはまるリポジトリ 14（acme/api・acme/web・acme/infra ほか）</span>
            </span>
          </span>
        </label>
      </fieldset>
      <p className="wf-task-reason">初めは、今開いているもの（開いている PR・レビュー依頼）だけを取り込みます。過去のものはまとめて取り込みません</p>
      <div className="wf-dialog-actions">
        <Button tone="quiet">戻る</Button>
        <Button tone="primary">足して取り込み始める</Button>
      </div>
    </DialogOver>
  );
}

/** Slack で取り込むもの。To-do・Saved とメンション・DM・返信はいつも取り込み、canvas（huddle の議事録を含む）だけを選べる */
function SlackStreams({ canvas, name }: { canvas: boolean; name: string }) {
  return (
    <fieldset className="wf-choices">
      <legend className="wf-sub">取り込むもの</legend>
      <label className="wf-choice">
        <input type="checkbox" defaultChecked disabled />
        <span />
        <span>
          To-do・Saved（自分で残したメッセージ）と、メンション・DM・返信
          <br />
          <span className="wf-task-reason">いつも取り込みます</span>
        </span>
      </label>
      <label className="wf-choice">
        <input type="checkbox" name={name} defaultChecked={canvas} />
        <span />
        <span>
          <span className="wf-task-top">
            自分が入っている会話に共有された canvas（huddle の議事録を含む）
            <Mark n={12} />
          </span>
          <span className="wf-task-reason">To-do の手がかりになりますが、ワークスペースによっては取れません（Enterprise Grid など）</span>
        </span>
      </label>
    </fieldset>
  );
}

function SlackScopeAndName({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="Slack のアカウントを足す" wide>
      <Steps steps={ADD_STEPS} current={2} />
      <p>
        <span aria-hidden="true">✓ </span>acme.enterprise.slack.com に yutaura としてつながりました
      </p>
      <label className="wf-field">
        <span>画面に出す名前</span>
        <input defaultValue="Slack（acme）" />
      </label>
      <SlackStreams canvas name="wf-add-canvas" />
      <p className="wf-task-reason">初めは、直近 3 日に動いたものだけを取り込みます。過去のものはまとめて取り込みません</p>
      <div className="wf-dialog-actions">
        <Button tone="quiet">戻る</Button>
        <Button tone="primary">足して取り込み始める</Button>
      </div>
    </DialogOver>
  );
}

function SlackScope({ behind, canvas }: { behind: ReactNode; canvas: "外す" | "足す" }) {
  return (
    <DialogOver behind={behind} title="会社の Slack の取り込む範囲" wide>
      <SlackStreams canvas={canvas === "足す"} name="wf-scope-canvas" />
      {canvas === "外す" ? (
        <Box kind="mine">
          <span className="wf-task-top">
            <strong>canvas の事実 12 件を、範囲の外として消します</strong>
            <Mark n={13} />
          </span>
          <p className="wf-task-reason">canvas の取り込みをやめます。それを事実に持つ Task 3 件は残ります（その事実だけが外れます）。canvas を戻すと、直近 3 日に更新されたものから取り込み直します</p>
        </Box>
      ) : (
        <p className="wf-task-reason">
          <span className="wf-task-top">
            canvas の取り込みを始めます。初めは、直近 3 日に更新されたものだけを取り込みます
            <Mark n={14} />
          </span>
        </p>
      )}
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button tone={canvas === "外す" ? "danger" : "primary"}>{canvas === "外す" ? "範囲を狭める" : "範囲を変える"}</Button>
      </div>
    </DialogOver>
  );
}

function SameAccount({ behind, which }: { behind: ReactNode; which: "外した" | "足している" }) {
  if (which === "外した")
    return (
      <DialogOver behind={behind} title="前に外したアカウントです" wide>
        <Steps steps={ADD_STEPS} current={1} />
        <Box kind="mine">
          <span className="wf-task-top">
            <SourceMarks sources={["notion"]} />
            <strong>会社の Notion（acme）</strong>
            <Mark n={7} />
          </span>
          <p className="wf-task-reason">11 月 20 日に外したアカウントと同じです。戻すと、前の事実・Task・見張りの記録を引き継いで、外した時点の続きから取り込みます</p>
        </Box>
        <div className="wf-dialog-actions">
          <Button tone="quiet">やめる</Button>
          <Button tone="primary">戻して取り込み始める</Button>
        </div>
      </DialogOver>
    );
  return (
    <DialogOver behind={behind} title="もう足しているアカウントです" wide>
      <Steps steps={ADD_STEPS} current={1} />
      <Box>
        <span className="wf-task-top">
          <SourceMarks sources={["github"]} />
          <strong>会社の GitHub（yutaura@github.com）</strong>
          <Mark n={7} />
        </span>
        <p className="wf-task-reason">同じアカウントは 1 つだけ足せます。取り込むリポジトリを増やしたいなら、そのアカウントの範囲を変えてください</p>
      </Box>
      <div className="wf-dialog-actions">
        <Button tone="quiet">閉じる</Button>
        <Button tone="primary">会社の GitHub の範囲を変える</Button>
      </div>
    </DialogOver>
  );
}

function NarrowScope({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="会社の GitHub の取り込む範囲" wide>
      <label className="wf-field">
        <span>リポジトリの形（1 行に 1 つ）</span>
        <textarea defaultValue={"acme/api\nacme/web"} rows={2} />
      </label>
      <p className="wf-task-reason">今: acme/*（14 リポジトリ） → 変えたあと: 2 リポジトリ</p>
      <Box kind="mine">
        <span className="wf-task-top">
          <strong>範囲から外れる 12 リポジトリの事実 37 件を、範囲の外として消します</strong>
          <Mark n={8} />
        </span>
        <p className="wf-task-reason">それを事実に持つ Task 5 件は残ります（その事実だけが外れます）。範囲を戻すと、開いているものだけを取り込み直します</p>
      </Box>
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button tone="danger">範囲を狭める</Button>
      </div>
    </DialogOver>
  );
}

function WidenScope({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="会社の Outlook の取り込む範囲" wide>
      <fieldset className="wf-choices">
        <legend className="wf-sub">取り込むもの</legend>
        {[
          { name: "メール（受信トレイ・フラグ付き）", checked: true },
          { name: "Teams のチャット・メンション", checked: true },
          { name: "予定表（新しく足す）", checked: true },
        ].map((item) => (
          <label key={item.name} className="wf-choice">
            <input type="checkbox" defaultChecked={item.checked} />
            <span />
            <span>{item.name}</span>
          </label>
        ))}
      </fieldset>
      <Box kind="mine">
        <span className="wf-task-top">
          <strong>予定表を読むには権限を増やすので、Microsoft にサインインし直します</strong>
          <Mark n={9} />
        </span>
        <p className="wf-task-reason">サインインし直すまで、このアカウントの取り込み・見張りを止めます。済んだら、新しい範囲の開いているものから取り込み直します</p>
      </Box>
      <div className="wf-dialog-actions">
        <Button tone="quiet">やめる</Button>
        <Button tone="primary">範囲を変えてサインインし直す</Button>
      </div>
    </DialogOver>
  );
}

function RemoveDialog({ behind }: { behind: ReactNode }) {
  return (
    <DialogOver behind={behind} title="会社の Slack を外しますか？">
      <span className="wf-task-top">
        <SourceMarks sources={["slack"]} />
        <span className="wf-sub">acme.slack.com</span>
        <Mark n={10} />
      </span>
      <ul className="wf-stack" style={{ gap: 4 }}>
        <li>・取り込みと見張りをやめます</li>
        <li>・承認待ちの返信 1 件を取りやめます</li>
        <li>・このアカウントのセッションを消します。また使うには、つなぎ直しが要ります</li>
        <li className="wf-task-reason">・取り込んだ事実 214 件と、それを持つ Task は残ります</li>
      </ul>
      <div className="wf-dialog-actions">
        <Button autoFocus>外さない</Button>
        <Button tone="danger">外す</Button>
      </div>
    </DialogOver>
  );
}

export const ACCOUNT_DIALOG_NOTES = [
  { n: 1, text: "つなぎ方は Source ごとに違うので、種類を先に選ぶ。手順は 3 段で、今どこかを上に出す" },
  { n: 2, text: "種類ごとに、つなぐのに何を用意するか（トークン・ログイン・Entra ID のアプリ）を 1 行で出す。選んでから足りないと分かって戻る手間をなくす" },
  { n: 3, text: "会社の Slack への注意は、選んだときにだけ出す（ADR-0010）。確かめたかは条件にせず、次へは押せる" },
  { n: 4, text: "トークンは貼り付けてもらい、確かめて通ったら次へ進む。キーチェーンで暗号化して保存するのは「足して取り込み始める」のときだけ（通らなければ・途中でやめたら保存しない）。保存したら画面に出さない。.env.local のキー名のためだけに聞いていた「短い名前」は聞かない" },
  { n: 5, text: "ログイン・サインインを待つ間は、済んだら自動で次へ進む。待っている間もやめられ、ログイン画面やページを開き直せる" },
  { n: 6, text: "名前は、つないで分かったアカウントから案を入れておく。初めの取り込みは開いているものだけ、と押す前に知らせる" },
  { n: 7, text: "同じアカウントかは、つないで相手が分かってから決まる。外したアカウントなら戻して続きから取り込み、足しているなら足せないので、そのアカウントの範囲を変える道を出す" },
  { n: 8, text: "範囲を狭めると事実を消すので、消えるもの・残るものを数で先に見せ、ボタンを壊す操作の色にする" },
  { n: 9, text: "権限が増える範囲に広げると、サインインし直しが要る（ADR-0017）。それまで取り込みを止めることを、押す前に知らせる" },
  { n: 10, text: "外すと、トークン・セッションを消し、承認待ちの書き込みも取りやめるので確かめる（戻すにはつなぎ直しが要る）。初めのフォーカスは「外さない」" },
  { n: 11, text: "つなぎ直しは、なぜ通らなくなったかを先に見せ、新しいトークンを貼るだけで済ませる。範囲や名前は聞き直さない" },
  { n: 12, text: "Slack の範囲で選べるのは canvas だけ。To-do・Saved とメンション・DM・返信は Task のもとなので、いつも取り込む（外せないことを、選べない印で見せる）。canvas は取れないワークスペースもあるので、外せるようにする" },
  { n: 13, text: "canvas を外すのは範囲を狭めること（account.spec の changeScope）。取り込んだ canvas の事実を範囲の外として消すので、消える数と、残る Task の数を先に見せ、ボタンを壊す操作の色にする" },
  { n: 14, text: "canvas を足すのは範囲を広げること。権限は増えない（同じセッションで読む）のでつなぎ直しは要らず、canvas の取り込みを初めからやり直す" },
];

export const ACCOUNT_DIALOG_QUESTIONS = [
  "spec では、同じ origin かは「足す」ときに決まるが、Slack・Microsoft はログインが済むまで相手のアカウントが分からない。足すのは、つないだあとに決まる、と spec を直すか？",
  "範囲を狭めて事実を消したとき、それを事実に持つ Task はどうなるか（事実が外れるだけか、事実がなくなった Task として知らせるか）？",
  "外すとき、取り込んだ事実を残すことを確認ダイアログで毎回伝える必要はあるか？（残ることを知らないと、外すのをためらう）",
];
