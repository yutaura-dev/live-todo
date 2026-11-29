/**
 * 実データのうち、ベンチマークで外の AI（OpenAI・Anthropic）に渡してよいもの。quipper（会社）のデータは渡さない。
 * URL だけで見ない理由: 個人のリポジトリや Gmail にも、会社の issue へのリンク・会社のアドレスからのメールが混ざるため。
 * 迷うものは渡さない側に倒すので、quipper の名前を含むものは場所を問わず除く。
 */
const EXCLUDED = /quipper/i;

export function usableForBenchmark(item: {
  readonly source: string;
  readonly externalId: string;
  readonly url: string;
  readonly title: string;
  readonly author: string | null;
  readonly texts: ReadonlyArray<string>;
}): boolean {
  const fields = [item.source, item.externalId, item.url, item.title, item.author ?? "", ...item.texts];
  return !fields.some((field) => EXCLUDED.test(field));
}
