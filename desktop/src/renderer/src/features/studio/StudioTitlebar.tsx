// Studio titlebar controls: app name, sidebar toggle, back/forward. Recipe from
// Orca's titlebar-left (MIT, Copyright (c) 2026 Lovecast Inc.); see
// THIRD_PARTY_NOTICES.md. Shows Matrix's name, never Orca's.
import { ArrowLeft, ArrowRight, PanelLeft } from "lucide-react";
import { useStudioLayout } from "../../stores/studio-layout";

export function StudioTitlebar({ canBack, canForward, onBack, onForward }: {
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
}) {
  const sidebarOpen = useStudioLayout((s) => s.sidebarOpen);
  return (
    <div className="studio-titlebar" data-sidebar={sidebarOpen ? "open" : "closed"}>
      <div className="studio-titlebar-lead">
        <div className="studio-titlebar-app-name">Matrix</div>
        <button type="button" className="studio-sidebar-toggle" aria-label="Toggle sidebar" title="Toggle sidebar (⌘B)"
          aria-pressed={sidebarOpen} onClick={() => useStudioLayout.getState().toggleSidebar()}>
          <PanelLeft size={16} strokeWidth={1.75} />
        </button>
      </div>
      <div className="studio-titlebar-nav">
        <button type="button" className="studio-sidebar-toggle studio-sidebar-toggle-compact" aria-label="Go back" title="Go back"
          disabled={!canBack} onClick={onBack}>
          <ArrowLeft size={12} strokeWidth={2} />
        </button>
        <button type="button" className="studio-sidebar-toggle studio-sidebar-toggle-compact" aria-label="Go forward" title="Go forward"
          disabled={!canForward} onClick={onForward}>
          <ArrowRight size={12} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
