import type { Meta, StoryObj } from "@storybook/react-vite";
import { windowed } from "../frame.js";
import { AiCostsScreen } from "./AiCosts.js";
import { Settings } from "./Settings.js";

const meta = {
  title: "UI デザイン/設定/AI の費用",
  component: AiCostsScreen,
  decorators: [windowed],
} satisfies Meta<typeof AiCostsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 設定の画面の、AI の節のすぐ下に置いたところ */
export const 画面の中: Story = { render: () => <Settings /> };

/** 今月の合計と内訳 */
export const ふだん: Story = {};

/** 単価表にないモデル（Azure の独自のデプロイメント名）がある。0 円にせず、合計から除いたと添える */
export const 単価が分からないものがある: Story = { args: { costCase: "単価が分からないものがある" } };

/** provider がトークン数を返さなかった回がある */
export const 数えられない回がある: Story = { args: { costCase: "数えられない回がある" } };

/** 機能を入れた直後など、その期間にまだ呼んでいない */
export const まだ呼んでいない: Story = { args: { costCase: "まだ呼んでいない" } };

/** 期間を選び直して、読んでいるあいだ */
export const 読んでいる: Story = { args: { costCase: "読んでいる" } };
