import type { Meta, StoryObj } from "@storybook/react-vite";
import { framed } from "../frame.js";
import { TREND_NOTES, TREND_QUESTIONS, TrendBoard, TrendSingle } from "./RoutingTrend.js";
import { SYNC_QUESTIONS, SYNC_SCREEN_NOTES, SyncScreen } from "./SyncStatus.js";

const meta = {
  title: "ワイヤーフレーム/取り込みの様子/振り分け待ちの推移",
  component: TrendSingle,
  decorators: [framed],
  parameters: { wf: { notes: TREND_NOTES, questions: TREND_QUESTIONS } },
} satisfies Meta<typeof TrendSingle>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 画面の中での置き場所（振り分け待ちの数のすぐ下） */
export const 画面の中: Story = { render: () => <SyncScreen syncCase="振り分けが溜まっている" />, parameters: { wf: { notes: SYNC_SCREEN_NOTES, questions: SYNC_QUESTIONS } } };

/** 窓と線の形の出し分け */
export const 出し分け: Story = { render: () => <TrendBoard /> };

/** 1 時間の窓で、振り分けが進んで減っている */
export const 減っている: Story = { args: { trendCase: "減っている" } };

/** 15 分の窓で、初めの取り込みが届いて増えた */
export const 増えている: Story = { args: { trendCase: "増えている" } };

/** 5 分の窓で、横ばい（AI に届いていないかもしれない） */
export const 進んでいない: Story = { args: { trendCase: "進んでいない" } };

/** 6 時間の窓で、起動する前の区間は線を引かない */
export const 起動した直後: Story = { args: { trendCase: "起動した直後" } };

/** 1 時間の窓で、振り分け待ちがなくなった */
export const なくなった: Story = { args: { trendCase: "なくなった" } };
