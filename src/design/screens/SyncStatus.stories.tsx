import type { Meta, StoryObj } from "@storybook/react-vite";
import { windowed } from "../frame.js";
import { SyncStatus } from "./SyncStatus.js";

const meta = {
  title: "UI デザイン/取り込みの様子",
  component: SyncStatus,
  decorators: [windowed],
} satisfies Meta<typeof SyncStatus>;

export default meta;
type Story = StoryObj<typeof meta>;

/** レールの「9:02 に取り込みました」を押すと開く */
export const ふだん: Story = {};

/** canvas だけ 2 回失敗している。すべて取り込めた時刻は、いちばん古い 8:53 になる */
export const ひとつだけ遅れている: Story = { name: "1 つだけ遅れている", args: { syncCase: "1 つだけ遅れている" } };

export const 初めの取り込み: Story = { args: { syncCase: "初めの取り込み" } };

/** 取り込めているが、AI の振り分けが追いついていない */
export const 振り分けが溜まっている: Story = { args: { syncCase: "振り分けが溜まっている" } };

export const 取り込めていない: Story = { args: { syncCase: "取り込めていない" } };

export const つなぎ直しが要る: Story = { args: { syncCase: "つなぎ直しが要る" } };

export const 一度に大量に消えた: Story = { args: { syncCase: "一度に大量に消えた" } };

/** 予定を 10 分過ぎても取り込みが始まらない */
export const 止まっているかもしれない: Story = { args: { syncCase: "止まっているかもしれない" } };

export const アカウントがない: Story = { args: { syncCase: "アカウントがない" } };
