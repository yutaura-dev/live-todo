/**
 * Task の番号（#12）。題のボタンの中に置くときは aria-hidden にする。
 * ボタンの名前に入れない理由: 名前が「#12 請求書を送る」になると、題で Task を探す操作（読み上げ・テスト）が番号に引きずられるため
 */
export function TaskNumber({ number, hidden = false }: { number: number | null; hidden?: boolean }) {
  if (number === null) return null;
  return (
    <span className="ui-task-number ui-num" aria-hidden={hidden ? "true" : undefined}>
      #{number}
    </span>
  );
}
