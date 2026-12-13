/**
 * The Sheets home on the Studio v2 design (Figma H.2 `3166:134864`), shown
 * when `studio_v2 && studio_v2_office` is on. With the flag off or undecided
 * Sheets renders the shipped `StartScreen` (REF.2) instead.
 */
import { Grid2x2, Plus, Table } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { MatrixOSOfficeHome, OfficeHomeItem } from "../../../_shared/matrix-os";
import { OfficeHome, openIntegrationsSettings, type ConnectBridge, importSlotOnce, rabbitSource, useOfficeHome, useServiceConnection, type RabbitSource, type SlotImportBridge, type StartTemplate } from "../../../_shared/office-ui";
import type { RecentFiles } from "../session";
import type { ResumeRequest } from "./home-anchor";
import { templateArt } from "./template-art";
import { SHEETS_TEMPLATES, type SheetsTemplateId } from "./templates";

const TEMPLATES: readonly StartTemplate[] = SHEETS_TEMPLATES.map((template) => ({
  id: template.id, label: template.label, description: template.description, preview: templateArt(template.id),
}));

export interface SheetsHomeScreenProps {
  officeHome: MatrixOSOfficeHome;
  bridge: SlotImportBridge;
  recents: RecentFiles;
  opening: boolean;
  onOpenPath: (path: string) => void;
  onOpenPicker: () => void;
  onTemplate: (id: SheetsTemplateId) => void;
  onImport: () => void;
  /**
   * Ask a rabbit (HOME-7): a new unsaved workbook, from the Home file (a copy) or template the request
   * names, where the Assistant proposes the cells; nothing is saved without a click.
   */
  onAskRabbit?: (prompt: string, source: RabbitSource | null) => void;
  /** Why the rabbit cannot help (no AI access), or null. */
  aiHint?: string | null;
  /** Opens a spreadsheet from this computer (the "This computer" source chip). */
  onOpenLocal?: () => void;
  /** Opens a workbook at its Continue cell, optionally with the Assistant panel (HOME-3). */
  onResume?: (path: string, request: ResumeRequest) => void;
  /** Bumped when a write the home shows (such as where the owner left a workbook) has settled: the list is read again. */
  refreshKey?: number;
}

const RABBIT_SUGGESTIONS = ["Build a monthly budget", "Track a project's tasks and owners", "Plan a three-year revenue model"] as const;

export function SheetsHomeScreen({ officeHome, bridge, recents, opening, onOpenPath, onOpenPicker, onTemplate, onImport, onAskRabbit, aiHint = null, onOpenLocal, onResume, refreshKey = 0 }: SheetsHomeScreenProps) {
  const home = useOfficeHome(officeHome, "sheets");
  const { reload } = home;
  // The home can be read before the anchor of the workbook just left is written: read again once it is.
  const firstRefresh = useRef(refreshKey);
  useEffect(() => { if (refreshKey !== firstRefresh.current) reload(); }, [refreshKey, reload]);
  // swarm-plan: the Drive source lists Drive workbooks once built; until then a connected Drive shows no chip.
  const drive = useServiceConnection(bridge as ConnectBridge, "google_drive");
  const slotImport = useMemo(() => ({ ...bridge, officeHome }), [bridge, officeHome]);
  useEffect(() => {
    let live = true;
    void importSlotOnce(slotImport, () => (recents.listStrict ? recents.listStrict() : recents.list())).then((imported) => {
      if (live && imported !== null && imported > 0) reload();
    });
    return () => { live = false; };
  }, [slotImport, recents, reload]);
  return (
    <OfficeHome
      appName="Sheets"
      titleIcon={<Table size={18} />}
      kind="workbook"
      newLabel="New workbook"
      noun="workbooks"
      home={home}
      templates={TEMPLATES}
      busy={opening}
      sources={{
        ...(onOpenLocal ? { onThisComputer: onOpenLocal } : {}),
        ...(drive === "disconnected" ? { onConnectDrive: () => void openIntegrationsSettings(bridge as ConnectBridge, "google_drive") } : {}),
      }}
      {...(onAskRabbit ? {
        askRabbit: {
          example: "Build a cash-flow model for next quarter",
          suggestions: RABBIT_SUGGESTIONS, onSubmit: (prompt: string) => onAskRabbit(prompt, rabbitSource(prompt, [...home.pinned, ...home.items], TEMPLATES)), busy: opening, lead: "Ask a rabbit to start one", unavailable: aiHint,
        },
      } : {})}
      empty={{
        icon: <Grid2x2 size={24} />,
        headline: "No workbooks yet",
        description: "Start blank, import CSV, or open .xlsx.",
        primary: { label: "New workbook", icon: <Plus size={15} aria-hidden="true" />, onClick: () => onTemplate("blank") },
        secondary: { label: "Import CSV", onClick: onImport },
      }}
      onOpen={(item) => onOpenPath(item.path)}
      {...(onResume ? {
        onResume: (item: OfficeHomeItem, assistant: boolean) => onResume(item.path, {
          sheet: item.anchor?.kind === "cell" ? item.anchor.sheet : null, ref: item.anchor?.kind === "cell" ? item.anchor.ref : null, assistant,
        }),
      } : {})}
      onOpenPicker={onOpenPicker}
      onNew={() => onTemplate("blank")}
      onTemplate={(id) => {
        const template = SHEETS_TEMPLATES.find((entry) => entry.id === id);
        if (template) onTemplate(template.id);
      }}
    />
  );
}
