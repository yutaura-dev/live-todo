import { Layer } from "effect";
import { StoreDatabase } from "../../store/database.js";
import { PrioritizationStore } from "../../store/prioritization-store.js";
import { TaskStore } from "../../store/task-store.js";
import { AiSettingsStore } from "../../store/ai-settings-store.js";
import { DocumentStore } from "../../store/document-store.js";
import { SourceItemStore } from "../../store/source-item-store.js";
import { AiServices } from "./ai/ai-services.js";
import { AiUsageLog } from "./ai/ai-usage-log.js";
import { AiSettingsService } from "./ai/ai-settings-service.js";
import type { AiConnector } from "./ai/connector.js";
import { AiEndpoints } from "./ai/endpoints.js";
import { Delivery } from "./ingest/delivery.js";
import { Ingestor } from "./ingest/ingestor.js";
import { Router } from "./ingest/router.js";
import { Receiver } from "./ingest/receiver.js";
import { Prioritizer, type Calendar } from "./prioritizer.js";
import { ProposalService } from "./proposals/proposal-service.js";
import { Planner } from "./plan/planner.js";
import { AccountService } from "./sources/account-service.js";
import type { SourceGateway } from "./sources/gateway.js";
import { SyncRunner } from "./sources/sync-runner.js";
import { SlackLogin } from "./sources/slack-login.js";
import type { WriteProvider } from "./writes/write-provider.js";
import { WriteService } from "./writes/write-service.js";
import { TargetVersions } from "./writes/target-versions.js";
import { TaskService, type TaskIds } from "./task-service.js";
import { AgentService } from "./agent/agent-service.js";
import { FixWorkspace } from "./agent/fix-workspace.js";
import { GitHubReaderLive } from "./agent/github-reader.js";
import { FetchHttpClient } from "effect/http";
import { RecurringService } from "./recurring/recurring-service.js";
import type { AgentRunner } from "../../llm/agent/agent.js";
import { ConditionChecker } from "./watch/condition-checker.js";
import { InvolvedProvider } from "./watch/involved.js";
import { WatchService } from "./watch/watch-service.js";
import { SecretVault } from "./secrets/secret-vault.js";
import { You } from "./you.js";
import { TaskBusy } from "./task-busy.js";
import { Later } from "./later.js";
import { ProposalWrites } from "./proposals/proposal-writes.js";

/** main プロセスの層の組み立て（起動とテストで同じ形にする）。AI につなぐ口（connector）は、起動とテストで差し替える */
export const desktopLayer = (options: {
  database: Layer.Layer<StoreDatabase>;
  calendar: Layer.Layer<Calendar>;
  ids: Layer.Layer<TaskIds>;
  connector: Layer.Layer<AiConnector, never, SecretVault | AiEndpoints>;
  gateway: Layer.Layer<SourceGateway, never, SecretVault>;
  writer: (stores: Layer.Layer<DocumentStore>) => Layer.Layer<WriteProvider, never, SecretVault>;
  /** API キー・トークンの預かり先。渡さなければ、何も預かっていないところから始めるメモリの中のもの（テスト用） */
  vault?: (stores: Layer.Layer<DocumentStore>) => Layer.Layer<SecretVault>;
  agent: Layer.Layer<AgentRunner>;
  /** 待つ条件を確かめる口。渡さなければ、どの条件も「分からない」にする（トークンを持たないので、外に問い合わせない） */
  checker?: (stores: Layer.Layer<DocumentStore>) => Layer.Layer<ConditionChecker, never, SecretVault>;
  /** 自分が関わっている対象の一覧と確かめ方。渡さなければ、一覧は取れず、確かめても分からないにする（外に問い合わせない） */
  involved?: (stores: Layer.Layer<DocumentStore>) => Layer.Layer<InvolvedProvider, never, SecretVault>;
  /** Slack のログイン画面。渡さなければ開けない（Slack は手で入れたセッションでつなぐ） */
  slackLogin?: Layer.Layer<SlackLogin>;
  /** Claude Code の作業場所（リポジトリの取り出し・commit・push）。渡さなければ用意できない（取り出しと push は失敗する） */
  workspace?: Layer.Layer<FixWorkspace>;
  /** 判定を直すための記録の書き先（ADR-0026）。渡さなければ何も残さない（テスト用） */
  improvement?: Layer.Layer<never>;
}) => {
  const stores = Layer.mergeAll(TaskStore.layer, PrioritizationStore.layer, AiSettingsStore.layer, SourceItemStore.layer, DocumentStore.layer).pipe(Layer.provide(options.database));
  const vault = (options.vault ?? (() => SecretVault.memory()))(stores);
  // 使用量の記録は、数える側（AiServices）と画面に見せる側（ipc）で同じものを使う
  const usage = AiUsageLog.layer.pipe(Layer.provide(Layer.mergeAll(stores, options.calendar)));
  const ai = AiServices.live.pipe(Layer.provide(usage));
  const endpoints = AiEndpoints.layer.pipe(Layer.provide(stores));
  const connector = options.connector.pipe(Layer.provide(Layer.mergeAll(vault, endpoints)));
  const settings = AiSettingsService.layer.pipe(Layer.provide(Layer.mergeAll(stores, ai, connector, vault, endpoints)));
  // 画面の操作が Decisions の答えを待たないよう、Decisions に聞く優先度の判定は後から当てる
  const prioritizer = Prioritizer.deferred.pipe(Layer.provide(Layer.mergeAll(stores, options.calendar, ai)));
  // 振り分け・計画・ボードが同じ処理中の一覧を見るように、1 つだけ作って core に入れる
  const busy = TaskBusy.layer;
  // 処理中の印を、ボードが読むのと同じ TaskBusy に付ける
  const later = Later.forked.pipe(Layer.provide(busy));
  // 振り分けと、起動したときの見直し案の片付けが、提案への書き込みを重ねないように、1 つだけ作って core に入れる
  const core = Layer.mergeAll(stores, prioritizer, ai, options.ids, options.gateway.pipe(Layer.provide(vault)), options.calendar, vault, busy, later, ProposalWrites.layer);
  const writer = options.writer(stores).pipe(Layer.provide(vault));
  const versions = TargetVersions.fromProvider.pipe(Layer.provide(writer));
  const base = Layer.mergeAll(core, Planner.layer.pipe(Layer.provide(Layer.mergeAll(core, versions))));
  const router = Router.layer.pipe(Layer.provide(base));
  const ingestor = Ingestor.layer.pipe(Layer.provide(base));
  const receiver = Receiver.layer.pipe(Layer.provide(base));
  const delivery = Delivery.layer.pipe(Layer.provide(Layer.mergeAll(base, router, receiver)));
  const sync = SyncRunner.layer.pipe(Layer.provide(Layer.mergeAll(base, ingestor, delivery)));
  // Claude Code に頼んだときから元の項目が変わったかを、見張りと同じ確かめ方で見る
  const involved = options.involved?.(stores).pipe(Layer.provide(vault)) ?? InvolvedProvider.none;
  const services = Layer.mergeAll(
    // テストが保存した中身を確かめられるように、保存の層も出す（同じ DB を指すものが 1 つだけになるように）
    stores,
    // 処理中が変わったら画面に知らせるので、出す層に入れる
    busy,
    later,
    // 判定に添える「あなた」。振り分け・受け取り・計画は呼ばれたときに読むので、出す層に入れる
    You.live.pipe(Layer.provide(stores)),
    vault,
    // 取り込みの回が AI 設定が使えるかを見るので、つないだ AI も出す
    ai,
    // 設定の画面の「AI の費用」で読む
    usage,
    TaskService.layer.pipe(Layer.provide(base)),
    settings,
    ProposalService.layer.pipe(Layer.provide(base)),
    AccountService.layer.pipe(Layer.provide(Layer.mergeAll(base, options.slackLogin ?? SlackLogin.unavailable))),
    sync,
    WriteService.layer.pipe(Layer.provide(Layer.mergeAll(base, writer))),
    AgentService.layer.pipe(Layer.provide(Layer.mergeAll(base, options.agent, options.workspace ?? FixWorkspace.none, involved))),
    GitHubReaderLive.pipe(Layer.provide(Layer.mergeAll(stores, vault, options.workspace ?? FixWorkspace.none, FetchHttpClient.layer))),
    RecurringService.layer.pipe(Layer.provide(Layer.mergeAll(base, options.calendar))),
    WatchService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(base, ingestor, delivery, (options.checker ?? ((s) => ConditionChecker.live.pipe(Layer.provide(s))))(stores).pipe(Layer.provide(vault)), involved),
      ),
    ),
  );
  // 記録の書き先は、組み立てるときに読む（振り分け・Task・提案は組み立てたときの書き先に書く）
  return options.improvement === undefined ? services : services.pipe(Layer.provide(options.improvement));
};
