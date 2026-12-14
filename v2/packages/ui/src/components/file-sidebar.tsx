import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { ReactNode } from "react";

const FileSidebar = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <nav
    aria-label={label}
    className="flex h-full w-55 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-chrome px-2 py-2.5"
  >
    {children}
  </nav>
);

const FileSidebarHeading = ({ children }: { readonly children: string }) => (
  <p className="pt-1 text-caption font-medium tracking-wider text-faint-foreground uppercase select-none first:pt-0">
    {children}
  </p>
);

type FileSidebarRowProps = useRender.ComponentProps<"button"> & {
  readonly icon: ReactNode;
  readonly label: string;
  readonly selected?: boolean;
};

const FileSidebarRow = ({ icon, label, selected = false, render, ...props }: FileSidebarRowProps) =>
  useRender({
    defaultTagName: "button",
    render,
    props: mergeProps<"button">(
      {
        className:
          "flex h-6 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-small text-muted-foreground outline-none select-none hover:bg-sidebar-hover focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-sidebar-selected aria-[current=page]:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0",
        "aria-current": selected ? "page" : undefined,
        children: (
          <>
            {icon}
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </>
        ),
      },
      props,
    ),
  });

export { FileSidebar, FileSidebarHeading, FileSidebarRow };
