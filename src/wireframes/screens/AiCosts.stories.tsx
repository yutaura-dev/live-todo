import type { Meta, StoryObj } from "@storybook/react-vite";
import { framed } from "../frame.js";
import { COSTS_NOTES, COSTS_QUESTIONS, CostsSingle } from "./AiCosts.js";
import { Settings, SETTINGS_NOTES, SETTINGS_QUESTIONS } from "./Settings.js";

const meta = {
  title: "ワイヤーフレーム/設定/AI の費用",
  component: CostsSingle,
  decorators: [framed],
  parameters: { wf: { notes: COSTS_NOTES, questions: COSTS_QUESTIONS } },
} satisfies Meta<typeof CostsSingle>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 画面の中での置き場所（AI の節のすぐ下） */
export const 画面の中: Story = { render: () => <Settings />, parameters: { wf: { notes: SETTINGS_NOTES, questions: SETTINGS_QUESTIONS } } };

/** 今月の合計と内訳 */
export const ふだん: Story = { args: { costCase: "ふだん" } };

/** 単価表にないモデル（Azure の独自のデプロイメント名）がある */
export const 単価が分からないものがある: Story = { args: { costCase: "単価が分からないものがある" } };

/** provider がトークン数を返さなかった回がある */
export const 数えられない回がある: Story = { args: { costCase: "数えられない回がある" } };

/** 機能を入れた直後など、その期間にまだ呼んでいない */
export const まだ呼んでいない: Story = { args: { costCase: "まだ呼んでいない" } };

/** 先月を選んだ */
export const 先月: Story = { args: { costCase: "先月" } };
