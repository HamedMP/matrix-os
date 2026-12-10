import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { useNotifications, type NotificationTone } from "@/platform/notifications";
import { registry } from "@/platform/registry";
import { useWorkspace } from "@/platform/workspace";
import { cx, Icon } from "@matrix-os/studio-ui";

const TONE = {
  info: { icon: Info, color: "var(--text-muted)" },
  success: { icon: CircleCheck, color: "var(--status-done)" },
  warning: { icon: TriangleAlert, color: "var(--status-needs-you)" },
  error: { icon: CircleAlert, color: "var(--status-failed)" },
} satisfies Record<NotificationTone, unknown>;

/**
 * The one notification stack: top right, overlays content, never shifts layout. With the right panel
 * open it sits under the panel's tab strip, so a toast ("Committed") never covers those tabs.
 */
export function NotificationStack() {
  const items = useNotifications((state) => state.items);
  const dismiss = useNotifications((state) => state.dismiss);
  const panelOpen = useWorkspace((state) => state.rightPanel !== null && registry.features.find((feature) => feature.id === state.rail)?.takeover !== true);
  if (items.length === 0) return null;
  return (
    <section aria-label="Notifications" aria-live="polite" className={cx("pointer-events-none fixed right-[14px] z-50 flex w-[320px] flex-col gap-2", panelOpen ? "top-[90px]" : "top-[50px]")}>
      {items.map((item) => {
        const tone = TONE[item.tone];
        return (
          <div key={item.id} role={item.tone === "error" ? "alert" : "status"} className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-border-default bg-surface-raised p-3 shadow-[0_1px_1.5px_rgba(0,0,0,0.06),0_8px_12px_rgba(0,0,0,0.12)]">
            <Icon icon={tone.icon} size={14} style={{ color: tone.color }} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="type-body-medium text-text-primary">{item.title}</div>
              {item.body ? <div className="type-small mt-0.5 text-text-muted">{item.body}</div> : null}
              {item.action ? (
                <button type="button" className="type-small-medium mt-1.5 text-text-primary underline-offset-2 hover:underline" onClick={() => { item.action!.run(); dismiss(item.id); }}>
                  {item.action.label}
                </button>
              ) : null}
            </div>
            <button type="button" aria-label="Dismiss" onClick={() => dismiss(item.id)} className="flex size-5 shrink-0 items-center justify-center rounded-[4px] text-text-faint hover:bg-surface-hover hover:text-text-muted">
              <Icon icon={X} size={12} />
            </button>
          </div>
        );
      })}
    </section>
  );
}
