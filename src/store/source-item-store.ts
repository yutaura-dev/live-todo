import { and, eq, inArray, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SourceItem } from "../domain/source-item/source-item.js";
import { StoreDatabase } from "./database.js";
import { sourceItems } from "./schema.js";
import { StoreCorrupted } from "./task-store.js";

const codec = Schema.fromJsonString(SourceItem);
const decode = (id: string, body: string) => Schema.decodeUnknownEffect(codec)(body).pipe(Effect.mapError((error) => new StoreCorrupted({ taskId: `source-item:${id}`, message: error.message })));

export class SourceItemStore extends Context.Service<
  SourceItemStore,
  {
    save(item: SourceItem, key: { accountId: string; externalId: string }): Effect.Effect<void>;
    /** 外の ID を変えずに中身だけを書き換える（見張りのように、通知とは別の口から届いた変化を書くため） */
    replace(item: SourceItem): Effect.Effect<void>;
    find(id: string): Effect.Effect<Option.Option<SourceItem>, StoreCorrupted>;
    findByUri(uri: string): Effect.Effect<Option.Option<SourceItem>, StoreCorrupted>;
    /** その開く先（url）を持つ事実を取り込んだか（画面から開いてよいリンクかを決めるため） */
    hasUrl(url: string): Effect.Effect<boolean>;
    findByExternal(accountId: string, externalId: string): Effect.Effect<Option.Option<SourceItem>, StoreCorrupted>;
    findMany(ids: ReadonlyArray<string>): Effect.Effect<ReadonlyArray<SourceItem>, StoreCorrupted>;
    /** そのアカウントで Source にある事実の数（一度に大量に消えたかを決めるため） */
    countPresent(accountId: string): Effect.Effect<number, StoreCorrupted>;
    /** Source で作られた・変わった時刻（履歴の sourceAt）が、from から to の間にある事実（To-do の前後に起きた事実を、参考の材料にするため） */
    changedAtSourceBetween(from: string, to: string): Effect.Effect<ReadonlyArray<SourceItem>, StoreCorrupted>;
    /** そのアカウントで Source にある事実と、その外の ID（カーソルを捨てたあとに、届かなかったものと突き合わせるため） */
    presentOf(accountId: string): Effect.Effect<ReadonlyArray<{ externalId: string; item: SourceItem }>, StoreCorrupted>;
  }
>()("live-todo/store/SourceItemStore") {
  static readonly layer = Layer.effect(
    SourceItemStore,
    Effect.gen(function* () {
      const db = yield* StoreDatabase;
      const one = (rows: ReadonlyArray<{ id: string; body: string }>) => (rows[0] === undefined ? Effect.succeed(Option.none()) : Effect.map(decode(rows[0].id, rows[0].body), Option.some));
      const save = (item: SourceItem, key: { accountId: string; externalId: string }) => {
        const row = { id: item.id, uri: item.uri, accountId: key.accountId, externalId: key.externalId, body: Schema.encodeUnknownSync(codec)(item) as string };
        return db.insert(sourceItems).values(row).onConflictDoUpdate({ target: sourceItems.id, set: row }).pipe(Effect.asVoid, Effect.orDie);
      };
      return SourceItemStore.of({
        save,
        replace: (item) => db.update(sourceItems).set({ body: Schema.encodeUnknownSync(codec)(item) as string }).where(eq(sourceItems.id, item.id)).pipe(Effect.asVoid, Effect.orDie),
        find: (id) => db.select().from(sourceItems).where(eq(sourceItems.id, id)).pipe(Effect.orDie, Effect.flatMap(one)),
        findByUri: (uri) => db.select().from(sourceItems).where(eq(sourceItems.uri, uri)).pipe(Effect.orDie, Effect.flatMap(one)),
        hasUrl: (url) =>
          db
            .select({ id: sourceItems.id })
            .from(sourceItems)
            .where(sql`json_extract(${sourceItems.body}, '$.url') = ${url}`)
            .limit(1)
            .pipe(Effect.orDie, Effect.map((rows) => rows.length > 0)),
        findByExternal: (accountId, externalId) =>
          db.select().from(sourceItems).where(and(eq(sourceItems.accountId, accountId), eq(sourceItems.externalId, externalId))).pipe(Effect.orDie, Effect.flatMap(one)),
        countPresent: (accountId) =>
          db.select().from(sourceItems).where(eq(sourceItems.accountId, accountId)).pipe(
            Effect.orDie,
            Effect.flatMap((rows) => Effect.forEach(rows, (row) => decode(row.id, row.body))),
            Effect.map((items) => items.filter((item) => item.presence === "あり").length),
          ),
        presentOf: (accountId) =>
          db.select().from(sourceItems).where(eq(sourceItems.accountId, accountId)).pipe(
            Effect.orDie,
            Effect.flatMap((rows) => Effect.forEach(rows, (row) => Effect.map(decode(row.id, row.body), (item) => ({ externalId: row.externalId, item })))),
            Effect.map((entries) => entries.filter((entry) => entry.item.presence === "あり")),
          ),
        changedAtSourceBetween: (from, to) =>
          db
            .select()
            .from(sourceItems)
            // 時刻の書き方（Z・+09:00）が Source ごとに違っても比べられるよう、文字列ではなく julianday で比べる
            .where(
              sql`exists (select 1 from json_each(${sourceItems.body}, '$.history') as h where julianday(json_extract(h.value, '$.sourceAt')) between julianday(${from}) and julianday(${to}))`,
            )
            .pipe(Effect.orDie, Effect.flatMap((rows) => Effect.forEach(rows, (row) => decode(row.id, row.body)))),
        findMany: (ids) =>
          ids.length === 0
            ? Effect.succeed([])
            : db.select().from(sourceItems).where(inArray(sourceItems.id, [...ids])).pipe(Effect.orDie, Effect.flatMap((rows) => Effect.forEach(rows, (row) => decode(row.id, row.body)))),
      });
    }),
  );
}
