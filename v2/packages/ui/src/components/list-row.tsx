import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { ReactNode } from "react";

type ListRowProps = useRender.ComponentProps<"button"> & {
  readonly icon: ReactNode;
  readonly label: string;
  readonly description?: string;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  readonly highlighted?: boolean;
};

const ListRow = ({ icon, label, description, meta, actions, highlighted = false, render, ...props }: ListRowProps) => {
  const main = useRender({
    defaultTagName: "button",
    render,
    props: mergeProps<"button">(
      {
        className:
          "flex min-w-0 flex-1 items-center gap-2.5 self-stretch rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
        children: (
          <>
            {icon}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body text-foreground">{label}</span>
              {description === undefined ? null : (
                <span className="truncate text-caption text-muted-foreground">{description}</span>
              )}
            </span>
          </>
        ),
      },
      props,
    ),
  });
  return (
    <div
      data-highlighted={highlighted ? "" : undefined}
      className={
        description === undefined
          ? "group/row flex h-row items-center gap-2 rounded-sm px-2 hover:bg-accent data-highlighted:bg-accent"
          : "group/row flex min-h-11 items-center gap-2 rounded-sm px-2 hover:bg-accent data-highlighted:bg-accent"
      }
    >
      {main}
      {meta === undefined ? null : (
        <span className="flex shrink-0 items-center gap-1.5 text-caption text-faint-foreground tabular-nums">
          {meta}
        </span>
      )}
      {actions === undefined ? null : (
        <span className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity duration-(--duration-press) ease-press group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
          {actions}
        </span>
      )}
    </div>
  );
};

export { ListRow };
