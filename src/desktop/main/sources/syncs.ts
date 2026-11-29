import { Effect } from "effect";
import { Sync } from "../../../domain/sync/sync.js";
import { documentsOf } from "../../../store/document-store.js";
import { makeKeyedLock } from "../../../store/keyed-lock.js";

// アカウントの画面からも読むので、SyncRunner とは別に置く（account-service と sync-runner が互いに読み込み合わないように）
export const syncs = documentsOf("sync", Sync);

// 取り込み（SyncRunner）と、外す・つなぐ（AccountService）の両方が同じ記録を書くので、鍵は両方から取れるここに 1 つ置く
export const lockSync = Effect.runSync(makeKeyedLock);
