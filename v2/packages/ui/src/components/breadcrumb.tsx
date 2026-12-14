import { ChevronRight } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { cn } from "../lib/utils";

type Crumb = {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly onSelect?: () => void;
};

const crumbClass =
  "flex min-w-0 shrink items-center gap-1.5 rounded-sm px-1 py-0.5 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

const Breadcrumb = ({ label, items }: { readonly label: string; readonly items: readonly Crumb[] }) => (
  <nav aria-label={label} className="flex min-w-0 items-center gap-0.5 text-small">
    {items.map((item, position) => {
      const last = position === items.length - 1;
      return (
        <Fragment key={item.key}>
          {position === 0 ? null : (
            <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-faint-foreground" />
          )}
          {last || item.onSelect === undefined ? (
            <span
              aria-current={last ? "page" : undefined}
              className={cn(crumbClass, "font-medium", last ? "text-foreground" : "text-muted-foreground")}
            >
              {item.icon}
              <span className="truncate">{item.label}</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={item.onSelect}
              className={cn(
                crumbClass,
                "font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              )}
            >
              {item.icon}
              <span className="truncate">{item.label}</span>
            </button>
          )}
        </Fragment>
      );
    })}
  </nav>
);

export { Breadcrumb, type Crumb };
