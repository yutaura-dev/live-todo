import type { ReactNode } from "react";
import { Button, Icon, OpenDialog, SourceMarks, Spinner, Steps } from "../components.js";
import { Settings } from "./Settings.js";

type Connectable = "github" | "slack" | "outlook";

/** アカウントの足す・範囲を変える・外す（specs/account.spec.ts）。どの段の、どの状態を描くか */
export type AccountFlow =
  | { kind: "足す"; step: "選ぶ"; selected?: string }
  | { kind: "足す"; step: "つなぐ"; source: Connectable; check?: "通らない" | "保存できない" }
  | { kind: "つなぎ直す"; source: "github" }
  | { kind: "足す"; step: "範囲と名前" }
  | { kind: "足す"; step: "同じアカウント"; which: "外した" | "足している" }
  | { kind: "範囲を変える"; source: "github" | "outlook" }
  | { kind: "外す" };

const ADD_STEPS = ["種類を選ぶ", "つなぐ", "範囲と名前"];

/** つなぎ方を選ぶ前に見せる（何を用意すればよいかが、選んでから分かって戻る手間をなくす） */
const SOURCES = [
  { source: "github", name: "GitHub", how: "GitHub で作ったトークンを貼り付ける" },
  { source: "slack", name: "Slack", how: "アプリが開くログイン画面でログインする" },
  { source: "gmail", name: "Gmail・Google Calendar", how: "ブラウザで Google にサインインする" },
  { source: "outlook", name: "Outlook・Teams", how: "表示されたコードを Microsoft のページに入れる（Entra ID に登録したアプリが要る）" },
  { source: "notion", name: "Notion", how: "アプリが開くログイン画面でログインする" },
];

export function AccountDialog({ flow }: { flow: AccountFlow }) {
  return (
    <>
      <Settings />
      <Dialog flow={flow} />
    </>
  );
}

function Dialog({ flow }: { flow: AccountFlow }) {
  if (flow.kind === "外す") return <RemoveDialog />;
  if (flow.kind === "つなぎ直す") return <ReconnectGitHub />;
  if (flow.kind === "範囲を変える") return flow.source === "github" ? <NarrowScope /> : <WidenScope />;
  if (flow.step === "選ぶ") return <ChooseSource {...(flow.selected ? { selected: flow.selected } : {})} />;
  if (flow.step === "つなぐ") {
    if (flow.source === "github") return <ConnectGitHub {...(flow.check ? { check: flow.check } : {})} />;
    if (flow.source === "slack") return <ConnectSlack />;
    return <ConnectMicrosoft />;
  }
  if (flow.step === "範囲と名前") return <ScopeAndName />;
  return <SameAccount which={flow.which} />;
}

function Footer({ back = "やめる", next }: { back?: string; next: ReactNode }) {
  return (
    <div className="ui-row ui-row--end">
      <Button tone="quiet">{back}</Button>
      {next}
    </div>
  );
}

function ChooseSource({ selected }: { selected?: string }) {
  return (
    <OpenDialog
      title="アカウントを足す"
      wide
      lead={<Steps steps={ADD_STEPS} current={0} />}
      footer={
        <Footer
          next={
            <Button tone="primary" disabled={selected === undefined}>
              次へ
            </Button>
          }
        />
      }
    >
      <fieldset className="ui-choices">
        <legend className="ui-visually-hidden">どのツールのアカウントか</legend>
        {SOURCES.map((source) => (
          <label key={source.source} className="ui-choice">
            <input type="radio" name="ui-add-source" defaultChecked={source.source === selected} />
            <SourceMarks sources={[source.source]} size={20} />
            <span className="ui-stack-4">
              <span className="ui-list-title">{source.name}</span>
              <span className="ui-sub">{source.how}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {selected === "slack" && (
        <div className="ui-notice ui-notice--stack">
          <p className="ui-list-title">会社のワークスペースなら、管理者に確かめてから使ってください</p>
          <p className="ui-sub">ブラウザのセッションで、公開されていない API（To-do・あとで）を読みます。私用のワークスペースなら、そのまま使えます</p>
        </div>
      )}
    </OpenDialog>
  );
}

/**
 * トークンを入れる欄。確かめて通ったときだけ、main がキーチェーンで暗号化して保存する。
 * 保存したトークンを画面に読み戻さない理由: renderer にトークンを渡さない（ADR-0002）。入れ直すときは置き換えるだけにする。
 */
function TokenField({ invalid }: { invalid: boolean }) {
  return (
    <div className="ui-field">
      <label htmlFor="ui-gh-token">トークン（Personal access token）</label>
      <div className="ui-secret-input">
        <input
          id="ui-gh-token"
          className="ui-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          defaultValue="github_pat_11ABCDEFG0123456789"
          aria-invalid={invalid}
          aria-describedby="ui-gh-token-help"
          data-autofocus
        />
        <Button size="sm" tone="quiet">
          表示する
        </Button>
      </div>
      <p id="ui-gh-token-help" className="ui-sub">
        要る権限（読むだけ）: Pull requests・Issues・Checks・Commit statuses・Metadata。fine-grained でも classic でも使えます
      </p>
    </div>
  );
}

function KeychainNote() {
  return (
    <p className="ui-keychain">
      <Icon name="lock" size={14} />
      トークンは、この Mac のキーチェーンで暗号化して保存します。保存したあとは画面に出さず、外すと消します
    </p>
  );
}

function ConnectGitHub({ check }: { check?: "通らない" | "保存できない" }) {
  return (
    <OpenDialog
      title="GitHub をつなぐ"
      wide
      lead={<Steps steps={ADD_STEPS} current={1} />}
      // 「確かめて保存する」にしない理由: ここでは確かめるだけで、キーチェーンに預けるのは「足して取り込み始める」のとき（途中でやめたら何も残さない）
      footer={<Footer back="戻る" next={<Button tone="primary">{check ? "もう一度確かめる" : "確かめて次へ"}</Button>} />}
    >
      <TokenField invalid={check === "通らない"} />
      <Button size="sm" className="ui-self-start">
        <Icon name="open" size={14} />
        GitHub でトークンを作る
      </Button>
      {check === "通らない" && (
        <div className="ui-inline-problem" role="alert">
          <p className="ui-queue-problem">
            <Icon name="warn" size={14} />
            トークンが通りません（期限が切れているか、貼り付け間違い）
          </p>
          <p className="ui-sub">GitHub でトークンを確かめて、貼り付け直してください。トークンはまだ保存していません</p>
        </div>
      )}
      {check === "保存できない" && (
        <div className="ui-inline-problem" role="alert">
          <p className="ui-queue-problem">
            <Icon name="warn" size={14} />
            この Mac のキーチェーンが使えないため、トークンを保存できません
          </p>
          <p className="ui-sub">平文では保存しません。キーチェーンにアクセスできるようにしてから、もう一度試してください</p>
        </div>
      )}
      <KeychainNote />
    </OpenDialog>
  );
}

/** トークンが切れた・権限が外されたので、入れ直す。範囲や名前は聞き直さない */
function ReconnectGitHub() {
  return (
    <OpenDialog title="会社の GitHub をつなぎ直す" wide footer={<Footer next={<Button tone="primary">確かめて置き換える</Button>} />}>
      <div className="ui-inline-problem">
        <p className="ui-queue-problem">
          <Icon name="warn" size={14} />
          保存していたトークンが通らなくなりました（トークンが切れた）
        </p>
        <p className="ui-sub">新しいトークンを貼り付けると、前のトークンと置き換えます。取り込み・見張りは、止めたところの続きから始めます</p>
      </div>
      <TokenField invalid={false} />
      <KeychainNote />
    </OpenDialog>
  );
}

function ConnectSlack() {
  return (
    <OpenDialog title="Slack にログインする" wide lead={<Steps steps={ADD_STEPS} current={1} />} footer={<Footer next={<Button>ログイン画面をもう一度開く</Button>} />}>
      <div className="ui-await">
        <Spinner label="ログインを待っています" />
        <p>Slack のログイン画面を別の窓で開きました。ログインが済むと、自動で次へ進みます</p>
        <p className="ui-sub">Google でのログインは使えません。メールアドレスと確認コードでログインしてください</p>
      </div>
      <p className="ui-sub">このアプリ専用のログインになり、ふだんのブラウザのログインには影響しません</p>
    </OpenDialog>
  );
}

function ConnectMicrosoft() {
  return (
    <OpenDialog title="Microsoft にサインインする" wide lead={<Steps steps={ADD_STEPS} current={1} />} footer={<Footer next={null} />}>
      <div className="ui-field-row">
        <div className="ui-field">
          <label htmlFor="ui-ms-client">client ID</label>
          <input id="ui-ms-client" className="ui-input ui-num" defaultValue="3f2c8d10-…-a91e" />
        </div>
        <div className="ui-field">
          <label htmlFor="ui-ms-tenant">テナント ID</label>
          <input id="ui-ms-tenant" className="ui-input" defaultValue="acme.onmicrosoft.com" />
        </div>
      </div>
      <p className="ui-sub">Entra ID に登録したアプリの ID です（手順: docs/setup/microsoft.md）</p>
      <div className="ui-await">
        <p className="ui-list-title">Microsoft のページで、このコードを入れてください</p>
        <div className="ui-row">
          <span className="ui-device-code ui-num">WDJB-MJHT</span>
          <Button size="sm">コードを写す</Button>
          <Button size="sm">
            <Icon name="open" size={14} />
            ページを開く
          </Button>
        </div>
        <Spinner label="サインインを待っています（あと 14 分使えます）" />
      </div>
    </OpenDialog>
  );
}

function ScopeAndName() {
  return (
    <OpenDialog title="範囲と名前を決める" wide lead={<Steps steps={ADD_STEPS} current={2} />} footer={<Footer back="戻る" next={<Button tone="primary">足して取り込み始める</Button>} />}>
      <p className="ui-connected">
        <Icon name="check" size={14} />
        yutaura@github.com としてつながりました
      </p>
      <div className="ui-field">
        <label htmlFor="ui-account-label">画面に出す名前</label>
        <input id="ui-account-label" className="ui-input" defaultValue="GitHub（yutaura）" />
        <p className="ui-sub">つないだアカウントの名前から入れました。会社用・私用など、見分けやすい名前に変えられます</p>
      </div>
      <fieldset className="ui-choices">
        <legend className="ui-field-legend">取り込む範囲</legend>
        <label className="ui-choice ui-choice--plain">
          <input type="radio" name="ui-scope" />
          <span className="ui-list-title">自分が関わる PR・issue すべて</span>
        </label>
        <label className="ui-choice ui-choice--plain">
          <input type="radio" name="ui-scope" defaultChecked />
          <span className="ui-stack-8">
            <span className="ui-list-title">選んだ組織・リポジトリだけ</span>
            <input className="ui-input" defaultValue="acme/*" aria-label="リポジトリの形" />
            <span className="ui-sub">当てはまるリポジトリ 14（acme/api・acme/web・acme/infra ほか）</span>
          </span>
        </label>
      </fieldset>
      <p className="ui-sub">初めは、今開いているもの（開いている PR・レビュー依頼）だけを取り込みます。過去のものはまとめて取り込みません</p>
    </OpenDialog>
  );
}

function SameAccount({ which }: { which: "外した" | "足している" }) {
  if (which === "外した")
    return (
      <OpenDialog title="前に外したアカウントです" wide lead={<Steps steps={ADD_STEPS} current={1} />} footer={<Footer next={<Button tone="primary">戻して取り込み始める</Button>} />}>
        <div className="ui-account-card">
          <SourceMarks sources={["notion"]} size={20} />
          <div className="ui-stack-4">
            <p className="ui-list-title">会社の Notion</p>
            <p className="ui-sub">acme・11 月 20 日に外した</p>
          </div>
        </div>
        <p>戻すと、前の事実・Task・見張りの記録を引き継いで、外した時点の続きから取り込みます。</p>
      </OpenDialog>
    );
  return (
    <OpenDialog title="もう足しているアカウントです" wide lead={<Steps steps={ADD_STEPS} current={1} />} footer={<Footer back="閉じる" next={<Button tone="primary">会社の GitHub の範囲を変える</Button>} />}>
      <div className="ui-account-card">
        <SourceMarks sources={["github"]} size={20} />
        <div className="ui-stack-4">
          <p className="ui-list-title">会社の GitHub</p>
          <p className="ui-sub">yutaura@github.com・つないでいる</p>
        </div>
      </div>
      <p>同じアカウントは 1 つだけ足せます。取り込むリポジトリを増やしたいなら、このアカウントの範囲を変えてください。</p>
    </OpenDialog>
  );
}

function NarrowScope() {
  return (
    <OpenDialog title="会社の GitHub の取り込む範囲" wide footer={<Footer next={<Button tone="danger">範囲を狭める</Button>} />}>
      <div className="ui-field">
        <label htmlFor="ui-scope-repos">リポジトリの形（1 行に 1 つ）</label>
        <textarea id="ui-scope-repos" className="ui-textarea" defaultValue={"acme/api\nacme/web"} />
        <p className="ui-sub ui-num">今は acme/*（14 リポジトリ）→ 変えたあとは 2 リポジトリ</p>
      </div>
      <div className="ui-consequence">
        <p className="ui-list-title">範囲から外れる 12 リポジトリの事実 37 件を、範囲の外として消します</p>
        <p className="ui-sub">それを事実に持つ Task 5 件は残ります（その事実だけが外れます）。範囲を戻すと、開いているものだけを取り込み直します</p>
      </div>
    </OpenDialog>
  );
}

function WidenScope() {
  return (
    <OpenDialog title="会社の Outlook の取り込む範囲" wide footer={<Footer next={<Button tone="primary">範囲を変えてサインインし直す</Button>} />}>
      <fieldset className="ui-choices">
        <legend className="ui-field-legend">取り込むもの</legend>
        {["メール（受信トレイ・フラグ付き）", "Teams のチャット・メンション", "予定表"].map((name) => (
          <label key={name} className="ui-choice ui-choice--plain">
            <input type="checkbox" defaultChecked />
            <span>
              {name}
              {name === "予定表" && (
                <>
                  {" "}
                  <span className="ui-sub">新しく足す</span>
                </>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="ui-notice ui-notice--stack">
        <p className="ui-list-title">予定表を読むには権限を増やすので、Microsoft にサインインし直します</p>
        <p className="ui-sub">サインインし直すまで、このアカウントの取り込み・見張りを止めます。済んだら、新しい範囲の開いているものから取り込み直します</p>
      </div>
    </OpenDialog>
  );
}

function RemoveDialog() {
  return (
    <OpenDialog
      title="会社の Slack を外しますか？"
      lead={
        <span className="ui-row">
          <SourceMarks sources={["slack"]} />
          <span className="ui-sub">acme.slack.com</span>
        </span>
      }
      footer={
        <div className="ui-row ui-row--end">
          <Button autoFocus>外さない</Button>
          <Button tone="danger">外す</Button>
        </div>
      }
    >
      <ul className="ui-bullets">
        <li>取り込みと見張りをやめます</li>
        <li>承認待ちの返信 1 件を取りやめます</li>
        <li>このアカウントのセッションを消します。また使うには、つなぎ直しが要ります</li>
      </ul>
      <p className="ui-sub">取り込んだ事実 214 件と、それを持つ Task は残ります</p>
    </OpenDialog>
  );
}
