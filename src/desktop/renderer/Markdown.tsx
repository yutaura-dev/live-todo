import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * AI の答え（PR の本文などの影響を受ける、信頼できない文字列）を Markdown として表示する。
 * react-markdown は文字列中の HTML を要素にせず、javascript: などの URL も外す。
 * 画像は読み込まない: 外部の画像を読むと、開いたことが相手に伝わるため。
 * リンクは今のアプリ（src/renderer）のように preload の openExternal を呼ばず、新しいウィンドウとして開かせる。
 * 開いてよいかは main の setWindowOpenHandler が確かめるので、事実のリンク（FactTitle）と同じ道を通す
 */
const components: Components = {
  img: ({ alt }) => <span className="ui-markdown-image">{alt ? `[画像: ${alt}]` : "[画像]"}</span>,
  a: ({ href, children }) => (
    <a className="ui-fact-link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
};

export function Markdown(props: { text: string }) {
  return (
    <div className="ui-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {props.text}
      </ReactMarkdown>
    </div>
  );
}
