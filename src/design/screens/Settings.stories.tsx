import type { Meta, StoryObj } from "@storybook/react-vite";
import { CHECK_FAILED_ROLES, CHECKING_ROLES, KEY_NEEDED_ROLES, Settings, SETUP_ROLES, SHARED_KEY_ROLES, SUSPENDED_ROLES } from "./Settings.js";
import { windowed } from "../frame.js";

const meta = {
  title: "UI デザイン/設定/画面",
  component: Settings,
  decorators: [windowed],
} satisfies Meta<typeof Settings>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ふだん: Story = {};

/** 3 つそろうまでは、AI の項目だけを出す */
export const 初めての起動: Story = { args: { roles: SETUP_ROLES } };

/** 選んだ AI のプロバイダのキーがまだなければ、その場で貼り付けてもらう */
export const APIキーを入れる: Story = { name: "API キーを入れる", args: { roles: KEY_NEEDED_ROLES } };

/** 同じプロバイダのキーをもう保存していれば、聞き直さない */
export const 同じキーを使う: Story = { args: { roles: SHARED_KEY_ROLES } };

export const 確かめている: Story = { args: { roles: CHECKING_ROLES } };

export const 確かめたが通らない: Story = { args: { roles: CHECK_FAILED_ROLES } };

/** どれかの認証が通らないと、直すまでアプリ全体を止める */
export const AIの認証が通らない: Story = { name: "AI の認証が通らない", args: { roles: SUSPENDED_ROLES } };
