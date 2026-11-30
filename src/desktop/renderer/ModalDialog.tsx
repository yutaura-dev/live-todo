import { type ReactNode, useEffect, useId, useRef } from "react";

/**
 * 画面の上に開くダイアログ。Esc・外側のクリックで閉じたら onClose を呼ぶ（中身は呼ぶ側が消す）。
 * デザインの OpenDialog を使わない理由: あちらはストーリーで開いたところを見せるためのもので、閉じたことを呼ぶ側に知らせない
 */
export function ModalDialog(props: { title: string; wide?: boolean; lead?: ReactNode; footer: ReactNode; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    // happy-dom などテストの環境には showModal がないので、開いた印だけを付ける
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else dialog.setAttribute("open", "");
    // showModal() は、スクロールできる中身の箱を最初のフォーカス先に選んでしまうので、決めた欄へ移し直す
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`ui ui-dialog${props.wide ? " ui-dialog--wide" : ""}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <div className="ui-dialog-body ui-dialog-body--scroll">
        <div className="ui-stack-8">
          {props.lead}
          <h1 id={titleId} className="ui-dialog-title">
            {props.title}
          </h1>
        </div>
        {props.children}
      </div>
      <div className="ui-dialog-foot">{props.footer}</div>
    </dialog>
  );
}
