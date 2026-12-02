// UI primitives on the token system, built on Radix for focus management,
// dismissal, and accessibility.
import { GettingStartedBlocker, useWindowBounds } from "@matrix-os/ui";
import * as RadixContextMenu from "@radix-ui/react-context-menu";
import * as RadixDialog from "@radix-ui/react-dialog";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import { useState, type CSSProperties, type ReactNode, type ButtonHTMLAttributes } from "react";
import { DESKTOP_Z_INDEX } from "./layering";

type ButtonVariant = "primary" | "ghost" | "danger" | "subtle";

const BUTTON_STYLES: Record<ButtonVariant, CSSProperties> = {
  primary: { background: "var(--accent)", color: "var(--text-on-accent)" },
  ghost: { background: "transparent", color: "var(--text-secondary)" },
  subtle: { background: "var(--bg-hover)", color: "var(--text-primary)" },
  danger: { background: "var(--danger-muted)", color: "var(--danger-text)" },
};

export function Button({
  variant = "subtle",
  className = "",
  style,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button
      type="button"
      className={`matrix-control-${variant} no-drag inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors duration-100 hover:brightness-105 disabled:opacity-50 ${className}`}
      style={{ ...BUTTON_STYLES[variant], ...style }}
      {...props}
    />
  );
}

export function IconButton({
  label,
  className = "",
  active = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  const button = (
    <button
      type="button"
      aria-label={label}
      className={`no-drag inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-100 ${className}`}
      style={{
        color: active ? "var(--accent-text)" : "var(--text-tertiary)",
        background: active ? "var(--accent-muted)" : "transparent",
      }}
      onMouseEnter={(e) => {
        if (!active) e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        if (!active) e.currentTarget.style.background = "transparent";
      }}
      {...props}
    />
  );
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{button}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          sideOffset={6}
          className="z-[100] rounded-md px-2 py-1 text-xs"
          style={{ background: "var(--forest-deep)", color: "var(--forest-foreground)", boxShadow: "var(--shadow-2)" }}
        >
          {label}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

export function Dialog({
  open,
  onClose,
  children,
  width = 480,
  title = "Dialog",
  role = "dialog",
  placement = "top",
  top = "18vh",
  preserveTitlebar = false,
  onCloseAutoFocus,
  modal = true,
  trigger,
  onOpenChange,
  portalContainer,
  centerX,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  title?: string;
  role?: "dialog" | "alertdialog";
  placement?: "top" | "center";
  top?: string;
  preserveTitlebar?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  modal?: boolean;
  trigger?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  portalContainer?: HTMLElement | null;
  centerX?: number;
}) {
  const contained = Boolean(portalContainer);
  // An alert belongs to the window that asked: it dims and centers on that window only.
  const alert = role === "alertdialog" && !contained;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const bounds = useWindowBounds(anchor, alert && open);
  return (
    <>
    {alert ? <span ref={setAnchor} hidden /> : null}
    <RadixDialog.Root modal={modal} open={open} onOpenChange={(next) => { if (onOpenChange) onOpenChange(next); else if (!next) onClose(); }}>
      {trigger ? <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger> : null}
      <RadixDialog.Portal container={portalContainer ?? undefined}>
        {preserveTitlebar && open ? (
          <div
            aria-hidden="true"
            data-dialog-titlebar
            className={`titlebar-drag ${contained ? "absolute" : "fixed"} inset-x-0 top-0`}
            style={{ height: "var(--titlebar-height)", pointerEvents: "auto", zIndex: DESKTOP_Z_INDEX.dialog }}
          />
        ) : null}
        <RadixDialog.Overlay data-alert-overlay={alert ? "" : undefined} className={`${contained ? "absolute" : "fixed"} ${bounds ? "" : "inset-0"}`} style={{
          zIndex: DESKTOP_Z_INDEX.dialog,
          background: "var(--overlay-dim)",
          ...(preserveTitlebar ? { top: "var(--titlebar-height)" } : {}),
          ...(alert ? { backdropFilter: "blur(4px)" } : {}),
          ...bounds,
        }} />
        <RadixDialog.Content
          onCloseAutoFocus={onCloseAutoFocus}
          role={role}
          aria-describedby={undefined}
          className={`dialog-fade-in ${contained ? "absolute flex min-h-0 flex-col overflow-hidden" : "fixed"} left-1/2 rounded-xl border focus:outline-none ${alert ? "overflow-y-auto" : ""} ${
            placement === "center" || alert ? "" : "-translate-x-1/2"
          }`}
          style={{
            zIndex: DESKTOP_Z_INDEX.dialog,
            width,
            ...(centerX === undefined ? {} : { left: centerX }),
            maxWidth: contained ? "calc(100% - 32px)" : "calc(100vw - 32px)",
            background: "var(--bg-overlay)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-3)",
            ...(placement === "center" ? {
              top: "50%",
              transform: "translate(-50%, -50%)",
              ...(contained ? { height: "calc(100% - 32px)" } : {}),
              maxHeight: contained ? "calc(100% - 32px)" : "calc(100vh - 32px)",
            } : { top }),
            ...(alert ? {
              ...(bounds ? { left: bounds.left + bounds.width / 2 } : {}),
              top: bounds ? bounds.top + bounds.height / 2 : "50%",
              transform: "translate(-50%, -50%)",
              maxWidth: bounds ? bounds.width - 32 : "calc(100vw - 32px)",
              maxHeight: bounds ? bounds.height - 32 : "calc(100vh - 32px)",
            } : {}),
          }}
        >
          <GettingStartedBlocker active={modal} />
          <RadixDialog.Title className="sr-only">{title}</RadixDialog.Title>
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
    </>
  );
}

export interface MenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

// Right-click context menu: wrap the trigger content; pass the items.
export function ContextMenu({
  items,
  children,
  onOpenChange,
}: {
  items: MenuItem[];
  children: ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <RadixContextMenu.Root onOpenChange={onOpenChange}>
      <RadixContextMenu.Trigger asChild>{children}</RadixContextMenu.Trigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.Content
          className="fade-in z-[100] min-w-[180px] overflow-hidden border p-1"
          style={{
            background: "var(--bg-overlay)",
            borderColor: "var(--border-default)",
            borderRadius: "12px",
            boxShadow: "var(--shadow-2)",
            overflow: "hidden",
          }}
        >
          {items.map((item) => (
            <RadixContextMenu.Item
              key={item.label}
              disabled={item.disabled}
              onSelect={item.onSelect}
              className="flex cursor-default items-center px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-[var(--bg-hover)] data-[disabled]:opacity-40"
              style={{ color: item.danger ? "var(--danger-text)" : "var(--text-primary)" }}
            >
              {item.label}
            </RadixContextMenu.Item>
          ))}
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  );
}

export function StatusDot({ color, pulse = false }: { color: string; pulse?: boolean }) {
  return (
    <span
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${pulse ? "status-pulse" : ""}`}
      style={{ background: color }}
    />
  );
}

export function EmptyState({
  icon,
  headline,
  description,
  action,
}: {
  icon: ReactNode;
  headline: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8">
      <div style={{ color: "var(--text-tertiary)" }}>{icon}</div>
      <h2 className="text-md font-semibold" style={{ color: "var(--text-primary)" }}>{headline}</h2>
      <p className="max-w-[320px] text-center text-sm" style={{ color: "var(--text-secondary)" }}>{description}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
