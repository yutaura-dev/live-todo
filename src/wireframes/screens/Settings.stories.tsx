import type { Meta, StoryObj } from "@storybook/react-vite";
import { framed } from "../frame.js";
import { CHECK_FAILED_ROLES, CHECKING_ROLES, KEY_NEEDED_ROLES, Settings, SHARED_KEY_ROLES, SETTINGS_NOTES, SETTINGS_QUESTIONS, SETUP_NOTES, SETUP_ROLES, SUSPENDED_ROLES } from "./Settings.js";

const meta = {
  title: "ワイヤーフレーム/設定/画面",
  component: Settings,
  decorators: [framed],
  parameters: { wf: { notes: SETTINGS_NOTES, questions: SETTINGS_QUESTIONS } },
} satisfies Meta<typeof Settings>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ふだん: Story = {};

/** 3 つそろうまでは、AI の項目だけを出す（ほかの項目は、AI がないと動かない） */
export const 初めての起動: Story = { args: { roles: SETUP_ROLES }, parameters: { wf: { notes: SETUP_NOTES } } };

/** 選んだ AI のプロバイダのキーがまだなければ、その場で貼り付けてもらう */
export const APIキーを入れる: Story = { name: "API キーを入れる", args: { roles: KEY_NEEDED_ROLES }, parameters: { wf: { notes: SETUP_NOTES } } };

/** 同じプロバイダのキーをもう保存していれば、聞き直さない */
export const 同じキーを使う: Story = { args: { roles: SHARED_KEY_ROLES }, parameters: { wf: { notes: SETUP_NOTES } } };

/** 確かめているあいだは、その使い道のボタンだけを止める */
export const 確かめている: Story = { args: { roles: CHECKING_ROLES }, parameters: { wf: { notes: SETUP_NOTES } } };

/** 確かめたが通らなかった。直し方をその場に出し、選んだものは残す */
export const 確かめたが通らない: Story = { args: { roles: CHECK_FAILED_ROLES }, parameters: { wf: { notes: SETUP_NOTES } } };

/** どれかの認証が通らないと、直すまでアプリ全体を止める */
export const AIの認証が通らない: Story = { name: "AI の認証が通らない", args: { roles: SUSPENDED_ROLES } };
