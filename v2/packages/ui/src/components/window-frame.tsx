import { Minus, X } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";

import { cn } from "../lib/utils";

type HeaderHandlers = Pick<
  ComponentProps<"header">,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onDoubleClick"
>;

type WindowFrameProps = {
  readonly ref?: Ref<HTMLElement>;
  readonly title: string;
  readonly subtitle?: string;
  readonly icon: ReactNode;
  readonly focused: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly layer: number;
  readonly onClose: () => void;
  readonly onMinimize: () => void;
  readonly onFocus: () => void;
  readonly header?: HeaderHandlers;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
};

const Light = ({
  label,
  icon,
  tone,
  onPress,
}: {
  label: string;
  icon: ReactNode;
  tone: "close" | "minimize" | "idle";
  onPress: () => void;
}) => (
  <button
    type="button"
    aria-label={label}
    onClick={onPress}
    className={cn(
      "relative grid size-3 place-items-center rounded-full text-background outline-none before:absolute before:-inset-x-1 before:-inset-y-2 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-2 [&_svg]:opacity-0 group-hover/lights:[&_svg]:opacity-100 group-hover/lights:bg-faint-foreground",
      tone === "close" && "bg-destructive group-hover/lights:bg-destructive",
      tone === "minimize" && "bg-faint-foreground",
      tone === "idle" && "bg-input",
    )}
  >
    {icon}
  </button>
);

const WindowFrame = ({
  ref,
  title,
  subtitle,
  icon,
  focused,
  x,
  y,
  width,
  height,
  layer,
  onClose,
  onMinimize,
  onFocus,
  header,
  actions,
  children,
}: WindowFrameProps) => (
  <section
    ref={ref}
    aria-label={title}
    tabIndex={-1}
    data-focused={focused ? "" : undefined}
    onPointerDownCapture={onFocus}
    onFocusCapture={onFocus}
    style={{ translate: `${x}px ${y}px`, width, height, zIndex: layer }}
    className={cn(
      "absolute top-0 left-0 flex flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground outline-none",
      focused ? "shadow-lg" : "shadow-md",
    )}
  >
    <header
      {...header}
      className="flex h-9 shrink-0 touch-none items-center gap-2 border-b border-border bg-background pr-2 pl-3 select-none"
    >
      <div className="group/lights flex items-center gap-2">
        <Light
          label={`Close ${title}`}
          icon={<X strokeWidth={3} />}
          tone={focused ? "close" : "idle"}
          onPress={onClose}
        />
        <Light
          label={`Minimize ${title}`}
          icon={<Minus strokeWidth={3} />}
          tone={focused ? "minimize" : "idle"}
          onPress={onMinimize}
        />
      </div>
      <span className="ml-1 flex min-w-0 flex-1 items-center gap-2 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
        {icon}
        <span className="truncate text-body font-medium">{title}</span>
        {subtitle === undefined ? null : (
          <span className="truncate text-caption text-faint-foreground">{subtitle}</span>
        )}
      </span>
      {actions}
    </header>
    <div className="min-h-0 flex-1 overflow-auto">{children}</div>
  </section>
);

export { WindowFrame };
