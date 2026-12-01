import { useEffect, useState } from "react";
import { AiCostsBody } from "../../design/screens/AiCosts.js";
import type { AiCostPeriod, AiCostView, Reply } from "../shared/api.js";

/**
 * AI の費用（ai-settings.spec の判断表「1 行の費用をどう見せるか」「期間の合計の出し方」）。見た目は UI デザインの AiCostsBody を使い、ここでは期間ごとに読むだけにする。
 * 金額は main が単価表で数えたものをそのまま出し、ここでは数え直さない（単価表を renderer に持たせないため）
 */
export function AiCosts(props: { load: (period: AiCostPeriod) => Promise<Reply<AiCostView>> }) {
  const [period, setPeriod] = useState<AiCostPeriod>("今月");
  const [reply, setReply] = useState<Reply<AiCostView> | null>(null);
  const { load } = props;
  useEffect(() => {
    let current = true;
    setReply(null);
    void load(period).then((next) => current && setReply(next));
    return () => {
      current = false;
    };
  }, [load, period]);
  return <AiCostsBody period={period} onPeriod={setPeriod} data={reply?.ok === true ? reply.value : null} problem={reply?.ok === false ? reply.reason : null} />;
}
