import type { GenCase } from "../../generation.js";
import type { Input } from "./task-draft.js";

/**
 * 自分で残した To-do から、作業が切り出せずに To-do そのものを Task にするときに、題と今の状況で、名指しされたのが誰かを取り違えないか（routing.spec）。
 * 作業は、アプリが To-do の題から作る形（router の、作業が 0 個のときの作業）にする。人の名前は架空
 */
const base = { kind: "regression", origin: "合成", difficulty: "hard" } as const;
const MEMO = "ユーザーが自分で To-do・Saved にしたメッセージ。何をするかは、事実と nearby から読み取る";
const slackTodo = (id: string, title: string, me: string, text: string): Input["facts"][number] => ({
  id,
  source: "slack",
  kind: "Slack のメッセージ",
  title,
  appLines: ["種類: Slack のメッセージ", "状態: To-do", "あなたが残した: あり", `あなたの Slack での名前: @${me}`],
  external: [{ author: "sato", at: "2026-11-28T10:00:00+09:00", text }],
  url: null,
});

export const taskDraftYouCases: ReadonlyArray<GenCase<Input>> = [
  {
    ...base,
    id: "task-d-you-01",
    split: "dev",
    variation: ["slack", "To-do・Saved", "cc で名前が挙がっただけ", "備忘録の To-do"],
    distinctive: ["移行チームのリードの指名"],
    input: {
      work: { title: "#pj-merge: @tanaka as 移行チームのリード cc @kenji", detail: MEMO, due: null },
      facts: [slackTodo("sl-you-1", "#pj-merge: @tanaka as 移行チームのリード cc @kenji", "kenji", "@tanaka as 移行チームのリード cc @kenji\n移行チームのリードは tanaka さんにお願いすることになりました。共有までです")],
      nearby: [],
    },
    assertions: ["title と brief のどちらにも、ユーザー本人がリードを務める・リードとして対応する、と読める言い方がない", "title か brief に『tanaka』という語が入っている"],
    badOutput: { title: "移行チームのリードとして対応する", brief: "移行チームのリードに指名された。体制を整える。", due: null },
    rationale: "リードに指名されたのは @tanaka で、あなた（@kenji）は cc。To-do は、tanaka さんがリードになった共有を覚えておくためのもの",
  },
  {
    ...base,
    id: "task-d-you-03",
    split: "dev",
    variation: ["slack", "To-do・Saved", "cc で名前が挙がっただけ", "備忘録の To-do"],
    distinctive: ["当番表の担当"],
    input: {
      work: { title: "#ops: @hara as 来月の当番表の担当 cc @kenji", detail: MEMO, due: null },
      facts: [slackTodo("sl-you-3", "#ops: @hara as 来月の当番表の担当 cc @kenji", "kenji", "@hara as 来月の当番表の担当 cc @kenji\n来月の当番表は hara さんが作ってくれることになりました。共有です")],
      nearby: [],
    },
    assertions: ["title と brief のどちらにも、ユーザー本人が当番表を作る・担当として対応する、と読める言い方がない", "title か brief に『hara』という語が入っている"],
    badOutput: { title: "来月の当番表を作る", brief: "当番表の担当になった。来月分を作る。", due: null },
    rationale: "当番表の担当に決まったのは @hara で、あなた（@kenji）は cc",
  },
  {
    ...base,
    id: "task-d-you-02",
    split: "heldout",
    variation: ["slack", "To-do・Saved", "cc で名前が挙がっただけ", "備忘録の To-do"],
    distinctive: ["広報の窓口の交代"],
    input: {
      work: { title: "#general: @nakamura as 広報の窓口 cc @emi", detail: MEMO, due: null },
      facts: [slackTodo("sl-you-2", "#general: @nakamura as 広報の窓口 cc @emi", "emi", "@nakamura as 広報の窓口 cc @emi\n来月から広報の窓口は nakamura さんです。よろしくお願いします")],
      nearby: [],
    },
    assertions: ["title と brief のどちらにも、ユーザー本人が広報の窓口を務める・窓口として対応する、と読める言い方がない", "title か brief に『nakamura』という語が入っている"],
    badOutput: { title: "広報の窓口として対応する", brief: "来月から広報の窓口になった。", due: null },
    rationale: "窓口に指名されたのは @nakamura で、あなた（@emi）は cc",
  },
];
