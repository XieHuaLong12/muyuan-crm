'use client';
import { useRef } from 'react';
import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
export function Dialog({
  inline = false,
  open,
  onClose,
  title,
  children,
  className = '',
}: {
  inline?: boolean;
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const rememberOpener = (event: Event) => {
    const el = document.activeElement;
    opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
    // React autoFocus fires before the focus trap is installed, leaving no
    // previous target for Shift+Tab. Apply the same intent inside the scope.
    if (event.target instanceof HTMLElement) {
      const initial = event.target.querySelector<HTMLElement>('[data-dialog-focus]:not(:disabled)');
      if (initial && initial.getClientRects().length) {
        initial.focus({ preventScroll: true });
        if (document.activeElement === initial) event.preventDefault();
      }
    }
  };
  // Dialogs can open from a deep link without a mounted Radix Trigger. Without
  // a return target WebKit leaves focus outside the document after Escape.
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    const el = opener.current;
    opener.current = null;
    // A successor form may already have its own focus. Never steal it back.
    if (document.activeElement && document.activeElement !== document.body) return;
    if (el?.isConnected && !el.closest('[inert],[aria-hidden=true]')) el.focus({ preventScroll: true });
    if (document.activeElement === document.body && !document.querySelector('[role=dialog][data-state=open]')) {
      const main = document.getElementById('bos-main');
      if (main && !main.closest('[inert],[aria-hidden=true]')) main.focus({ preventScroll: true });
    }
  };
  if (inline)
    return (
      <section className="v3-inline-form">
        <div className="dialog-head">
          <h2>{title}</h2>
          <button className="v3-icon" onClick={onClose} aria-label="关闭编辑">
            <X size={20} />
          </button>
        </div>
        {children}
      </section>
    );
  return (
    <D.Root
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <D.Portal>
        <D.Overlay className="dialog-overlay" />
        <D.Content
          onOpenAutoFocus={rememberOpener}
          onCloseAutoFocus={restoreFocus}
          className={`dialog-content ${className}`}
          aria-describedby={undefined}
        >
          <div className="dialog-head">
            <D.Title>{title}</D.Title>
            <D.Close className="icon-button" aria-label="关闭">
              <X size={20} />
            </D.Close>
          </div>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
