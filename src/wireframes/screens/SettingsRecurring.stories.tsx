import type { Meta, StoryObj } from "@storybook/react-vite";
import { framed } from "../frame.js";
import { RecurringDialog, RECURRING_DIALOG_NOTES, RECURRING_DIALOG_QUESTIONS } from "./SettingsRecurring.js";

const meta = {
  title: "ワイヤーフレーム/設定/定期の Task",
  component: RecurringDialog,
  decorators: [framed],
  parameters: { wf: { notes: RECURRING_DIALOG_NOTES, questions: RECURRING_DIALOG_QUESTIONS } },
  args: { mode: "足す" },
} satisfies Meta<typeof RecurringDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 直近の回の作る日をもう過ぎているので、作るか見送るかを選ぶ */
export const 足す: Story = {};

export const タイトルが空: Story = { args: { mode: "タイトルが空" } };

/** いつ作るかを直して、直近の回が新しく過ぎた扱いになる */
export const 直す: Story = { args: { mode: "直す" } };

export const また使う: Story = { args: { mode: "また使う" } };

export const 消す: Story = { args: { mode: "消す" } };
