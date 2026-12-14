import type { ReactNode } from "react";

type PageLayoutProps = {
  readonly title: string;
  readonly description?: string;
  readonly icon?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
};

export const PageLayout = ({ title, description, icon, actions, children }: PageLayoutProps) => (
  <div className="flex flex-col gap-7">
    <header className="flex items-center gap-3">
      {icon === undefined ? null : (
        <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-card text-muted-foreground [&_svg]:size-5">
          {icon}
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h1 className="text-title text-balance">{title}</h1>
        {description === undefined ? null : (
          <p className="flex items-center gap-1.5 text-body text-pretty text-muted-foreground">{description}</p>
        )}
      </div>
      {actions === undefined ? null : <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
    {children}
  </div>
);
