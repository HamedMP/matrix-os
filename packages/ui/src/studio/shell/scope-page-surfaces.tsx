import { useContext, useMemo, useState } from "react";
import { SectionError, SectionLoading } from "../../studio-section/SectionStates.js";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { Layers, Monitor } from "lucide-react";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarModelConfig } from "../model/sidebar-config.js";
import { buildComputerPageModel, buildSpacePageModel } from "../model/scope-pages.js";
import type { TabSurfaceProps } from "../registry/registries.js";
import { runAttentionAction } from "./attention-actions.js";
import { EmptyState } from "./EmptyState.js";
import { useScopePageRowActions } from "./scope-page-row-actions.js";
import { openStudioScope, scopePageToken, STUDIO_COMPUTER_PAGE_PATH, STUDIO_SPACE_PAGE_PATH, StudioScopePageContext, type StudioScopePageHost } from "./scope-page-open.js";
import { StudioComputerPage } from "./StudioComputerPage.js";
import { StudioSpaceSettingsControls } from "./StudioSpaceSettingsControls.js";
import { StudioSpacePage } from "./StudioSpacePage.js";

/** Sidebar slice 5: the `__space__` and `__computer__` tab surfaces, fed by the host's StudioScopePageContext. */

const DEFAULT_CONFIG: SidebarModelConfig = { ...DEFAULT_SIDEBAR_CONFIG, thenBy: "status" };

/** The page's own "Show more" state (a key toggles open). */
function useShowMore(): [Readonly<Record<string, boolean>>, (key: string) => void] {
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  return [collapsed, (key) => setCollapsed((current) => ({ ...current, [key]: !current[key] }))];
}

function useAttentionAction(host: StudioScopePageHost | null) {
  const live = host?.attention?.live ? host.attention : null;
  const notify = host?.notify;
  return useMemo(() => (live ? (ref: Parameters<typeof runAttentionAction>[1], action: Parameters<typeof runAttentionAction>[2]) => { void runAttentionAction(live, ref, action, notify); } : undefined), [live, notify]);
}

/** The `__space__` tab: the space page from the host's sources, or where it lives when no Studio host is mounted. */
export function StudioSpacePageSurface({ tabRef, active = true }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioScopePageContext);
  const token = scopePageToken(tabRef, STUDIO_SPACE_PAGE_PATH, "space");
  const [collapsed, toggle] = useShowMore();
  const onAttention = useAttentionAction(host);
  const sources = host?.sources;
  const config = host?.config ?? DEFAULT_CONFIG;
  const model = useMemo(() => (sources && token ? buildSpacePageModel(config, sources, token, { collapsed }) : null), [config, sources, token, collapsed]);
  const { panel, ...rowActions } = useScopePageRowActions(host);
  const bindFolderEditor = host?.bindInlineFolderEditor;
  const registerFolderEditor = useMemo(() => active && token && bindFolderEditor
    ? (show: () => void) => bindFolderEditor(token, show) : undefined, [active, token, bindFolderEditor]);
  if (!host || !token) return <EmptyState icon={Layers} title="Open this space in Studio" description="Space pages show in Studio, beside the sidebar that groups your work by space." />;
  if (!model) {
    const ownerList = /^user[:-]/.test(token) ? host.ownerSpaceList : undefined;
    if (ownerList?.status === "unavailable") return <SectionError title="Couldn't load space" onRetry={ownerList.retry} />;
    if (host.ready === false || ownerList?.status === "loading") return <SectionLoading slow label="Loading space" />;
  }
  const { newTerminal, openFolder, shareFolder } = host;
  const folder = model?.linkedProject?.folder;
  const persisted = model && sources?.ownerSpaces?.spaces.find(({ id }) => model.id === `user:${id}`);
  const settingsControls = persisted && sources && host.ownerSpacesController
    ? <StudioSpaceSettingsControls key={persisted.id} space={persisted} controller={host.ownerSpacesController}
      sources={sources} active={active} resolveProjectRepo={host.resolveSpaceProjectRepo} /> : undefined;
  const canStart = newTerminal && folder && (host.canStartTerminal?.(folder.computerId, folder.path) ?? true);
  const canOpen = openFolder && folder && (host.canOpenFolder?.(folder) ?? true);
  const createActions = active && model ? host.createActionsForSpace?.(model.id) : undefined;
  return (
    <>
      <StudioSpacePage key={model?.id ?? token} model={model} settingsControls={settingsControls} createActions={createActions}
        registerFolderEditor={registerFolderEditor} onOpen={host.onOpen} wrapRow={host.wrapRow} onAttention={onAttention} onShowMore={toggle} {...rowActions}
        {...(canOpen ? { onOpenFolder: (target) => openFolder(target, persisted || undefined) } : {})}
        {...(shareFolder && folder && isHomeRelativeFolderPath(folder.path) ? { onShareFolder: shareFolder } : {})}
        {...(canStart ? { onNewTerminal: () => newTerminal({ computerId: folder.computerId, folder: folder.path }, persisted || undefined) } : {})} />
      {panel}
    </>
  );
}

/** The `__computer__` tab: the computer page from the host's sources, or where it lives when no Studio host is mounted. */
export function StudioComputerPageSurface({ tabRef }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioScopePageContext);
  const token = scopePageToken(tabRef, STUDIO_COMPUTER_PAGE_PATH, "computer");
  const [collapsed, toggle] = useShowMore();
  const onAttention = useAttentionAction(host);
  const sources = host?.sources;
  const config = host?.config ?? DEFAULT_CONFIG;
  const model = useMemo(() => (sources && token ? buildComputerPageModel(config, sources, token, { collapsed }) : null), [config, sources, token, collapsed]);
  const { panel, ...rowActions } = useScopePageRowActions(host);
  if (!host || !token) return <EmptyState icon={Monitor} title="Open this computer in Studio" description="Computer pages show in Studio, beside the sidebar that lists your computers." />;
  if (!model && host.ready === false) return <SectionLoading slow label="Loading computer" />;
  const { newTerminal, openFolder, shareFolder } = host;
  return (
    <>
      <StudioComputerPage model={model} onOpen={host.onOpen} wrapRow={host.wrapRow} onAttention={onAttention} onShowMore={toggle} {...rowActions}
        onOpenSpace={(spaceId) => (host.openScope ? host.openScope({ kind: "space", id: spaceId }) : openStudioScope({ kind: "space", id: spaceId }, sources))}
        {...(openFolder ? { onOpenFolder: openFolder } : {})}
        {...(shareFolder ? { onShareFolder: shareFolder } : {})}
        {...(newTerminal && model && (host.canStartTerminal?.(model.id) ?? true) ? { onNewTerminal: () => newTerminal({ computerId: model.id }) } : {})} />
      {panel}
    </>
  );
}
