import { Effect, Option } from "effect";
import { withdraw, Write } from "../../../domain/write/write.js";
import { documentsOf } from "../../../store/document-store.js";
import { makeKeyedLock } from "../../../store/keyed-lock.js";

export const writes = documentsOf("write", Write);

// 承認（WriteService）と、取り込み・アカウントを外したときの取りやめが同じ書き込みを書くので、鍵は両方から取れるここに 1 つ置く。
// 別々の鍵だと、承認待ちを読んだ承認と取りやめが追い越し合い、取りやめたはずの書き込みが外に出る
export const lockWrite = Effect.runSync(makeKeyedLock);

/** 承認待ちの書き込みのうち match に当たるものを、書き込む意味がなくなったとして取りやめる（取りやめたものを返す） */
export const withdrawPending = (match: (write: Write) => boolean) =>
  Effect.gen(function* () {
    const withdrawn: Write[] = [];
    for (const write of (yield* writes.all()).filter((w) => w.stage === "承認待ち" && match(w))) {
      yield* lockWrite(`write:${write.id}`)(
        Effect.gen(function* () {
          const latest = yield* writes.find(write.id);
          if (Option.isNone(latest) || !match(latest.value)) return;
          const next = yield* withdraw(latest.value, { kind: "app" }).pipe(Effect.option);
          if (Option.isNone(next)) return;
          yield* writes.save(next.value);
          withdrawn.push(next.value);
        }),
      );
    }
    return withdrawn;
  });

/** 書き込み先がこのアカウント（origin）の中にあるか */
export const toAccount = (origin: string) => (write: Write) => write.subject.uri === origin || write.subject.uri.startsWith(`${origin}/`);
