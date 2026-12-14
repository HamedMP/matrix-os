import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { ReactNode } from "react";

import { StatusDot } from "./status";

const columns =
  "grid grid-cols-[minmax(0,1fr)_repeat(3,4.5rem)] items-center gap-x-4 @2xl/directory:grid-cols-[minmax(0,1.3fr)_minmax(0,1.7fr)_repeat(3,4.5rem)]";

type Count = { readonly value: number; readonly label: string; readonly status?: "working" | "needs-you" };

type DirectoryListProps = {
  readonly label: string;
  readonly columns: readonly [string, string, string, string, string];
  readonly children: ReactNode;
};

const DirectoryList = ({ label, columns: headings, children }: DirectoryListProps) => {
  const [name, detail, ...counts] = headings;
  return (
    <div className="@container/directory overflow-hidden rounded-lg border border-border bg-card">
      <div
        aria-hidden="true"
        className="flex h-8 items-center border-b border-border bg-muted pr-16 pl-3 text-caption text-muted-foreground select-none"
      >
        <span className={`min-w-0 flex-1 ${columns}`}>
          <span className="truncate">{name}</span>
          <span className="hidden truncate @2xl/directory:block">{detail}</span>
          {counts.map((count) => (
            <span key={count} className="truncate">
              {count}
            </span>
          ))}
        </span>
      </div>
      <div role="list" aria-label={label} className="flex flex-col divide-y divide-border">
        {children}
      </div>
    </div>
  );
};

const CountCell = ({ count }: { readonly count: Count }) =>
  count.value === 0 ? (
    <span className="text-faint-foreground" aria-label={`No ${count.label}`}>
      –
    </span>
  ) : (
    <span className="flex items-center gap-1.5 text-foreground" aria-label={`${count.value} ${count.label}`}>
      {count.status === undefined ? null : <StatusDot status={count.status} />}
      {count.value}
    </span>
  );

type DirectoryRowProps = useRender.ComponentProps<"button"> & {
  readonly icon: ReactNode;
  readonly label: string;
  readonly detail: string;
  readonly counts: readonly [Count, Count, Count];
  readonly actions?: ReactNode;
};

const DirectoryRow = ({ icon, label, detail, counts, actions, render, ...props }: DirectoryRowProps) => {
  const main = useRender({
    defaultTagName: "button",
    render,
    props: mergeProps<"button">(
      {
        className: `h-12 min-w-0 flex-1 pl-3 text-left text-body tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${columns}`,
        children: (
          <>
            <span className="flex min-w-0 items-center gap-2.5 [&_svg]:size-4 [&_svg]:shrink-0">
              {icon}
              <span className="truncate font-medium text-foreground">{label}</span>
            </span>
            <span className="hidden truncate text-small text-muted-foreground @2xl/directory:block" title={detail}>
              {detail}
            </span>
            {counts.map((count) => (
              <CountCell key={count.label} count={count} />
            ))}
          </>
        ),
      },
      props,
    ),
  });
  return (
    <div
      role="listitem"
      className="group/row flex items-center transition-colors duration-(--duration-press) ease-press hover:bg-accent has-focus-visible:bg-accent"
    >
      {main}
      <span className="flex w-16 shrink-0 items-center justify-end gap-0.5 pr-2 opacity-0 transition-opacity duration-(--duration-press) ease-press group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
        {actions}
      </span>
    </div>
  );
};

const DirectoryNotice = ({ children }: { readonly children: ReactNode }) => (
  <div
    role="listitem"
    className="flex h-12 items-center gap-2 bg-muted pr-2 pl-3 text-body text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0"
  >
    {children}
  </div>
);

export { DirectoryList, DirectoryNotice, DirectoryRow, type Count };
