/**
 * The Docs home on the Studio v2 design (Figma H.1 `3166:134394`), shown when
 * `studio_v2 && studio_v2_office` is on. With the flag off or undecided Docs
 * renders the shipped `StartScreen` (REF.4) instead.
 */
import { FileText, Plus } from "lucide-react";
import { useEffect, useRef } from "react";
import type { MatrixOSOfficeHome } from "../../../_shared/matrix-os";
import { OfficeHome, openIntegrationsSettings, type ConnectBridge, aiAccessMessage, importSlotOnce, rabbitSource, useAiAccess, useOfficeHome, useServiceConnection, type AiAccessBridge, type RabbitSource, type SlotImportBridge, type StartTemplate } from "../../../_shared/office-ui";
import type { RecentFile, SessionError } from "../session/index";
import type { ResumeRequest } from "./home-anchor";
import { templateArt } from "./template-art";
import { DOCS_TEMPLATES, type DocsTemplateId } from "./templates";

const TEMPLATES: readonly StartTemplate[] = DOCS_TEMPLATES.map((template) => ({
  id: template.id, label: template.label, description: template.description, preview: templateArt(template.id),
}));

export interface DocsHomeScreenProps {
  officeHome: MatrixOSOfficeHome;
  /** Moves the old recents slot into the home once (spec 2788 §5). */
  slotImport: SlotImportBridge & { listRecents: () => Promise<readonly RecentFile[]> };
  loading: boolean;
  error: SessionError | null;
  onOpenPath: (path: string) => void;
  /** Opens a file at its Continue anchor, optionally with the Assistant panel. */
  onResume: (path: string, request: ResumeRequest) => void;
  onOpenPicker: () => void;
  onNewBlank: () => void;
  onTemplate: (id: DocsTemplateId) => void;
  /** Ask a rabbit (HOME-7): drafts as tracked changes in a new unsaved document, from the Home file or template the request names. */
  onAskRabbit: (prompt: string, source: RabbitSource | null) => void;
  /** Opens a .docx from this computer (the "This computer" source chip). */
  onOpenLocal?: () => void;
  onNewFromMarkdown?: () => void;
  /** Bumped when a write the home shows (such as where the owner left a file) has settled: the list is read again. */
  refreshKey?: number;
}

const RABBIT_SUGGESTIONS = ["Turn last week's notes into a memo", "Redline the Acme MSA", "Write an offer letter for Ana"] as const;

function hostAi(): AiAccessBridge | undefined {
  return typeof window === "undefined" ? undefined : (window.MatrixOS as AiAccessBridge | undefined);
}

export function DocsHomeScreen({ officeHome, slotImport, loading, error, onOpenPath, onResume, onOpenPicker, onNewBlank, onTemplate, onAskRabbit, onOpenLocal, onNewFromMarkdown, refreshKey = 0 }: DocsHomeScreenProps) {
  const home = useOfficeHome(officeHome, "docs");
  const access = useAiAccess(hostAi());
  // swarm-plan: the Drive source (spec 2788 plan, office/home/sources.ts) lists Drive files once built;
  // until then a connected Drive shows no chip rather than a Connect it doesn't need.
  const drive = useServiceConnection(hostAi() as ConnectBridge | undefined, "google_drive");
  const { reload } = home;
  // The home can be read before the anchor of the file just left is written: read again once it is.
  const firstRefresh = useRef(refreshKey);
  useEffect(() => { if (refreshKey !== firstRefresh.current) reload(); }, [refreshKey, reload]);
  useEffect(() => {
    let live = true;
    void importSlotOnce(slotImport, slotImport.listRecents).then((imported) => {
      if (live && imported !== null && imported > 0) reload();
    });
    return () => { live = false; };
  }, [slotImport, reload]);
  return (
    <OfficeHome
      appName="Docs"
      titleIcon={<FileText size={18} />}
      kind="document"
      newLabel="New document"
      noun="documents"
      home={home}
      templates={TEMPLATES}
      startActions={onNewFromMarkdown ? [{ label: "New from Markdown…", onClick: onNewFromMarkdown }] : []}
      sources={{
        ...(onOpenLocal ? { onThisComputer: onOpenLocal } : {}),
        ...(drive === "disconnected" ? { onConnectDrive: () => void openIntegrationsSettings(hostAi() as ConnectBridge | undefined, "google_drive") } : {}),
      }}
      askRabbit={{
        example: "Draft Northwind NDA from template",
        suggestions: RABBIT_SUGGESTIONS,
        onSubmit: (prompt) => onAskRabbit(prompt, rabbitSource(prompt, [...home.pinned, ...home.items], TEMPLATES)),
        busy: loading || access === "checking",
        lead: "Ask a rabbit to start one",
        unavailable: access === "available" ? null : access === "checking" ? null : aiAccessMessage(access, "Docs", "docs"),
      }}
      empty={{
        icon: <FileText size={24} />,
        headline: "No documents yet",
        description: "Start blank, use a template, or open .docx.",
        primary: { label: "New document", icon: <Plus size={15} aria-hidden="true" />, onClick: onNewBlank },
        secondary: "templates",
      }}
      busy={loading}
      notice={error !== null && (
        <div role="alert" className="oui-start__alert">
          <strong>The document could not be opened.</strong>
          <span>{error.message} The file was not changed.</span>
        </div>
      )}
      onOpen={(item) => onOpenPath(item.path)}
      onResume={(item, assistant) => onResume(item.path, { paragraph: item.anchor?.kind === "paragraph" ? item.anchor.index : null, assistant })}
      onOpenPicker={onOpenPicker}
      onNew={onNewBlank}
      onTemplate={(id) => {
        const template = DOCS_TEMPLATES.find((entry) => entry.id === id);
        if (template) onTemplate(template.id);
      }}
    />
  );
}
