import type { ReactNode } from "react";

type SettingRowProps = {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly control?: ReactNode;
  readonly icon?: ReactNode;
  readonly id?: string;
};

const SettingRow = ({ title, description, control, icon, id }: SettingRowProps) => (
  <div
    id={id}
    data-slot="setting-row"
    className={`flex scroll-m-20 items-center gap-3 border-b border-border px-4 last:border-b-0 ${description === undefined ? "min-h-10 py-1.5" : "min-h-12 py-2.5"}`}
  >
    {icon === undefined ? null : (
      <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
    )}
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-2 text-body font-medium text-foreground">{title}</span>
      {description === undefined ? null : (
        <span className="text-small text-pretty text-muted-foreground">{description}</span>
      )}
    </span>
    {control === undefined ? null : <span className="flex shrink-0 items-center gap-2">{control}</span>}
  </div>
);

const SettingGroup = ({ children, label }: { readonly children: ReactNode; readonly label?: string }) => (
  <div
    role={label === undefined ? undefined : "group"}
    aria-label={label}
    className="flex flex-col overflow-hidden rounded-lg border border-border bg-card"
  >
    {children}
  </div>
);

type SettingSectionProps = {
  readonly title: string;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly id?: string;
};

const SettingSection = ({ title, description, actions, children, id }: SettingSectionProps) => (
  <section id={id} className="flex scroll-m-20 flex-col gap-2.5">
    <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
      <div className="flex min-w-60 flex-1 flex-col gap-0.5">
        <h2 className="text-heading text-balance">{title}</h2>
        {description === undefined ? null : <p className="text-small text-muted-foreground">{description}</p>}
      </div>
      {actions === undefined ? null : <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
    {children}
  </section>
);

export { SettingGroup, SettingRow, SettingSection };
