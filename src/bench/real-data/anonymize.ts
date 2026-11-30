/**
 * 実データ（会社のデータを含む）を、ベンチマークのケースにする前に匿名化する。
 * 置き換える語の表（組織・リポジトリ・サービス・チャンネル・社外の会社 など）と人の名前は、それ自体が会社の情報なので、コミットしないファイル（bench-data/anonymize.json）に置き、ここには規則だけを書く。
 * 表にない固有名は見つけられないので、書き出す前に leaksIn で、表の語・人・自分・sensitive が残っていないかを確かめる（残っていたら書き出さない）。
 */
export type AnonymizeRules = {
  /** [元の語, 置き換える語]。長いものから当てる */
  readonly replace: ReadonlyArray<readonly [string, string]>;
  /** 人の名前・アカウント。並べた順に member-a, member-b … にする */
  readonly people: ReadonlyArray<string>;
  /** 自分のアカウント。ふつうのアカウント名（taro-y）にする（"you" にすると、自分あてだという手がかりが変わるため） */
  readonly self: ReadonlyArray<string>;
  /** 置き換えはしないが、残っていたら書き出さない語 */
  readonly sensitive?: ReadonlyArray<string>;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SELF = "taro-y";

export function makeAnonymizer(rules: AnonymizeRules) {
  const replace = [...rules.replace].toSorted((a, b) => b[0].length - a[0].length);
  const people = new Map<string, string>();
  rules.people.forEach((name, i) => people.set(name, `member-${String.fromCharCode(97 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ""}`));
  for (const name of rules.self) people.set(name, SELF);
  const byLength = [...people].toSorted((a, b) => b[0].length - a[0].length);
  const numbers = new Map<string, string>();
  let next = 40100;
  const number = (n: string) => {
    if (!numbers.has(n)) numbers.set(n, String((next += 37)));
    return numbers.get(n)!;
  };
  const ids = new Map<string, string>();
  const id = (value: string) => {
    if (!ids.has(value)) ids.set(value, `id-${ids.size + 1}`);
    return ids.get(value)!;
  };

  const text = (s: string) => {
    let t = s
      // ほかのサービスへのリンクの中に、URL を符号化して埋め込んだもの（番号やリポジトリ名が残る）
      .replace(/\[[^\]]*\]\(https:\/\/claude\.ai\/new\?q=[^)]*\)/g, "")
      .replace(/https:\/\/claude\.ai\/new\?q=\S+/g, "")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, id)
      .replace(/<@[A-Z0-9]{8,12}>|&lt;@[A-Z0-9]{8,12}&gt;/g, "@member-x")
      .replace(/\b[CSUDGT][0-9A-Z]{8,11}\b/g, (m) => (/[0-9]/.test(m) ? `C${number(m).padStart(9, "0")}` : m))
      .replace(/\bp1[0-9]{15}\b/g, (m) => `p17${number(m)}00000000`)
      .replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, "192.0.2.10")
      .replace(/\b\d{5,11}\b/g, number);
    for (const [from, to] of replace) t = t.split(from).join(to);
    for (const [name, to] of byLength) t = t.replace(new RegExp(`(?<![A-Za-z0-9_-])${escape(name)}(?![A-Za-z0-9_-])`, "g"), to);
    return t;
  };

  const deep = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((v) => deep(v));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v, k)]));
    if (typeof value !== "string") return value;
    if (key === "id") return id(value);
    // 送り主の欄に付く休みの予定などの添え書きは落とす
    if (key === "author") return text(value.replace(/\(.*\)$/, ""));
    return text(value);
  };

  const watched = [...rules.replace.map(([from]) => from.toLowerCase()), ...rules.people, ...rules.self, ...(rules.sensitive ?? []).map((w) => w.toLowerCase())];
  return Object.assign((value: unknown) => deep(value), {
    /** 残っている、表の語・人・自分・sensitive（小文字で比べる） */
    leaksIn: (s: string) => [...new Set(watched.filter((word) => s.toLowerCase().includes(word.toLowerCase())))],
  });
}
export type Anonymizer = ReturnType<typeof makeAnonymizer>;
