import { Schema } from "effect";
import { DueDate } from "../../domain/values.js";
import { TaskActivity } from "../../domain/task/activity.js";
import { Closure, Completion, TaskStatus } from "../../domain/task/task.js";
import { PrioritizationStatus } from "../../domain/priority/prioritization.js";
import { Aspect, PriorityLevel } from "../../llm/shared/vocabulary.js";
import { AiCostPeriod } from "../../domain/ai-usage/ai-usage.js";

// renderer と main の間でやりとりする形。renderer はこれだけを知り、DB・秘密情報・AI には触れない（ADR-0002）

export const Mark = Schema.Literals(["新着", "更新マーク", "なし"]);

/** 事実の見せ方（本文は出さず、アプリが書いた行だけ） */
export const FactView = Schema.Struct({
  id: Schema.String,
  source: Schema.String,
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
  lines: Schema.Array(Schema.String),
  present: Schema.Boolean,
});
export type FactView = typeof FactView.Type;

/** 計画の 1 行（木を、字下げ付きの行の並びにして見せる） */
const PointView = Schema.Struct({ aspect: Aspect, detail: Schema.String });
/** 分かれ道で選ぶための材料（選ぶ分かれ道は選択肢ごとの得るもの・失うものとおすすめ、確かめる分かれ道は確かめ方） */
export const DecisionView = Schema.Struct({
  kind: Schema.Literals(["確かめる", "選ぶ"]),
  howToCheck: Schema.NullOr(Schema.String),
  /** 比べる材料を作ったか（作る前の形で保存した計画では false。recommendation が null でも、勧めなかったのではなく、聞いていない） */
  compared: Schema.Boolean,
  recommendation: Schema.NullOr(Schema.Struct({ label: Schema.String, reason: Schema.String })),
  options: Schema.Array(Schema.Struct({ label: Schema.String, gains: Schema.Array(PointView), costs: Schema.Array(PointView), unclear: Schema.Array(Aspect), then: Schema.String })),
});
export type DecisionView = typeof DecisionView.Type;

export const PlanRow = Schema.Struct({
  kind: Schema.Literals(["item", "decision", "branch", "group"]),
  id: Schema.String,
  title: Schema.String,
  depth: Schema.Number,
  turn: Schema.NullOr(Schema.Literals(["番が来ている", "番待ち", "済んだ", "やらない"])),
  completes: Schema.Boolean,
  how: Schema.NullOr(Schema.Literals(["human", "claude", "condition", "write", "decision"])),
  options: Schema.Array(Schema.String),
  chosen: Schema.NullOr(Schema.Number),
  added: Schema.Boolean,
  decision: Schema.NullOr(DecisionView),
  /** 待つ条件（何を待つかと、確かめた結果）。待つ条件の Action Item だけ */
  condition: Schema.NullOr(Schema.Struct({ label: Schema.String, observed: Schema.Literals(["まだ", "成り立った", "達成できない"]) })),
  due: Schema.NullOr(DueDate),
});
export type PlanRow = typeof PlanRow.Type;

/** 見せる優先度（いまのラベルと、どう決まったか。まだ決め始めていなければ status は未判定） */
export const PriorityView = Schema.Struct({ status: PrioritizationStatus, level: Schema.NullOr(PriorityLevel), reason: Schema.NullOr(Schema.String) });
export type PriorityView = typeof PriorityView.Type;

export const BoardCard = Schema.Struct({
  id: Schema.String,
  /** 画面で Task を指す番号（#12 の形で見せる。task.spec の number） */
  number: Schema.NullOr(Schema.Number),
  title: Schema.String,
  status: TaskStatus,
  mark: Mark,
  due: Schema.NullOr(Schema.String),
  blocksOthers: Schema.Boolean,
  priority: PriorityView,
  sources: Schema.Array(Schema.String),
  /** AI の作業（agent-run.spec）がやっている・判断中か。待ち行列の作業はまだ始まっていないので含めない */
  working: Schema.Boolean,
  /** アプリが AI で処理していること（振り分け・計画）。していなければ null */
  processing: Schema.NullOr(Schema.Literals(["振り分け", "計画", "下書き"])),
});
export type BoardCard = typeof BoardCard.Type;

export const EffectView = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** 実際に書き込む先と操作（題名だけで承認しないよう、チェックリストに並べて見せる） */
  target: Schema.String,
  operation: Schema.String,
  checked: Schema.Boolean,
  delivery: Schema.Literals(["まだ", "頼んだ", "書き込んだ", "書き込めなかった", "取りやめた"]),
});
export type EffectView = typeof EffectView.Type;

/** Claude Code に頼んだ作業 1 回（agent-run.spec）。成果と途中経過を見せる */
export const AgentRunView = Schema.Struct({
  id: Schema.String,
  request: Schema.String,
  status: Schema.Literals(["待ち行列", "やっている", "判断中", "終わった", "止まった", "取り消した"]),
  trigger: Schema.Literals(["ユーザーが頼んだ", "Action Item から"]),
  actionItemId: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.String),
  stopReason: Schema.NullOr(Schema.String),
  progress: Schema.Array(Schema.String),
  createdAt: Schema.String,
});
export type AgentRunView = typeof AgentRunView.Type;

/** 定期の Task の決まり方（spec の Schedule）。前倒し・期日は日数 */
export const RecurringScheduleInput = Schema.Struct({
  rule: Schema.Union([
    Schema.Struct({ type: Schema.Literal("毎日") }),
    Schema.Struct({ type: Schema.Literal("毎週"), weekday: Schema.Literals(["月", "火", "水", "木", "金", "土", "日"]) }),
    Schema.Struct({ type: Schema.Literal("毎月"), day: Schema.Number }),
    Schema.Struct({ type: Schema.Literal("毎年"), month: Schema.Number, day: Schema.Number }),
  ]),
  advanceDays: Schema.Number,
  dueAfterDays: Schema.NullOr(Schema.Number),
});
export const TaskView = Schema.Struct({
  id: Schema.String,
  number: Schema.NullOr(Schema.Number),
  title: Schema.String,
  brief: Schema.NullOr(Schema.String),
  status: TaskStatus,
  completion: Completion,
  closure: Schema.NullOr(Closure),
  due: Schema.NullOr(DueDate),
  mark: Mark,
  priority: PriorityView,
  facts: Schema.Array(FactView),
  plan: Schema.NullOr(Schema.Array(PlanRow)),
  effects: Schema.Array(EffectView),
  agentRuns: Schema.Array(AgentRunView),
  /** AI が置いた「定期の Task にしませんか」の下書き */
  recurringDraft: Schema.NullOr(Schema.Struct({ title: Schema.String, schedule: RecurringScheduleInput, steps: Schema.Array(Schema.String) })),
  /** アプリが AI で後から処理していること（計画を考えている・下書きを書いている など。なければ null）。その間は、同じことをもう一度頼めないようにする */
  processing: Schema.NullOr(Schema.Literals(["振り分け", "計画", "下書き"])),
  history: Schema.Array(TaskActivity),
  createdAt: Schema.String,
});
export type TaskView = typeof TaskView.Type;

const Id = Schema.String.check(Schema.isNonEmpty());
// 頼む言葉は Claude Code にそのまま渡すので、空と極端に長いものは受け取らない
const AgentRequestText = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4000));

/** 画面からの操作。どれも「ユーザーが」行う（renderer は登場人物を選べない） */
export const Command = Schema.Union([
  Schema.TaggedStruct("CreateTask", { title: Schema.String, brief: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("CompleteTask", { id: Id }),
  Schema.TaggedStruct("DismissTask", { id: Id }),
  Schema.TaggedStruct("ReopenTask", { id: Id }),
  /** まだの Action Item を、新しい Task に切り出す（題はユーザーが付ける） */
  Schema.TaggedStruct("SplitOut", { id: Id, itemIds: Schema.Array(Id).check(Schema.isMinLength(1)), title: Id }),
  Schema.TaggedStruct("MergeInto", { id: Id, into: Id }),
  Schema.TaggedStruct("SetDue", { id: Id, due: Schema.NullOr(DueDate) }),
  Schema.TaggedStruct("DefineCompletion", { id: Id }),
  Schema.TaggedStruct("ViewTask", { id: Id }),
  Schema.TaggedStruct("SetPriority", { id: Id, level: PriorityLevel }),
  Schema.TaggedStruct("ClearPriority", { id: Id }),
  /** 期日に間に合わないが、期日を直さずに急いで着手する（今すぐか今日中かはユーザーが選ぶ） */
  Schema.TaggedStruct("Hurry", { id: Id, level: Schema.Literals(["今すぐ", "今日中"]) }),
  Schema.TaggedStruct("RevisePlan", { id: Id }),
  /** Task から事実を外す（関係のない事実を、緩めに紐づけてしまったとき） */
  Schema.TaggedStruct("DetachFact", { id: Id, sourceItemId: Id }),
  Schema.TaggedStruct("PlanAction", {
    id: Id,
    action: Schema.Union([
      Schema.TaggedStruct("CompleteItem", { itemId: Id }),
      Schema.TaggedStruct("ReopenItem", { itemId: Id }),
      Schema.TaggedStruct("SkipItem", { itemId: Id }),
      Schema.TaggedStruct("ChooseOption", { itemId: Id, option: Schema.Number }),
      Schema.TaggedStruct("RechooseOption", { itemId: Id, option: Schema.Number }),
      Schema.TaggedStruct("SetItemDue", { itemId: Id, due: Schema.NullOr(DueDate) }),
    ]),
  }),
]);
export type Command = typeof Command.Type;

export const Query = Schema.Union([Schema.TaggedStruct("Board", {}), Schema.TaggedStruct("Task", { id: Id }), Schema.TaggedStruct("AiSettings", {}), Schema.TaggedStruct("SyncRuns", {}), Schema.TaggedStruct("AiCosts", { period: AiCostPeriod })]);
export type Query = typeof Query.Type;



export const ProposalView = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["提案中", "見送った"]),
  kind: Schema.Literals(["新しい Task", "既存の Task に足す", "切り出す"]),
  title: Schema.String,
  brief: Schema.String,
  /** 提案の作業（何を・どこで）。受け入れるか見送るかを決める材料（task-proposal.spec の画面）。作業を持たない提案は null */
  work: Schema.NullOr(Schema.Struct({ title: Schema.String, detail: Schema.String })),
  targetTaskId: Schema.NullOr(Schema.String),
  targetTitle: Schema.NullOr(Schema.String),
  /** 寄せ先の Task の番号（#12） */
  targetNumber: Schema.NullOr(Schema.Number),
  /** 寄せ先の今の計画のうち、まだの手順と完了条件（どこに足すことになるかを見るため） */
  targetPlan: Schema.Array(Schema.Struct({ title: Schema.String, status: Schema.String, completes: Schema.Boolean })),
  /** 足す提案の見直し案の項目（ADR-0028。項目ごとに外せる）。足す提案でなければ空 */
  items: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, detail: Schema.String })),
  facts: Schema.Array(FactView),
  createdAt: Schema.String,
});
export type ProposalView = typeof ProposalView.Type;

export const AccountView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  origin: Schema.String,
  /** 外の世界の誰としてつないだか（yutaura@github.com・acme.slack.com など） */
  who: Schema.String,
  /** 何を取り込んでいるか（自分が関わる PR・issue すべて・acme/* だけ など） */
  scopeText: Schema.String,
  /** GitHub の取り込むリポジトリの形（決めていなければ・GitHub でなければ null） */
  repositories: Schema.NullOr(Schema.Array(Schema.String)),
  /** Slack の canvas を取り込むか（Slack でなければ null） */
  canvas: Schema.NullOr(Schema.Boolean),
  status: Schema.Literals(["つないでいない", "つないでいる", "つなぎ直しが要る", "外した"]),
  problem: Schema.NullOr(Schema.String),
  /** トークン・セッションを預かっているか（値は渡さない）。Gmail のようにアプリが預からないものは null */
  secret: Schema.NullOr(Schema.Literals(["預かっている", "まだ"])),
  /**
   * 始めた種類ごとの取り込み（sync.spec: アカウント×種類ごとに 1 つ。取り込む順）。
   * id は取り込みの記録で、一度に大量に消えたのを確かめるときに指す。status は段階（一度に大量に消えて、ユーザーに確かめているか など）。
   * failure は続けて取り込めていないこと（判断表「取り込めないことを知らせるか」で知らせるときだけ）。code は Source が言った理由のコード、recovers は判断表「待てば直るか」
   */
  syncs: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        stream: Schema.String,
        status: Schema.String,
        failure: Schema.optional(
          Schema.Struct({ reason: Schema.String, failures: Schema.Number, code: Schema.NullOr(Schema.String), recovers: Schema.Literals(["待てば直る", "直らないかもしれない"]) }),
        ),
      }),
    ),
  ),
});
export type AccountView = typeof AccountView.Type;

/** 承認の画面に出す書き込み（承認待ちと、書き込めなかったもの） */
export const WriteView = Schema.Struct({
  id: Schema.String,
  taskId: Schema.String,
  taskTitle: Schema.String,
  summary: Schema.String,
  /** 書き込む中身の詳しいもの（push する差分など）。summary だけでは中身を確かめられない操作で出す */
  detail: Schema.NullOr(Schema.String),
  stage: Schema.Literals(["承認待ち", "書き込み中", "書けたか分からない", "書き込んだ", "失敗", "取りやめた"]),
  failure: Schema.NullOr(Schema.String),
  /** 書き込めなかったとき、次に何をすればよいか（書けたか確かめられないなら、やり直さずに書き込み先で確かめる） */
  nextStep: Schema.NullOr(Schema.String),
  /** 書き込む対象の事実を持つ、ほかの開いている Task（書き込みはその Task にも響くので、承認の画面で知らせる） */
  sharedWith: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
});
export type WriteView = typeof WriteView.Type;

/** 自動でやってよい範囲の 1 行（操作と、その段・上限。上限 null は決めていない＝ローカルの書き込みまで） */
const AutonomyLevel = Schema.Literals(["調べる", "ローカルの書き込み", "外への書き込み（下書き）", "外への書き込み（本番）"]);
export const AutonomyRow = Schema.Struct({ operation: Schema.String, label: Schema.String, level: AutonomyLevel, limit: Schema.NullOr(AutonomyLevel) });
export type AutonomyRow = typeof AutonomyRow.Type;
/** 自動でやってよい範囲の、アカウントごとのまとまり（account が null なら、アカウントに属さない操作。rows が空なら、そのアカウントの Source にはまだ自動にできる操作がない） */
export const AutonomyView = Schema.Struct({
  account: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String, origin: Schema.String, status: Schema.Literals(["つないでいる", "つなぎ直しが要る"]) })),
  rows: Schema.Array(AutonomyRow),
});
export type AutonomyView = typeof AutonomyView.Type;

/** 提案・事実・アカウントの操作（どれもユーザーが行う） */
const RecurringText = Schema.String.check(Schema.isMaxLength(2000));
export const RecurringInputSchema = Schema.Struct({ title: RecurringText, note: RecurringText, steps: Schema.Array(RecurringText).check(Schema.isMaxLength(50)), schedule: RecurringScheduleInput });
const LatestChoice = Schema.Literals(["作る", "見送る"]);
// トークン・Cookie・API キーは外に送るので、極端に長いものは受け取らない
const SecretText = Schema.String.check(Schema.isMaxLength(8000));
/** GitHub の取り込むリポジトリの形（null なら、自分が関わるものすべて） */
const Repositories = Schema.NullOr(Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(100)));

export const RecurringView = Schema.Struct({
  id: Id,
  status: Schema.Literals(["使っている", "止めている"]),
  title: Schema.String,
  note: Schema.String,
  steps: Schema.Array(Schema.String),
  schedule: RecurringScheduleInput,
  scheduleText: Schema.String,
  /** 最後に作った（または見送った）回の見せ方 */
  lastOccurrence: Schema.NullOr(Schema.String),
  next: Schema.Struct({ occurrence: Schema.String, label: Schema.String, createOn: Schema.String }),
});
export type RecurringView = typeof RecurringView.Type;
/** Todo のレーンに出す予告（本当の Task ではない） */
export const RecurringPreview = Schema.Struct({ recurringTaskId: Id, title: Schema.String, createOn: Schema.String });
export type RecurringPreview = typeof RecurringPreview.Type;

export const RecurringCommand = Schema.Union([
  Schema.TaggedStruct("DefineRecurring", { input: RecurringInputSchema, latest: LatestChoice }),
  Schema.TaggedStruct("EditRecurring", { id: Id, input: RecurringInputSchema, latest: LatestChoice }),
  Schema.TaggedStruct("PauseRecurring", { id: Id }),
  Schema.TaggedStruct("ResumeRecurring", { id: Id, latest: LatestChoice }),
  Schema.TaggedStruct("RemoveRecurring", { id: Id }),
  Schema.TaggedStruct("CreateRecurringNow", { id: Id }),
  /** 作るか見送るかを聞くために、直近の回が作る対象になるかを読む */
  Schema.TaggedStruct("PendingRecurring", { id: Schema.NullOr(Id), schedule: RecurringScheduleInput }),
  Schema.TaggedStruct("DraftRecurringFromTask", { taskId: Id }),
  Schema.TaggedStruct("ApproveRecurringDraft", { taskId: Id, input: RecurringInputSchema, latest: LatestChoice }),
  Schema.TaggedStruct("DismissRecurringDraft", { taskId: Id }),
]);
export type RecurringCommand = typeof RecurringCommand.Type;
export const RecurringScreen = Schema.Struct({ rules: Schema.Array(RecurringView), previews: Schema.Array(RecurringPreview), pending: Schema.NullOr(Schema.Struct({ occurrence: Schema.String, label: Schema.String })) });
export type RecurringScreen = typeof RecurringScreen.Type;

export const InboxCommand = Schema.Union([
  Schema.TaggedStruct("AcceptProposal", { id: Id }),
  /** 足す提案の見直し案から項目を外す（task-proposal.spec の removeItem） */
  Schema.TaggedStruct("RemoveProposalItem", { id: Id, itemId: Id }),
  Schema.TaggedStruct("DeclineProposal", { id: Id }),
  Schema.TaggedStruct("RouteFact", {
    id: Id,
    to: Schema.Union([Schema.TaggedStruct("NewTask", {}), Schema.TaggedStruct("Ignore", {}), Schema.TaggedStruct("AttachTo", { taskId: Id })]),
  }),
  /** つないだ相手（AccountCommand の Connect*）を、名前と範囲を決めて足す。名前が空なら、つないだ相手からの案を使う */
  /** canvas は Slack のときだけ（canvas を取り込むか） */
  Schema.TaggedStruct("FinishAddAccount", { pendingId: Id, label: Schema.String.check(Schema.isMaxLength(200)), repositories: Repositories, canvas: Schema.optionalKey(Schema.Boolean) }),
  Schema.TaggedStruct("CancelAddAccount", { pendingId: Id }),
  /** Slack は repositories ではなく canvas（canvas を取り込むか）で範囲を変える */
  Schema.TaggedStruct("ChangeAccountScope", { id: Id, repositories: Repositories, canvas: Schema.optionalKey(Schema.Boolean) }),
  /** Slack を、アプリが開くログイン画面でログインし直してつなぎ直す（ADR-0010） */
  Schema.TaggedStruct("ReconnectSlackWithLogin", { id: Id }),
  Schema.TaggedStruct("RemoveAccount", { id: Id }),
  /** 入れ直したものがあれば、それで確かめて置き換える（なければ預かっているもので確かめ直す） */
  Schema.TaggedStruct("ReconnectAccount", { id: Id, token: Schema.optional(SecretText), cookie: Schema.optional(SecretText) }),
  Schema.TaggedStruct("ConfirmRemoval", { id: Id }),
  Schema.TaggedStruct("RejectRemoval", { id: Id }),
  Schema.TaggedStruct("SyncNow", {}),
  /** Source の取り込む間隔を選ぶ（sync-interval.value.ts。選べない値は main が断る） */
  Schema.TaggedStruct("SetSyncInterval", { source: Id, minutes: Schema.Number }),
  Schema.TaggedStruct("RequestWrite", { taskId: Id, itemId: Id }),
  Schema.TaggedStruct("ApproveWrite", { id: Id }),
  Schema.TaggedStruct("CancelWrite", { id: Id }),
  Schema.TaggedStruct("SetOperationLimit", { account: Schema.NullOr(Id), operation: Id, limit: Schema.NullOr(Schema.Literals(["調べる", "ローカルの書き込み", "外への書き込み（下書き）", "外への書き込み（本番）"])) }),
  /** shown: 押したときに画面が見せていたチェックリスト（見せたあとに変わっていたら、書き込まずに見せ直す） */
  Schema.TaggedStruct("ConfirmCompletion", { taskId: Id, shown: Schema.Array(Schema.Struct({ id: Id, checked: Schema.Boolean, target: Schema.String, operation: Schema.String })) }),
  Schema.TaggedStruct("EffectAction", { taskId: Id, effectId: Id, action: Schema.Literals(["check", "uncheck", "retry"]) }),
  /** Claude Code に依頼する（調べる・直す・PR にするのどれでも。ADR-0027） */
  Schema.TaggedStruct("AskAgent", { taskId: Id, request: AgentRequestText }),
  Schema.TaggedStruct("RequestAgent", { taskId: Id, itemId: Id }),
  Schema.TaggedStruct("StopAgent", { id: Id }),
  Schema.TaggedStruct("CancelAgent", { id: Id }),
]);
export type InboxCommand = typeof InboxCommand.Type;

/** 取り込み 1 つ（アカウント×種類。sync.spec）。取り込みの様子の画面と、左のレールの様子に使う */
export const SyncStreamView = Schema.Struct({
  id: Schema.String,
  accountLabel: Schema.String,
  source: Schema.String,
  stream: Schema.String,
  status: Schema.Literals(["待っている", "取り込んでいる", "ユーザー待ち", "止めている", "外した"]),
  lastSucceededAt: Schema.NullOr(Schema.String),
  nextRunAt: Schema.String,
  failures: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
  intervalMinutes: Schema.Number,
  /** アカウントがつなぎ直しが要るなら、その理由 */
  accountProblem: Schema.NullOr(Schema.String),
  /** 一度に大量に消えて確かめているなら、消えた数 */
  pendingRemoved: Schema.NullOr(Schema.Number),
});
export type SyncStreamView = typeof SyncStreamView.Type;

/** 取り込みの様子（now: main の時刻。routingPending: 取り込んで振り分けを待っている事実の数。intervals: つないでいる Source ごとの間隔） */
const TrendPoints = Schema.Array(Schema.NullOr(Schema.Number));
/** 振り分け待ちの推移（窓ごとの点。古い順で、右端が今。null は数えていなかった区間） */
export const RoutingTrendView = Schema.Struct({ "6 時間": TrendPoints, "1 時間": TrendPoints, "15 分": TrendPoints, "5 分": TrendPoints });
export type RoutingTrendView = typeof RoutingTrendView.Type;

export const SyncStatusView = Schema.Struct({
  now: Schema.String,
  routingPending: Schema.Number,
  routingTrend: RoutingTrendView,
  intervals: Schema.Array(Schema.Struct({ source: Schema.String, minutes: Schema.Number })),
  streams: Schema.Array(SyncStreamView),
});
export type SyncStatusView = typeof SyncStatusView.Type;

/** 取り込みの回の記録（specs/sync-run.value.ts） */
export const SyncRunView = Schema.Struct({
  at: Schema.String,
  syncId: Schema.String,
  result: Schema.Literals(["取り込めた", "取り込めなかった", "一度に大量に消えた"]),
  reason: Schema.NullOr(Schema.String),
  added: Schema.Number,
  changed: Schema.Number,
  removed: Schema.Number,
});
export type SyncRunView = typeof SyncRunView.Type;

export const InboxView = Schema.Struct({ proposals: Schema.Array(ProposalView), undecided: Schema.Array(FactView), accounts: Schema.Array(AccountView), writes: Schema.Array(WriteView), autonomy: Schema.Array(AutonomyView), sync: SyncStatusView });
export type InboxView = typeof InboxView.Type;

/**
 * 選べるプラットフォーム 1 つ。model: モデルの候補（Agent のようにモデルを選ばないものは null）。
 * credential: どのつなぎ先の認証情報か・API キーを預かっているか（キーの値は渡さない）。endpoint は要るつなぎ先（Azure）だけで、秘匿情報ではないので預かっている値を見せる
 */
const AiPlatformView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  model: Schema.NullOr(Schema.Struct({ label: Schema.Literals(["モデル", "デプロイメント名"]), candidates: Schema.Array(Schema.String) })),
  credential: Schema.NullOr(Schema.Struct({ label: Schema.String, keyStored: Schema.Boolean, endpoint: Schema.NullOr(Schema.Struct({ value: Schema.NullOr(Schema.String) })) })),
});
export type AiPlatformView = typeof AiPlatformView.Type;
const AiUseView = Schema.Struct({ selected: Schema.NullOr(Schema.Struct({ platform: Schema.String, model: Schema.NullOr(Schema.String) })), platforms: Schema.Array(AiPlatformView) });

/** AI 設定（API キーは含めない。預かっているかだけを見せる） */
export const AiSettingsView = Schema.Struct({
  status: Schema.Literals(["初期設定中", "使える", "使えない"]),
  problem: Schema.NullOr(Schema.Struct({ use: Schema.Literals(["Decisions", "Generation", "Agent"]), reason: Schema.String })),
  uses: Schema.Struct({ decisions: AiUseView, generation: AiUseView, agent: AiUseView }),
  /** あなたについて（AI に渡す材料に添える。ai-settings.spec の describeYourself） */
  profile: Schema.String,
});
export type AiSettingsView = typeof AiSettingsView.Type;

export { AiCostPeriod };

/** AI の費用の内訳の 1 行（期間の中の、用途・プラットフォーム・モデルごと。ai-usage.value）。usd は単価表にないモデルなら null（0 にしない） */
const AiCostRowView = Schema.Struct({
  use: Schema.Literals(["Decisions", "Generation"]),
  purpose: Schema.String,
  /** 何に使ったか（用途の ID を言葉にしたもの） */
  label: Schema.String,
  platform: Schema.String,
  model: Schema.String,
  calls: Schema.Number,
  uncountedCalls: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  usd: Schema.NullOr(Schema.Number),
});
export type AiCostRowView = typeof AiCostRowView.Type;

/** AI の費用（Decisions と Generation の概算。Agent は含まない）。excludesUnpriced: 単価が分からないものを合計から除いたか */
export const AiCostView = Schema.Struct({
  period: AiCostPeriod,
  from: Schema.String,
  to: Schema.String,
  totalUsd: Schema.Number,
  excludesUnpriced: Schema.Boolean,
  uses: Schema.Array(Schema.Struct({ use: Schema.Literals(["Decisions", "Generation"]), calls: Schema.Number, usd: Schema.Number, excludesUnpriced: Schema.Boolean, rows: Schema.Array(AiCostRowView) })),
});
export type AiCostView = typeof AiCostView.Type;

/**
 * model: 候補から選んだか入れたモデル名（Azure ではデプロイメント名）。
 * apiKey・endpoint: 画面で入れた認証情報（main に渡したら、確かめて通ったときだけ預かる。入れていなければ預かっているもので確かめる）
 */
export const AiCommand = Schema.Union([
  Schema.TaggedStruct("ConfigureAi", {
    use: Schema.Literals(["decisions", "generation", "agent"]),
    platform: Id,
    model: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    apiKey: Schema.optional(SecretText),
    endpoint: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  }),
  /** あなたについてを書き直す（500 字を超えたら main が断る。ここでは大きすぎるものだけ弾く） */
  Schema.TaggedStruct("DescribeYourself", { text: Schema.String.check(Schema.isMaxLength(5000)) }),
]);
export type AiCommand = typeof AiCommand.Type;

/**
 * アカウントをつなぐ（足す前に相手を確かめる）・範囲を変える前と外す前に、何が起きるかを読む。
 * token・cookie は画面で入れたもの。main は足すまでメモリにだけ持ち、画面には返さない
 */
export const AccountCommand = Schema.Union([
  Schema.TaggedStruct("ConnectGitHub", { token: SecretText }),
  /** signIn: 先にブラウザの Google のサインインを開く */
  Schema.TaggedStruct("ConnectGmail", { signIn: Schema.Boolean }),
  /** アプリが開くログイン画面でログインしてもらう。workspace が空なら、最後に開いていたワークスペース */
  Schema.TaggedStruct("ConnectSlack", { workspace: Schema.String.check(Schema.isMaxLength(200)) }),
  Schema.TaggedStruct("ConnectSlackManually", { workspace: Schema.String.check(Schema.isMaxLength(200)), userAgent: Schema.String.check(Schema.isMaxLength(1000)), token: SecretText, cookie: SecretText }),
  Schema.TaggedStruct("ScopePreview", { id: Id, repositories: Repositories, canvas: Schema.optionalKey(Schema.Boolean) }),
  Schema.TaggedStruct("RemovalPreview", { id: Id }),
  /** つないだ GitHub で見えるリポジトリを読む（範囲で「選んだ組織・リポジトリだけ」を選んだときだけ。リポジトリが多いと時間がかかるため） */
  Schema.TaggedStruct("PendingRepositories", { pendingId: Id }),
]);
export type AccountCommand = typeof AccountCommand.Type;

const AccountStatus = Schema.Literals(["つないでいない", "つないでいる", "つなぎ直しが要る", "外した"]);
export const AccountReply = Schema.Union([
  /** つないで相手が分かったところ。same: 同じ相手のアカウント（外したものなら戻す。足しているものなら足せない） */
  Schema.TaggedStruct("Connection", {
    pendingId: Schema.String,
    source: Schema.Literals(["github", "gmail", "slack"]),
    who: Schema.String,
    suggestedLabel: Schema.String,
    same: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String, status: AccountStatus })),
  }),
  /** つないだ GitHub のトークンで見えるリポジトリ（範囲を選ぶときに、当てはまる数を見せるため） */
  Schema.TaggedStruct("Repositories", { names: Schema.Array(Schema.String) }),
  /** 範囲を変えたら当てはまるリポジトリの数（一覧が取れなければ null）と、範囲の外として消える事実の数 */
  Schema.TaggedStruct("ScopePreview", { before: Schema.NullOr(Schema.Number), after: Schema.NullOr(Schema.Number), sample: Schema.Array(Schema.String), removedFacts: Schema.Number }),
  Schema.TaggedStruct("RemovalPreview", { facts: Schema.Number, pendingWrites: Schema.Number }),
]);
export type AccountReply = typeof AccountReply.Type;

/** 断られた・見つからないは値で返す（画面は reason をそのまま見せる） */
export type Reply<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly reason: string };

export { CHANNELS } from "./channels.js";

export interface LiveTodoApi {
  command(command: Command): Promise<Reply<TaskView>>;
  board(): Promise<Reply<ReadonlyArray<BoardCard>>>;
  task(id: string): Promise<Reply<TaskView>>;
  aiSettings(): Promise<Reply<AiSettingsView>>;
  configureAi(command: AiCommand): Promise<Reply<AiSettingsView>>;
  /** AI の費用（期間ごとの概算と内訳） */
  aiCosts(period: AiCostPeriod): Promise<Reply<AiCostView>>;
  inbox(): Promise<Reply<InboxView>>;
  inboxCommand(command: InboxCommand): Promise<Reply<InboxView>>;
  account(command: AccountCommand): Promise<Reply<AccountReply>>;
  /** 取り込みの回の記録（新しい順） */
  syncRuns(): Promise<Reply<ReadonlyArray<SyncRunView>>>;
  /** 定期の Task の画面（null で今の姿を読む） */
  recurring(command: RecurringCommand | null): Promise<Reply<RecurringScreen>>;
  /** main 側で Task が変わったら呼ばれる。戻り値で購読をやめる */
  onChanged(listener: () => void): () => void;
}
