import { useEffect, useState } from "react";

const TICK = 30_000;
// 刻みがこれより空いたら、Mac がスリープしていたとみなす（タイマーはスリープの間は進まない）
const SLEPT = 2 * 60_000;

/**
 * 画面の時計。取り込みの様子（予定から何分過ぎたか・今の位置）を、main の知らせを待たずに進める。
 * main ではなく画面で数える理由: 取り込みを回す仕組みが止まったときは、main からの知らせも止まるため（sync.spec の判断表「止まっていないか」）。
 * awakeSince はスリープから戻った時刻。スリープしていた間は予定から過ぎた時間に数えない（戻った直後に止まっていると知らせないため）
 */
export function useClock() {
  const [clock, setClock] = useState<{ now: string; awakeSince?: string }>(() => ({ now: new Date().toISOString() }));
  useEffect(() => {
    let last = Date.now();
    const timer = setInterval(() => {
      const current = Date.now();
      const slept = current - last > SLEPT;
      last = current;
      const now = new Date(current).toISOString();
      setClock((previous) => (slept ? { now, awakeSince: now } : { ...previous, now }));
    }, TICK);
    return () => clearInterval(timer);
  }, []);
  return clock;
}
