"use client";

import { useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function Drawer({ title, trigger, children }: {
  title: string;
  trigger: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  return (
    <div className="drawer">
      <button type="button" className="drawer-trigger" aria-label={title}
        aria-haspopup="dialog" onClick={() => ref.current?.showModal()}>
        {trigger}
      </button>
      <dialog ref={ref} aria-labelledby={label} onClick={(event) => {
        if (event.target === ref.current || (event.target as Element).closest("a")) ref.current?.close();
      }}>
        <div className="min-h-full p-5">
          <div className="mb-5 flex items-center justify-between border-b pb-3">
            <strong id={label}>{title}</strong>
            <button type="button" aria-label="关闭" className="icon-button" onClick={() => ref.current?.close()}>
              <X size={20} strokeWidth={1.65} />
            </button>
          </div>
          {children}
        </div>
      </dialog>
    </div>
  );
}
