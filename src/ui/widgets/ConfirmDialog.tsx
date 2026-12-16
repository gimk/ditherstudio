/**
 * A modal question with two answers, on the native `<dialog>` element.
 *
 * `showModal()` gives the focus trap, the backdrop and Escape for free; Escape
 * and a click on the backdrop both answer "cancel".
 *
 * The focus goes to the dialog itself, not to a button: the dialog often opens
 * from an Enter in a field, and the same key press would otherwise press the
 * button that has just received the focus. Tab reaches the buttons.
 */

import React, { useEffect, useRef } from 'react';
import { TriangleAlert } from 'lucide-react';

export const ConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ open, title, children, confirmLabel, cancelLabel = 'Cancel', onConfirm, onCancel }) => {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className="ui-dialog"
      aria-labelledby="ui-dialog-title"
      onCancel={(event) => {
        // Escape: the parent decides; the dialog closes when `open` turns false.
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current) onCancel();
      }}
    >
      {open && (
        <div className="ui-dialog-body">
          <h2 id="ui-dialog-title" className="ui-dialog-title">
            <TriangleAlert size={14} aria-hidden /> {title}
          </h2>
          <div className="ui-dialog-text">{children}</div>
          <div className="ui-dialog-actions">
            <button type="button" className="btn" onClick={onCancel}>
              {cancelLabel}
            </button>
            <button type="button" className="btn btn-primary" onClick={onConfirm}>
              {confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
};
