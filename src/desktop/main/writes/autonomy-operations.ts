import type { Account } from "../../../domain/account/account.js";
import type { Level } from "../../../domain/autonomy/autonomy-policy.js";
import { AGENT_OPERATIONS } from "../agent/agent-operations.js";
import { OPEN_PULL_REQUEST_OPERATION, PUSH_OPERATION } from "./push-fix.js";
import { WRITE_OPERATIONS } from "./write-provider.js";

type Operation = { readonly name: string; readonly label: string; readonly level: Level };
/** Source の種類ごとに、書き込む先がそのアカウントに属する操作（Gmail・Slack にはまだ書き込みがない） */
const SOURCE_OPERATIONS: Record<string, ReadonlyArray<Operation>> = { github: [...WRITE_OPERATIONS, PUSH_OPERATION, OPEN_PULL_REQUEST_OPERATION], gmail: [], slack: [] };
export const operationsOf = (account: Pick<Account, "origin">): ReadonlyArray<Operation> => SOURCE_OPERATIONS[account.origin.split("://")[0] ?? ""] ?? [];
export const UNBOUND_OPERATIONS: ReadonlyArray<Operation> = AGENT_OPERATIONS;
export const ALL_OPERATIONS: ReadonlyArray<Operation> = [...Object.values(SOURCE_OPERATIONS).flat(), ...UNBOUND_OPERATIONS];

/** 範囲の画面に並べる（上限を決められる）アカウント */
export const listedInPolicy = (account: Account) => account.status === "つないでいる" || account.status === "つなぎ直しが要る";

/** 書き込む先の URI を持つ、つないでいるアカウント（origin が一致するもの） */
export const ownerOf = (all: ReadonlyArray<Account>, uri: string) => all.find((account) => account.status === "つないでいる" && (uri === account.origin || uri.startsWith(`${account.origin}/`)));
