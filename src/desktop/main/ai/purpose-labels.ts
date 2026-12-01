import {
  arrivalImpactQuestion,
  blockingNowQuestion,
  blocksOthersQuestion,
  detachNeedsReplanQuestion,
  factBelongsToTaskQuestion,
  factRequestsWorkQuestion,
  factSameAsProposalQuestion,
  itemEffortQuestion,
  optionAspectsQuestion,
  priorityLevelQuestion,
  recommendationQuestion,
  workNeedsNewActionQuestion,
  workOutlivesTaskQuestion,
} from "../../../llm/decision/questions/index.js";
import {
  deadlineWriting,
  extractWorkWriting,
  planFromStepsWriting,
  planStepsWriting,
  planWriting,
  pointDetailsWriting,
  proposalReasonWriting,
  recommendationReasonWriting,
  recurringDraftWriting,
  rewriteTaskWriting,
  taskDraftWriting,
} from "../../../llm/generation/writings/index.js";

// 定義の purpose から引く理由: ID の文字列を写すと、問い・書き物の ID を変えたときに言葉が付かなくなったのに気づけないため
const LABELS: Record<string, string> = {
  [factRequestsWorkQuestion.purpose]: "事実が作業を求めているか（振り分け）",
  [factBelongsToTaskQuestion.purpose]: "事実がどの Task のものか（振り分け）",
  [workOutlivesTaskQuestion.purpose]: "作業が Task のあとも残るか（振り分け）",
  [workNeedsNewActionQuestion.purpose]: "新しく行動が要るか（振り分け）",
  [factSameAsProposalQuestion.purpose]: "提案と同じ事実か（振り分け）",
  [arrivalImpactQuestion.purpose]: "届いた事実で Task の何が変わるか",
  [detachNeedsReplanQuestion.purpose]: "事実を外したあと計画を見直すか",
  [blocksOthersQuestion.purpose]: "返事が他の人を止めているか",
  [priorityLevelQuestion.purpose]: "優先度を決める",
  [blockingNowQuestion.purpose]: "止めている Task を今すぐにするか",
  [optionAspectsQuestion.purpose]: "選択肢の良し悪し（分かれ道）",
  [recommendationQuestion.purpose]: "おすすめの選択肢（分かれ道）",
  [itemEffortQuestion.purpose]: "手順の手間",
  [extractWorkWriting.purpose]: "事実が求める作業を切り出す（振り分け）",
  [taskDraftWriting.purpose]: "Task の題と状況を書く",
  [proposalReasonWriting.purpose]: "提案の理由を書く",
  [planWriting.purpose]: "計画を立てる",
  [planStepsWriting.purpose]: "手順を書く",
  [planFromStepsWriting.purpose]: "手順から計画を立てる",
  [rewriteTaskWriting.purpose]: "届いたものを受けて Task を書き直す",
  [pointDetailsWriting.purpose]: "得るもの・失うものを書く（分かれ道）",
  [recommendationReasonWriting.purpose]: "おすすめの理由を書く（分かれ道）",
  [deadlineWriting.purpose]: "期日を読み取る",
  [recurringDraftWriting.purpose]: "定期の Task の下書き",
};

/** AI の費用の内訳で、用途（問い・書き物の ID）を何に使ったかの言葉にする。決めていない ID はそのまま見せる */
export const purposeLabel = (purpose: string) => LABELS[purpose] ?? purpose;
