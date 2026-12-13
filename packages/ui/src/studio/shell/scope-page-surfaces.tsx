import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StudioSpaceUpdateInputSchema } from "@matrix-os/contracts/studio";
import type { StudioSpace, StudioSpaceMapHerdrInput } from "@matrix-os/contracts/studio";
import { SectionLoading } from "../../studio-section/SectionStates.js";
import { Layers, Monitor } from "lucide-react";
import { Button } from "../../Button.js";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarModelConfig } from "../model/sidebar-config.js";
import { buildComputerPageModel, buildSpacePageModel } from "../model/scope-pages.js";
import type { TabSurfaceProps } from "../registry/registries.js";
import { runAttentionAction } from "./attention-actions.js";
import { EmptyState } from "./EmptyState.js";
import { useScopePageRowActions } from "./scope-page-row-actions.js";
import { openStudioScope, openStudioSpacePage, scopePageToken, STUDIO_COMPUTER_PAGE_PATH, STUDIO_SPACE_PAGE_PATH, StudioScopePageContext, type StudioScopePageHost } from "./scope-page-open.js";
import { StudioComputerPage } from "./StudioComputerPage.js";
import { StudioSpaceSettingsControls } from "./StudioSpaceSettingsControls.js";
import { StudioSpacePage } from "./StudioSpacePage.js";
import { useStudioSpaceAuthority, type StudioSpacesController } from "./studio-spaces.js";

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

function SaveHerdrSpace({ controller, mapping, onSaved }: {
  controller: StudioSpacesController; mapping: StudioSpaceMapHerdrInput; onSaved(space: StudioSpace): void;
}) {
  const authority = useStudioSpaceAuthority(controller);
  const pending = useRef(false);
  const mounted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const save = async () => {
    if (pending.current || !authority || controller.captureAuthority() !== authority) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    const stillCurrent = () => mounted.current && controller.captureAuthority() === authority;
    try {
      const saved = await controller.mapHerdr(mapping, { canDispatch: stillCurrent });
      if (stillCurrent()) onSaved(saved);
    } catch (issue: unknown) {
      if (stillCurrent()) {
        console.warn("[studio-spaces] Herdr space save failed", issue instanceof Error ? issue.name : "UnknownError");
        setError(true);
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return <>
    <Button tone="studio" variant="outline" size="sm" disabled={!authority || busy} onClick={() => void save()}>Save to Spaces</Button>
    {error ? <span role="alert">Couldn't save the Space. Try again.</span> : null}
  </>;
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
  if (!host || !token) return <EmptyState icon={Layers} title="Open this space in Studio" description="Space pages show in Studio, beside the sidebar that groups your work by space." />;
  if (!model && host.ready === false) return <SectionLoading slow label="Loading space" />;
  const { newTerminal, openFolder, shareFolder } = host;
  const folder = model?.linkedProject?.folder;
  const persisted = model && sources?.ownerSpaces?.spaces.find(({ id }) => model.id === `user:${id}`);
  const controller = host.ownerSpacesController;
  const authority = controller?.captureAuthority();
  const renameSpace = active && persisted && controller && authority ? async (name: string) => {
    const input = StudioSpaceUpdateInputSchema.parse({id:persisted.id,baseRevision:persisted.revision,name});
    const canDispatch = () => controller.captureAuthority() === authority && controller.getSnapshot().status === "ready"
      && controller.getSnapshot().spaces.some(space => space.id === persisted.id && space.revision === persisted.revision);
    try {
      await controller.update(input,{canDispatch});
    } catch (error) {
      if(controller.captureAuthority() === authority) await controller.refresh();
      throw error;
    }
  } : undefined;
  const settingsControls = persisted && sources && host.ownerSpacesController
    ? <StudioSpaceSettingsControls key={persisted.id} space={persisted} controller={host.ownerSpacesController}
      sources={sources} active={active} resolveProjectRepo={host.resolveSpaceProjectRepo} /> : undefined;
  const canStart = newTerminal && folder && (host.canStartTerminal?.(folder.computerId) ?? true);
  const createActions = active && model ? host.createActionsForSpace?.(model.id) : undefined;
  const saveHerdrSpace = active && model?.herdrMapping && host.ownerSpacesController
    ? <SaveHerdrSpace key={JSON.stringify([model.id, model.herdrMapping.source])} controller={host.ownerSpacesController} mapping={model.herdrMapping} onSaved={(space) => {
      openStudioSpacePage({ spaceId: `user:${space.id}`, title: space.name, computerId: tabRef?.kind === "builtin" ? tabRef.computerId : undefined });
    }} /> : undefined;
  return (
    <>
      <StudioSpacePage key={model?.id ?? token} model={model} renameSpace={renameSpace} settingsControls={settingsControls} saveHerdrSpace={saveHerdrSpace} createActions={createActions} onOpen={host.onOpen} wrapRow={host.wrapRow} onAttention={onAttention} onShowMore={toggle} {...rowActions}
        {...(openFolder ? { onOpenFolder: openFolder } : {})}
        {...(shareFolder ? { onShareFolder: shareFolder } : {})}
        {...(canStart ? { onNewTerminal: () => newTerminal({ computerId: folder.computerId, folder: folder.path }) } : {})} />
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
