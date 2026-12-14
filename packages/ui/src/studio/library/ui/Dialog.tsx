"use client";

import { X } from "lucide-react";
import { useId, type FormEventHandler, type ReactNode } from "react";
import { Icon } from "./shared";

export function Sheet({ title, onClose, onSubmit, children, footer }: {
  title: string; onClose: () => void; onSubmit?: FormEventHandler<HTMLFormElement>;
  children: ReactNode; footer?: ReactNode;
}) {
  const heading = useId();
  return <form className="st-lib-sheet" aria-labelledby={heading} onSubmit={onSubmit ?? (event => event.preventDefault())}>
    <header><h2 id={heading}>{title}</h2><Icon icon={X} label="Close menu" action={onClose} /></header>
    {children}
    {footer && <footer>{footer}</footer>}
  </form>;
}
