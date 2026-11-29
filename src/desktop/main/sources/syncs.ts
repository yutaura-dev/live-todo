import { Sync } from "../../../domain/sync/sync.js";
import { documentsOf } from "../../../store/document-store.js";

// アカウントの画面からも読むので、SyncRunner とは別に置く（account-service と sync-runner が互いに読み込み合わないように）
export const syncs = documentsOf("sync", Sync);
