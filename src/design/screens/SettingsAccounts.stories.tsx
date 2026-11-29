import type { Meta, StoryObj } from "@storybook/react-vite";
import { AccountDialog } from "./SettingsAccounts.js";
import { windowed } from "../frame.js";

const meta = {
  title: "UI デザイン/設定/アカウント",
  component: AccountDialog,
  decorators: [windowed],
  args: { flow: { kind: "足す", step: "選ぶ" } },
} satisfies Meta<typeof AccountDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const 種類を選ぶ: Story = {};
export const Slackを選んだ: Story = { name: "Slack を選んだ", args: { flow: { kind: "足す", step: "選ぶ", selected: "slack" } } };
export const GitHubをつなぐ: Story = { name: "GitHub をつなぐ", args: { flow: { kind: "足す", step: "つなぐ", source: "github" } } };
export const GitHubのトークンが通らない: Story = { name: "GitHub のトークンが通らない", args: { flow: { kind: "足す", step: "つなぐ", source: "github", check: "通らない" } } };
export const キーチェーンが使えない: Story = { args: { flow: { kind: "足す", step: "つなぐ", source: "github", check: "保存できない" } } };
export const GitHubをつなぎ直す: Story = { name: "GitHub をつなぎ直す", args: { flow: { kind: "つなぎ直す", source: "github" } } };
export const Slackにログインしている: Story = { name: "Slack にログインしている", args: { flow: { kind: "足す", step: "つなぐ", source: "slack" } } };
export const Microsoftにサインインしている: Story = { name: "Microsoft にサインインしている", args: { flow: { kind: "足す", step: "つなぐ", source: "outlook" } } };
export const 範囲と名前: Story = { args: { flow: { kind: "足す", step: "範囲と名前" } } };
export const 外したアカウントと同じ: Story = { args: { flow: { kind: "足す", step: "同じアカウント", which: "外した" } } };
export const もう足しているアカウント: Story = { args: { flow: { kind: "足す", step: "同じアカウント", which: "足している" } } };
export const 範囲を狭める: Story = { args: { flow: { kind: "範囲を変える", source: "github" } } };
export const 権限が増える範囲に広げる: Story = { args: { flow: { kind: "範囲を変える", source: "outlook" } } };
export const 外す: Story = { args: { flow: { kind: "外す" } } };
