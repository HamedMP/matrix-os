import type { ReactNode } from "react";

type EmptyStateProps = {
  readonly icon: ReactNode;
  readonly title: string;
  readonly body: string;
  readonly action?: ReactNode;
  readonly size?: "page" | "card";
};

export const EmptyState = ({ icon, title, body, action, size = "page" }: EmptyStateProps) => (
  <div
    className={
      size === "page"
        ? "flex flex-col items-center gap-2 px-6 py-20 text-center [&>svg]:size-6 [&>svg]:text-brand"
        : "flex flex-col items-center gap-2 px-4 py-8 text-center [&>svg]:size-5 [&>svg]:text-muted-foreground"
    }
  >
    {icon}
    <h2 className="text-heading text-balance">{title}</h2>
    <p className="max-w-80 text-muted-foreground text-pretty">{body}</p>
    {action === undefined ? null : <div className="mt-2 flex">{action}</div>}
  </div>
);
