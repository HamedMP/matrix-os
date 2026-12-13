import { CircleAlert, CircleX, Check, ChevronDown, ChevronRight, LoaderCircle, Plus, type LucideIcon } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Button, type ButtonProps } from "../../../Button.js";
import { IconButton, type IconButtonProps } from "../../primitives/IconButton.js";
import { cn } from "../../../cn.js";

export function Icon({ action, cls, className, ...props }: IconButtonProps & { action?: () => void; cls?: string }) {
  return <IconButton className={cn("st-lib-icon", cls, className)} onClick={action} {...props} />;
}

export function Row({ className, ...props }: ButtonProps) {
  return <Button tone="studio" variant="ghost" className={cn("st-lib-row", className)} {...props} />;
}

export type SessionStatus = "Working" | "Done" | "Needs you" | "Failed" | "Idle" | "Offline";
const statusIcons: Partial<Record<SessionStatus, LucideIcon>> = {
  Working: LoaderCircle, Done: Check, "Needs you": CircleAlert, Failed: CircleX,
};

export function State({ status }: { status: SessionStatus }) {
  const Mark = statusIcons[status];
  return <span role="img" aria-label={status} title={status} className="st-lib-state" data-status={status}>
    {Mark ? <Mark size={12} aria-hidden /> : <i />}
  </span>;
}

export function Machine({ label, shortLabel, icon: Mark }: { label: string; shortLabel?: string; icon: LucideIcon }) {
  return <span className="st-lib-machine" title={label}><Mark size={13} aria-hidden />{shortLabel ?? label}</span>;
}

export function Group({ icon, title, meta, children, expanded, onToggle, add, level = 0 }: {
  icon?: ReactNode; title: string; meta?: ReactNode; children?: ReactNode; expanded: boolean;
  onToggle: () => void; add?: () => void; level?: number;
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return <section className="st-lib-group">
    <div className="st-lib-line st-lib-group-head" style={{ paddingInlineStart: level * 11 }}>
      <Row onClick={onToggle} aria-expanded={expanded}><Chevron aria-hidden />{icon}<span className="st-lib-cut">{title}</span><small>{meta}</small></Row>
      {add && <Icon icon={Plus} label={`New session in ${title}`} action={add} />}
    </div>
    {expanded && children}
  </section>;
}

export function Cut({ className, ...props }: ComponentPropsWithRef<"span">) {
  return <span className={cn("st-lib-cut", className)} {...props} />;
}
