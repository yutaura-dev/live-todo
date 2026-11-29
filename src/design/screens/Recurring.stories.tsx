import type { Meta, StoryObj } from "@storybook/react-vite";
import { Recurring, RecurringDialog } from "./Recurring.js";
import { windowed } from "../frame.js";

const meta = {
  title: "UI デザイン/定期の Task/画面",
  component: Recurring,
  decorators: [windowed],
} satisfies Meta<typeof Recurring>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ふだん: Story = {};

export const まだない: Story = { args: { rules: [] } };

export const 足す: StoryObj<typeof RecurringDialog> = { render: () => <RecurringDialog mode="足す" /> };
export const タイトルが空: StoryObj<typeof RecurringDialog> = { render: () => <RecurringDialog mode="タイトルが空" /> };
export const 直す: StoryObj<typeof RecurringDialog> = { render: () => <RecurringDialog mode="直す" /> };
export const また使う: StoryObj<typeof RecurringDialog> = { render: () => <RecurringDialog mode="また使う" /> };
export const 消す: StoryObj<typeof RecurringDialog> = { render: () => <RecurringDialog mode="消す" /> };
