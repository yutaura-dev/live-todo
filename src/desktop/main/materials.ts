import { Effect } from "effect";
import type { PlanGroup } from "../../domain/plan/plan.js";
import type { SourceItemStore } from "../../store/source-item-store.js";
import type { SourceItem } from "../../domain/source-item/source-item.js";
import type { Task } from "../../domain/task/task.js";
import type { FactContent, FactMaterial, PlanLine, TaskMaterial } from "../../llm/shared/materials.js";
import type { FactView } from "../shared/api.js";

// ドメインの Task・事実を、src/llm に渡す材料の形にする（外の人が書いた本文は external にだけ置く）

export const sourceOf = (uri: string) => uri.split("://")[0] ?? "";

/**
 * アプリが書いた行どうしから導ける事情を、AI に渡す行として書き添える（判定が、行どうしの組み合わせを読み落とすため）。
 * 外の人が書いた本文からは導かない（書けば判定を動かせてしまうため）
 */
function derivedLines(trusted: ReadonlyArray<{ readonly key: string; readonly value: string }>): string[] {
  const value = (key: string) => trusted.find((line) => line.key === key)?.value;
  const state = value("状態");
  // マージ済み・閉じた PR に残ったレビュー依頼は、もう誰も待っていない（依頼が外されずに残るだけ）
  if ((state === "マージ済み" || state === "閉じた") && value("あなたへのレビュー依頼")?.startsWith("あり") === true) return [`あなたのレビューを待っているか: いいえ（PR はもう${state}）`];
  return [];
}

export function factContentOf(item: SourceItem): FactContent {
  const kind = item.latest.fact.trusted.find((line) => line.key === "種類")?.value ?? "";
  return {
    source: sourceOf(item.uri),
    kind,
    title: item.latest.title,
    appLines: [...item.latest.fact.trusted.map((line) => `${line.key}: ${line.value}`), ...derivedLines(item.latest.fact.trusted)],
    external: item.latest.fact.body === "" ? [] : [{ author: item.latest.author ?? "", at: item.latest.sourceUpdatedAt, text: item.latest.fact.body }],
  };
}

export const factMaterialOf = (item: SourceItem): FactMaterial => ({ ...factContentOf(item), id: item.id, url: item.url });

/** 自分で残した To-do の前後の会話を、取り込みが取り直している・取れなかったか（ADR-0010）。取れていれば null */
export const savedContextMarkOf = (item: SourceItem): "取り直す" | "取れなかった" | null => {
  const value = item.latest.fact.trusted.find((line) => line.key === "前後の会話")?.value;
  return value === "取り直す" || value === "取れなかった" ? value : null;
};

/** 自分で To-do・Saved にした事実か（アプリが書いた行で見分ける。どの Source でも、自分で残したものは同じに扱う） */
export const isSelfSaved = (item: SourceItem) => item.latest.fact.trusted.some((line) => line.key === "あなたが残した" && line.value === "あり");

/** 自分で残した To-do・Saved を、もう完了にしたか（routing.spec: 完了にしたものからは新しい Task を作らない） */
export const isCompletedSaved = (item: SourceItem) => isSelfSaved(item) && item.latest.fact.trusted.some((line) => line.key === "状態" && line.value === "完了にした");

const lineOf = (item: SourceItem, key: string) => item.latest.fact.trusted.find((line) => line.key === key)?.value;

// 自分か自分のグループ・チャンネル全員が呼ばれた会話。スレッドへの返信だけで届いた会話も、前の姿で一度でも呼ばれていれば含める
const SLACK_ADDRESSED_REASONS = ["あなたへのメンション", "あなたが入っているグループへのメンション", "あなた宛ての DM"];
const SLACK_ADDRESSED_NAMING = ["あなた", "グループ・チャンネル全員（あなたを名指ししていない）"];
const GITHUB_ADDRESSED_REASONS = ["自分が作った", "担当にされた", "メンションされた"];

const mentionsYou = (reasons: string | null | undefined) => (reasons ?? "").split("・").some((reason) => SLACK_ADDRESSED_REASONS.includes(reason));

const slackAddressed = (item: SourceItem) =>
  mentionsYou(lineOf(item, "取り込んだわけ")) ||
  SLACK_ADDRESSED_NAMING.includes(lineOf(item, "名指し") ?? "") ||
  item.history.some((activity) => activity.changes.some((change) => change.field === "trusted" && change.key === "取り込んだわけ" && mentionsYou(change.before)));

const githubLoginOf = (uri: string) => /^github:\/\/([^@/]+)@/.exec(uri)?.[1];

const githubAddressed = (item: SourceItem) =>
  GITHUB_ADDRESSED_REASONS.includes(lineOf(item, "通知の理由") ?? "") ||
  // 「あり（チーム …）」はチームへの依頼で、自分個人への依頼ではない
  lineOf(item, "あなたへのレビュー依頼") === "あり" ||
  // 自分の PR を見張る取り込みには通知の理由がないので、作った人で見分ける
  (item.latest.author !== null && item.latest.author === githubLoginOf(item.uri));

/**
 * 新しい Task を作れる、自分宛ての事実か（routing.spec 判定 3）。アプリが書いた行から規則で決め、AI には聞かない。
 * Slack・GitHub 以外の Source は、今までどおりすべて自分宛てとして扱う
 */
export const isAddressedToYou = (item: SourceItem) => {
  if (isSelfSaved(item)) return true;
  if (item.uri.startsWith("slack://")) return slackAddressed(item);
  if (item.uri.startsWith("github://")) return githubAddressed(item);
  return true;
};

const NEARBY_HOURS = 1;
const NEARBY_LIMIT = 10;

/**
 * 自分で残した事実の前後 1 時間に、Source で作られた・変わったほかの事実（近い順に上限まで）。何のための To-do かの手がかりにする参考で、Task には紐づけない（routing.spec）。
 * 残した時刻が分からなければ、探さない
 */
export const nearbyFactsOf = (store: SourceItemStore["Service"], item: SourceItem) =>
  Effect.gen(function* () {
    const at = item.latest.sourceUpdatedAt;
    if (at === null || !isSelfSaved(item)) return [] as FactMaterial[];
    const center = Date.parse(at);
    const hour = NEARBY_HOURS * 3600 * 1000;
    const found = yield* store.changedAtSourceBetween(new Date(center - hour).toISOString(), new Date(center + hour).toISOString());
    const distance = (other: SourceItem) => Math.min(...other.history.flatMap((entry) => (entry.sourceAt === null ? [] : [Math.abs(Date.parse(entry.sourceAt) - center)])));
    return found
      .filter((other) => other.id !== item.id)
      .toSorted((a, b) => distance(a) - distance(b))
      .slice(0, NEARBY_LIMIT)
      .map(factMaterialOf);
  });

/**
 * 計画のうち、まだ済んでいない Action Item と完了条件だけを渡す（routing.spec 判定 2 の入力）。済んだ完了条件も渡すのは、完了条件をもう満たしたかを問いの側が読むため。
 * 済んだ・やらなくなった手順と、選び直して取りやめた枝は渡さない（判定の材料にならず、確率を割るだけなので）。
 */
export function planLinesOf(plan: PlanGroup | null): PlanLine[] {
  if (plan === null) return [];
  const walk = (group: PlanGroup, depth: number): PlanLine[] =>
    group.nodes.flatMap((node): PlanLine[] => {
      if (node.type === "group") return walk(node.group, depth + 1);
      if (node.type === "branch") return node.state === "取りやめた" || node.plan === null ? [] : walk(node.plan, depth + 1);
      if (node.type !== "item") return [];
      const { item } = node;
      const kept = item.status === "まだ" || (item.definition.completes && item.status === "済んだ");
      return kept ? [{ title: item.definition.title, status: item.status, completes: item.definition.completes, effort: item.definition.effort, due: item.definition.due, depth }] : [];
    });
  return walk(plan, 0);
}

export const taskMaterialOf = (task: Task, facts: ReadonlyArray<SourceItem> = [], options: { readonly withUrls?: boolean } = {}): TaskMaterial => ({
  id: task.id,
  title: task.title,
  brief: task.brief ?? "",
  status: task.status,
  completion: task.completion,
  due: task.due,
  blocksOthers: task.blocksOthers,
  plan: planLinesOf(task.plan),
  facts: facts.map((fact) => ({ id: fact.id, source: sourceOf(fact.uri), kind: factContentOf(fact).kind, title: fact.latest.title, ...(options.withUrls === true ? { url: fact.url } : {}) })),
});

/** 画面に見せる事実（本文は出さず、アプリが書いた行だけ） */
export const factViewOf = (item: SourceItem): FactView => ({
  id: item.id,
  source: sourceOf(item.uri),
  title: item.latest.title,
  url: item.url,
  lines: item.latest.fact.trusted.map((line) => `${line.key}: ${line.value}`),
  present: item.presence === "あり",
});
