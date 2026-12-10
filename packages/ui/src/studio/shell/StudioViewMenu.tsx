import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import type { ViewId, ViewList } from "@matrix-os/contracts/view-registry";
import type { ClientViewMode } from "@matrix-os/contracts/studio";
import { ViewPicker } from "../../view-picker/ViewPicker.js";
import { useMatrixAgentStore } from "../../matrix-agent/matrix-agent-store.js";
import { MatrixMark } from "./Titlebar.js";

const BUILTIN_VIEWS: readonly string[] = ["studio", "canvas", "desktop"];
const BUILD_YOUR_OWN_PREFILL = "Build me a Matrix view that ";

export interface StudioViewMenuProps {
  currentView: ClientViewMode;
  onViewChange(mode: ClientViewMode): void;
  /** Settings → Views & plugins. Installed views open there until their sandboxed host lands (WS-2 B5). */
  onManageViews(): void;
  /** The host's `views.list`; without it the picker shows the built-ins only. */
  loadViews?: () => Promise<ViewList>;
  /** The live Matrix agent rabbit. When the host passes it, it takes the static mark's place so the titlebar
   *  shows exactly one rabbit; the "Matrix" label alone then opens the picker. */
  agentMark?: ReactNode;
}

/**
 * Figma 21.6 View picker `3115:65316` in the Studio titlebar: the Matrix mark is the trigger and
 * the picker (WS-2's `ViewPicker`) drops beneath it. Replaces the segmented Desktop | Canvas | Studio
 * control, which Figma does not have in Studio.
 */
export function StudioViewMenu({ currentView, onViewChange, onManageViews, loadViews, agentMark }: StudioViewMenuProps) {
  const agent = useMatrixAgentStore();
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<ViewList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const request = useRef(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const refresh = useCallback(() => {
    if (!loadViews) return;
    const id = ++request.current;
    setLoading(true);
    setError(false);
    loadViews().then(
      (list) => {
        if (!mounted.current || id !== request.current) return;
        setViews(list);
        setCheckedAt(Date.now());
        setLoading(false);
      },
      (err: unknown) => {
        console.warn("[studio] views.list failed", err instanceof Error ? err.name : "UnknownError");
        if (!mounted.current || id !== request.current) return;
        setError(true);
        setLoading(false);
      },
    );
  }, [loadViews]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) refresh();
  };
  const close = () => setOpen(false);
  const select = (view: ViewId) => {
    close();
    if (BUILTIN_VIEWS.includes(view)) {
      if (view !== currentView) onViewChange(view as ClientViewMode);
    } else onManageViews();
  };

  return (
    <>
    {agentMark ? <span className="st-titlebar-agent-mark">{agentMark}</span> : null}
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button type="button" className="st-titlebar-brand" data-agent-mark={agentMark ? "" : undefined} aria-label="Matrix, switch view" aria-haspopup="dialog">
          {agentMark ? null : <MatrixMark />}
          <span className="st-titlebar-title">Matrix</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="st-view-menu"
          side="bottom"
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const list = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>("[role=listbox]");
            list?.focus();
          }}
        >
          <ViewPicker
            views={views}
            loading={loading}
            error={error}
            checkedAt={checkedAt}
            now={Date.now()}
            currentView={currentView}
            onSelect={select}
            onBuildYourOwn={() => { close(); agent.open({ prefill: BUILD_YOUR_OWN_PREFILL }); }}
            onManageViews={() => { close(); onManageViews(); }}
            onRetry={refresh}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    </>
  );
}
