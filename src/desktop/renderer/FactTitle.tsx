import type { FactView } from "../shared/api.js";

const opensInBrowser = (url: string | null): url is string => url !== null && URL.canParse(url) && new URL(url).protocol === "https:";

/** 事実の題。開く先があれば、題から元の項目を既定のブラウザで開ける（開いてよいかは main が取り込んだ事実かで確かめ直す） */
export function FactTitle({ fact }: { fact: Pick<FactView, "title" | "url"> }) {
  if (!opensInBrowser(fact.url)) return <span>{fact.title}</span>;
  return (
    <a className="ui-fact-link" href={fact.url} target="_blank" rel="noreferrer">
      {fact.title}
    </a>
  );
}
