import type { PriorityLevel } from "../../llm/shared/vocabulary.js";
import type { BoardCard } from "../shared/api.js";

export const LEVELS: ReadonlyArray<PriorityLevel> = ["今すぐ", "今日中", "3 日以内", "10 日以内", "30 日以内", "それより先でよい"];

/**
 * 見通しのまとまり。期日の確認待ち・ラベル未定はユーザーに決めてもらうので今すぐの上、まだ一度も決めていないものは決まるまでいちばん下。
 * 期日の確認待ちをいちばん上にするのは、もう間に合わないものは放っておくほど選べることが減る（延ばしてもらう相談も遅れる）ため（src/wireframes/horizon.ts と同じ並び）
 */
export type GroupKey = "期日の確認待ち" | "ラベル未定" | PriorityLevel | "未判定";
const ORDER: ReadonlyArray<GroupKey> = ["期日の確認待ち", "ラベル未定", ...LEVELS, "未判定"];
const ALWAYS_SHOWN: ReadonlySet<GroupKey> = new Set(["今すぐ", "今日中"]);

export type LateStatus = "期日の確認待ち（過ぎた）" | "期日の確認待ち（過ぎそう）";
export const isLate = (status: BoardCard["priority"]["status"]): status is LateStatus => status === "期日の確認待ち（過ぎた）" || status === "期日の確認待ち（過ぎそう）";

/** 過ぎたものは言い切り、過ぎそうなものは「このままだと」と和らげる（間に合わせられることもあるため） */
export const lateHeadingOf = (status: LateStatus): string => (status === "期日の確認待ち（過ぎた）" ? "期日を過ぎています" : "このままだと期日に間に合いません");

/** 決め直している間は前のラベルのまま並べる（prioritization.spec）ので、ラベルがあればその段に置く。期日の確認待ちはラベルを今すぐで持つが、今すぐの段には置かない */
const keyOf = (card: BoardCard): GroupKey =>
  isLate(card.priority.status) ? "期日の確認待ち" : card.priority.status === "ラベル未定" ? "ラベル未定" : (card.priority.level ?? "未判定");

export type HorizonGroup = { key: GroupKey; cards: BoardCard[] };

const overdue = (card: BoardCard) => Number(card.priority.status === "期日の確認待ち（過ぎた）");
const withinGroup = (cards: ReadonlyArray<BoardCard>, key: GroupKey) =>
  cards
    .filter((card) => keyOf(card) === key)
    // sort は安定なので、同じ重みどうしは届いた順のまま
    .toSorted((a, b) => overdue(b) - overdue(a) || Number(b.mark !== "なし") - Number(a.mark !== "なし") || Number(b.blocksOthers) - Number(a.blocksOthers));

export function groupForHorizon(cards: ReadonlyArray<BoardCard>): HorizonGroup[] {
  const open = cards.filter((card) => card.status === "やること");
  return ORDER.map((key) => ({ key, cards: withinGroup(open, key) })).filter((group) => group.cards.length > 0 || ALWAYS_SHOWN.has(group.key));
}

/** 見通しと同じ順に、段に分けずに並べる（カンバンの列の中） */
export const byPriority = (cards: ReadonlyArray<BoardCard>): BoardCard[] => ORDER.flatMap((key) => withinGroup(cards, key));

/** 遠い段ほど小さく見せる（近いものほど、開かずに手を付けられるだけの情報を出す） */
export const densityOf = (key: GroupKey): "row" | "line" => (key === "10 日以内" || key === "30 日以内" || key === "それより先でよい" ? "line" : "row");
