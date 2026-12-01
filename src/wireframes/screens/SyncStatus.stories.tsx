import type { Meta, StoryObj } from "@storybook/react-vite";
import { framed } from "../frame.js";
import { RAIL_BOARD_NOTES, RailBoard, SYNC_EMPTY_NOTES, SYNC_QUESTIONS, SYNC_SCREEN_NOTES, SyncScreen } from "./SyncStatus.js";

const meta = {
  title: "ワイヤーフレーム/取り込みの様子/画面",
  component: SyncScreen,
  decorators: [framed],
  parameters: { wf: { notes: SYNC_SCREEN_NOTES, questions: SYNC_QUESTIONS } },
} satisfies Meta<typeof SyncScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** レールの下端の出し分け（判断表「レールに出す取り込みの様子」）。どれも押すとこの画面へ移る */
export const レールの出し分け: Story = { render: () => <RailBoard />, parameters: { wf: { notes: RAIL_BOARD_NOTES } } };

export const ふだん: Story = {};

/** canvas だけ 2 回失敗している。いちばん古い時刻は 8:55 になる */
export const ひとつだけ遅れている: Story = { name: "1 つだけ遅れている", args: { syncCase: "1 つだけ遅れている" } };

export const 初めの取り込み: Story = { args: { syncCase: "初めの取り込み" } };

/** 取り込めているが、AI の振り分けが追いついていない */
export const 振り分けが溜まっている: Story = { args: { syncCase: "振り分けが溜まっている" } };

export const 取り込めていない: Story = { args: { syncCase: "取り込めていない" } };

export const つなぎ直しが要る: Story = { args: { syncCase: "つなぎ直しが要る" } };

export const 一度に大量に消えた: Story = { args: { syncCase: "一度に大量に消えた" } };

/** 予定を過ぎても取り込みが始まらない（取り込みを回す仕組みが止まった・返ってこない） */
export const 止まっているかもしれない: Story = { args: { syncCase: "止まっているかもしれない" } };

export const アカウントがない: Story = { args: { syncCase: "アカウントがない" }, parameters: { wf: { notes: SYNC_EMPTY_NOTES } } };
