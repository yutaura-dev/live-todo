import type { Meta, StoryObj } from "@storybook/react-vite";
import { framed } from "../frame.js";
import { AccountDialog, ACCOUNT_DIALOG_NOTES, ACCOUNT_DIALOG_QUESTIONS } from "./SettingsAccounts.js";

const meta = {
  title: "ワイヤーフレーム/設定/アカウント",
  component: AccountDialog,
  decorators: [framed],
  parameters: { wf: { notes: ACCOUNT_DIALOG_NOTES, questions: ACCOUNT_DIALOG_QUESTIONS } },
  args: { flow: { kind: "足す", step: "選ぶ" } },
} satisfies Meta<typeof AccountDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const 種類を選ぶ: Story = {};

/** 会社の Slack は、ブラウザのセッションを使うので、管理者に確かめるよう注意を出す（ADR-0010） */
export const Slackを選んだ: Story = { name: "Slack を選んだ", args: { flow: { kind: "足す", step: "選ぶ", selected: "slack" } } };

export const GitHubをつなぐ: Story = { name: "GitHub をつなぐ", args: { flow: { kind: "足す", step: "つなぐ", source: "github" } } };

export const GitHubのトークンが通らない: Story = { name: "GitHub のトークンが通らない", args: { flow: { kind: "足す", step: "つなぐ", source: "github", check: "通らない" } } };

/** キーチェーンが使えないときは、平文では保存しない */
export const キーチェーンが使えない: Story = { args: { flow: { kind: "足す", step: "つなぐ", source: "github", check: "保存できない" } } };

/** トークンが切れたので、入れ直す */
export const GitHubをつなぎ直す: Story = { name: "GitHub をつなぎ直す", args: { flow: { kind: "つなぎ直す", source: "github" } } };

export const Slackにログインしている: Story = { name: "Slack にログインしている", args: { flow: { kind: "足す", step: "つなぐ", source: "slack", check: "確かめている" } } };

/** Microsoft は device code 認証（ADR-0017） */
export const Microsoftにサインインしている: Story = { name: "Microsoft にサインインしている", args: { flow: { kind: "足す", step: "つなぐ", source: "outlook", check: "確かめている" } } };

export const 範囲と名前: Story = { args: { flow: { kind: "足す", step: "範囲と名前" } } };

/** Slack は、canvas を取り込むかだけを選べる */
export const Slackの範囲と名前: Story = { name: "Slack の範囲と名前", args: { flow: { kind: "足す", step: "範囲と名前", source: "slack" } } };

/** 外したのと同じアカウントを足そうとしたら、前のアカウントに戻す */
export const 外したアカウントと同じ: Story = { args: { flow: { kind: "足す", step: "同じアカウント", which: "外した" } } };

export const もう足しているアカウント: Story = { args: { flow: { kind: "足す", step: "同じアカウント", which: "足している" } } };

/** 狭めると、範囲から外れた事実を消す */
export const 範囲を狭める: Story = { args: { flow: { kind: "範囲を変える", source: "github" } } };

/** 権限が増える範囲に広げると、サインインし直しが要る（ADR-0017） */
export const 権限が増える範囲に広げる: Story = { args: { flow: { kind: "範囲を変える", source: "outlook" } } };

/** canvas を外すと、取り込んだ canvas の事実を範囲の外として消す */
export const Slackのcanvasを外す: Story = { name: "Slack の canvas を外す", args: { flow: { kind: "範囲を変える", source: "slack", canvas: "外す" } } };

/** canvas を足すと、canvas の取り込みを初めからやり直す（つなぎ直しは要らない） */
export const Slackのcanvasを足す: Story = { name: "Slack の canvas を足す", args: { flow: { kind: "範囲を変える", source: "slack", canvas: "足す" } } };

export const 外す: Story = { args: { flow: { kind: "外す" } } };
