import { Maximize2, Minimize2, Minus, X } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";

import { cn } from "../lib/utils";
import { AppTile } from "./app-tile";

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
  readonly zoomed?: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly layer: number;
  readonly onClose: () => void;
  readonly onMinimize: () => void;
  readonly onZoom: () => void;
  readonly onFocus: () => void;
  readonly header?: HeaderHandlers;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
};

const tones = {
  close: {
    focused: "bg-window-close",
    idle: "bg-window-inactive group-hover/lights:bg-window-close group-focus-within/lights:bg-window-close",
  },
  minimize: {
    focused: "bg-window-minimize",
    idle: "bg-window-inactive group-hover/lights:bg-window-minimize group-focus-within/lights:bg-window-minimize",
  },
  zoom: {
    focused: "bg-window-zoom",
    idle: "bg-window-inactive group-hover/lights:bg-window-zoom group-focus-within/lights:bg-window-zoom",
  },
} as const;

type LightProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly tone: keyof typeof tones;
  readonly focused: boolean;
  readonly onPress: () => void;
};

const Light = ({ label, icon, tone, focused, onPress }: LightProps) => (
  <button
    type="button"
    aria-label={label}
    onClick={onPress}
    className={cn(
      "relative grid size-3 place-items-center rounded-full text-window-glyph outline-none before:absolute before:-inset-x-1 before:-inset-y-3 focus-visible:ring-2 focus-visible:ring-ring",
      "[&_svg]:size-2 [&_svg]:opacity-0 group-focus-within/lights:[&_svg]:opacity-100 group-hover/lights:[&_svg]:opacity-100",
      focused ? tones[tone].focused : tones[tone].idle,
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
  zoomed = false,
  x,
  y,
  width,
  height,
  layer,
  onClose,
  onMinimize,
  onZoom,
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
    data-zoomed={zoomed ? "" : undefined}
    onPointerDownCapture={onFocus}
    onFocusCapture={onFocus}
    style={{ translate: `${x}px ${y}px`, width, height, zIndex: layer }}
    className={cn(
      "absolute top-0 left-0 flex flex-col overflow-hidden rounded-xl border bg-background text-foreground outline-none",
      focused
        ? "border-input shadow-[0_24px_64px_var(--shadow-window),0_2px_4px_var(--shadow-contact)]"
        : "border-border shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)]",
    )}
  >
    <header
      {...header}
      className="flex h-titlebar shrink-0 touch-none items-center gap-2 border-b border-border bg-background pr-2 pl-3 select-none"
    >
      <div className="group/lights flex items-center gap-2">
        <Light label={`Close ${title}`} icon={<X strokeWidth={3} />} tone="close" focused={focused} onPress={onClose} />
        <Light
          label={`Minimize ${title}`}
          icon={<Minus strokeWidth={3} />}
          tone="minimize"
          focused={focused}
          onPress={onMinimize}
        />
        <Light
          label={zoomed ? `Restore ${title}` : `Zoom ${title}`}
          icon={zoomed ? <Minimize2 strokeWidth={3} /> : <Maximize2 strokeWidth={3} />}
          tone="zoom"
          focused={focused}
          onPress={onZoom}
        />
      </div>
      <span className="ml-3 flex min-w-0 flex-1 items-center gap-2">
        <AppTile size="window" icon={icon} />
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
