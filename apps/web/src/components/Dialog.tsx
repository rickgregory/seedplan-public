import { useEffect, useLayoutEffect, useRef } from "react";
import { useUnsaved } from "../hooks";

/**
 * A form in a native modal dialog: focus stays inside and returns to where it came from. Escape or a click outside
 * closes it, asking first if something has been entered.
 */
export function Dialog({ title, dirty, onClose, children }: { title: string; dirty: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const downOutside = useRef(false);
  useUnsaved(dirty);
  useLayoutEffect(() => {
    const d = ref.current!, opener = document.activeElement;
    if (!d.open) d.showModal();
    return () => { d.close(); if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);
  useEffect(() => { ref.current?.querySelector<HTMLElement>("input, select, textarea")?.focus(); }, []);
  const dismiss = () => { if (!dirty || confirm("Discard what you've entered?")) onClose(); };
  return (
    <dialog ref={ref} className="dlg" aria-label={title}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); dismiss(); } }}
      onCancel={(e) => { e.preventDefault(); dismiss(); }} onClose={() => { if (ref.current) onClose(); }}
      onMouseDown={(e) => { downOutside.current = e.target === ref.current; }}
      onClick={(e) => { if (downOutside.current && e.target === ref.current) dismiss(); }}>
      <div className="panel">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
