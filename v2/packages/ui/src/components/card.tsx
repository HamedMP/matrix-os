import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type CardProps = {
  readonly title?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
};

const Card = ({ title, action, children, className }: CardProps) => (
  <section className={cn("flex flex-col rounded-lg border border-border bg-card px-3.5 py-3", className)}>
    {title === undefined ? null : (
      <header className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-body font-semibold text-card-foreground">{title}</h2>
        {action}
      </header>
    )}
    {children}
  </section>
);

type StatProps = { readonly label: string; readonly value: number };

const Stat = ({ label, value }: StatProps) => (
  <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-card px-3.5 py-3">
    <span className="text-small text-muted-foreground">{label}</span>
    <span className="text-title tabular-nums">{value}</span>
  </section>
);

export { Card, Stat };
