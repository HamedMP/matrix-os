import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import type { RabbitSummary, RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";
import { RabbitGallery } from "./RabbitGallery.js";
import { HatchFlow } from "./hatch/HatchFlow.js";
import { TemplateGallery } from "./templates/TemplateGallery.js";
import { WarrenView } from "./warren/WarrenView.js";
import { RelationshipsGraph } from "./relationships/RelationshipsGraph.js";
import { DailyRoutine } from "./routine/DailyRoutine.js";
import { WorldView } from "./world/WorldView.js";
import { TemplateStrip } from "./templates/TemplateStrip.js";
import { useWarrens } from "./use-warrens.js";
import { RabbitProfileView } from "./RabbitProfileView.js";
import { RabbitSidebar } from "./RabbitSidebar.js";
import { RabbitsClientError } from "./rabbits-client.js";
import { useRabbits, type RabbitComputerSource, type RabbitInventory, type RabbitsInventorySource } from "./use-rabbits.js";
import { useRetireUndo, visibleRabbitRows, type RabbitRetireUndo } from "./use-retire-undo.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";

function Toasts({ undo, error, onDismiss }: { undo: { label: string; run: () => void } | null; error: string | null; onDismiss: () => void }) {
  return (
    <>
      {undo ? <div className="matrix-rabbits-toast" role="status">{undo.label} retired.<button type="button" onClick={undo.run}>Undo</button></div> : null}
      {error ? <div className="matrix-rabbits-toast" role="alert">{error}<button type="button" onClick={onDismiss}>Dismiss</button></div> : null}
    </>
  );
}

/**
 * The Rabbits surface: sidebar pane plus gallery or profile. Until WS-3's
 * sidebar pane renders, the pane shows inside the tab.
 */
type HomeView =
  | { kind: "gallery" }
  | { kind: "templates"; computerId: string }
  | { kind: "hatch"; computerId: string; template?: RabbitTemplateSummary }
  | { kind: "profile"; computerId: string; rabbitId: string }
  | { kind: "warren"; warrenId: string }
  | { kind: "relationships" }
  | { kind: "routine" }
  | { kind: "world" };

/** Rabbit actions shared by the gallery menu and the profile: pause/resume and retire with Undo. */
function useRabbitActions(computers: readonly RabbitComputerSource[], refresh: () => void, shared?: RabbitRetireUndo) {
  const [actionError, setActionError] = useState<string | null>(null);
  // A host-owned source keeps retires above this view (Agents tab switch); a standalone view owns its own.
  const own = useRetireUndo(refresh);
  const retire = shared ?? own;
  const clientFor = useCallback((computerId: string) => computers.find((computer) => computer.id === computerId)?.client, [computers]);
  const computerOf = (rabbit: RabbitSummary) => (rabbit as RabbitSummary & { computerId?: string }).computerId ?? computers[0]?.id ?? "";
  const onRetire = (rabbit: RabbitSummary) => {
    const computerId = computerOf(rabbit);
    const client = clientFor(computerId);
    if (client) retire.retire(`${computerId}:${rabbit.rabbitId}`, rabbit.name, () => client.archive(rabbit.rabbitId, rabbit.revision));
  };
  const onPauseToggle = (rabbit: RabbitSummary) => {
    const client = clientFor(computerOf(rabbit));
    if (!client) return;
    const paused = rabbit.status.state === "paused";
    (paused ? client.resume(rabbit.rabbitId, rabbit.revision) : client.pause(rabbit.rabbitId, rabbit.revision)).then((result) => {
      if (!result.ok) setActionError(`${rabbit.name} changed somewhere else. Showing the latest.`);
      refresh();
    }, (error: unknown) => {
      console.warn("[rabbits] pause failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
      setActionError(`${rabbit.name} couldn't be ${paused ? "resumed" : "paused"}.`);
    });
  };
  return {
    retire, clientFor, computerOf, onRetire, onPauseToggle,
    error: retire.error ?? actionError,
    dismiss: () => { retire.dismissError(); setActionError(null); },
  };
}

function HomeMain({ view, setView, recordComputer, templates, visible, slices, refresh, onOpen, onRetire, onNewRabbit, onTemplates, onOpenChat, actions, warrens, embedded }: {
  /** Inside a host that owns navigation (the Agents Rabbits tab, 3d.1). */
  embedded: boolean;
  view: HomeView;
  setView: Dispatch<SetStateAction<HomeView>>;
  recordComputer: RabbitComputerSource | undefined;
  templates: readonly RabbitTemplateSummary[];
  visible: ReturnType<typeof useRabbits>["rabbits"];
  slices: ReturnType<typeof useRabbits>["slices"];
  refresh: () => void;
  onOpen: (rabbit: RabbitSummary) => void;
  onRetire: (rabbit: RabbitSummary) => void;
  onNewRabbit?: () => void;
  onTemplates?: () => void;
  onOpenChat?: (computerId: string, chatId: string) => void;
  actions: ReturnType<typeof useRabbitActions>;
  warrens: ReturnType<typeof useWarrens>;
}) {
  const back = () => { setView({ kind: "gallery" }); refresh(); };
  const client = recordComputer?.client;
  const pickTemplate = (template: RabbitTemplateSummary) => {
    if (recordComputer) setView({ kind: "hatch", computerId: recordComputer.id, template });
  };
  // Warrens, relationships and the routine talk to the record computer, so they offer only its rabbits.
  const local = visible.filter((rabbit) => actions.computerOf(rabbit) === recordComputer?.id);
  switch (view.kind) {
    case "templates":
    case "hatch": {
      if (recordComputer?.id !== view.computerId) {
        return <div className="matrix-rabbits-stale" role="status">
          {view.kind === "hatch" ? "Switch back to the computer where you started this draft." : "Switch back to the computer where you opened templates."}
          <button type="button" className="matrix-rabbit-back" onClick={back}>Back to rabbits</button>
        </div>;
      }
      if (view.kind === "templates") {
        return <TemplateGallery client={recordComputer.client} onClose={back}
          onScratch={() => setView({ kind: "hatch", computerId: view.computerId })}
          onPick={pickTemplate} />;
      }
      const selected = view.template;
      const hatchTemplates = selected && !templates.some((entry) => entry.templateId === selected.templateId) ? [selected, ...templates] : templates;
      return <HatchFlow key={selected?.templateId ?? "scratch"} client={recordComputer.client}
        {...(selected ? { templateId: selected.templateId } : {})} onCancel={back}
        templates={hatchTemplates} onPickTemplate={(templateId) => {
          const template = templates.find((entry) => entry.templateId === templateId);
          if (template) setView((current) => current === view ? { ...view, template } : current);
        }}
        onHatched={({ rabbitId }) => { setView({ kind: "profile", computerId: view.computerId, rabbitId }); refresh(); }} />;
    }
    case "relationships":
      if (!client) break;
      return <RelationshipsGraph client={client} rabbits={local} onBack={back} />;
    case "world":
      // R.9 is read from every computer's rows, so it needs no record computer.
      return <WorldView rabbits={visible} onOpen={onOpen} onBack={back} />;
    case "routine":
      if (!client) break;
      return <DailyRoutine client={client} rabbits={local} onBack={back} />;
    case "warren":
      if (!client) break;
      return <WarrenView key={view.warrenId} client={client} warrenId={view.warrenId} rabbits={local} onBack={() => { back(); warrens.refresh(); }} />;
    case "profile": {
      const profileClient = actions.clientFor(view.computerId);
      if (!profileClient) break;
      // The fetched profile has no computer; retire it on the computer this view was opened from.
      const computerId = view.computerId;
      return <RabbitProfileView key={`${view.computerId}:${view.rabbitId}`} client={profileClient} rabbitId={view.rabbitId}
        onBack={back} onRetire={(rabbit) => onRetire({ ...rabbit, computerId } as RabbitSummary)}
        onOpenChat={onOpenChat ? (chatId) => onOpenChat(computerId, chatId) : undefined} />;
    }
    case "gallery":
      break;
    default: {
      const unreachable: never = view;
      return unreachable;
    }
  }
  const templateStrip = embedded && recordComputer ? <TemplateStrip client={recordComputer.client} onPick={pickTemplate} /> : null;
  return <RabbitGallery slices={slices} rabbits={visible} onRetry={refresh} onOpen={onOpen} onNewRabbit={onNewRabbit} onTemplates={onTemplates}
    compact={embedded} templateStrip={templateStrip}
    menu={{ onOpen, onPauseToggle: actions.onPauseToggle, onRetire }}
    onWorld={() => setView({ kind: "world" })}
    {...(client ? { onRelationships: () => setView({ kind: "relationships" }), onRoutine: () => setView({ kind: "routine" }) } : {})} />;
}

interface RabbitsHomeProps {
  /** Memoized by the host; one entry per signed-in Matrix computer. The first is the record computer for new rabbits. */
  computers: readonly RabbitComputerSource[];
  /** A host-owned inventory (Agents 3c.1 shares it with its count badge). Given, Rabbits fetches nothing of its own. */
  source?: RabbitsInventorySource;
  /** "none" embeds the views in a host that owns navigation: no Rabbits sidebar, inline or portaled. */
  navigation?: "sidebar" | "none";
  /** "hatch" opens straight into New rabbit (the command and the New… menu). */
  initialView?: "gallery" | "hatch";
  /** Opens the rabbit's chat on the computer that supplied its profile. */
  onOpenChat?: (computerId: string, chatId: string) => void;
  /** Mounted Studio sidebar target supplied to the active tab. Standalone views render the same sidebar inline. */
  navigationTarget?: HTMLElement | null;
  studio?: boolean;
}

export function RabbitsHome(props: RabbitsHomeProps) {
  return props.source
    ? <RabbitsHomeBody {...props} computers={props.source.computers} inventory={props.source.inventory} />
    : <RabbitsHomeOwnInventory {...props} />;
}

function RabbitsHomeOwnInventory(props: RabbitsHomeProps) {
  const inventory = useRabbits(props.computers);
  return <RabbitsHomeBody {...props} inventory={inventory} />;
}

/** One read supplies the R.1 sidebar count and the R.3 shortcuts for the record computer. */
function useTemplateCatalog(client: RabbitComputerSource["client"] | undefined): readonly RabbitTemplateSummary[] {
  const [loaded, setLoaded] = useState<{ client: NonNullable<typeof client>; templates: RabbitTemplateSummary[] } | null>(null);
  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    client.templates(controller.signal).then((templates) => {
      if (!controller.signal.aborted) setLoaded({ client, templates });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[rabbits] template catalog unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
      setLoaded(null);
    });
    return () => { controller.abort(); };
  }, [client]);
  return loaded && loaded.client === client ? loaded.templates : [];
}

function RabbitsHomeBody({ computers, inventory, source, navigation = "sidebar", initialView = "gallery", onOpenChat, navigationTarget, studio = false }: RabbitsHomeProps & { inventory: RabbitInventory }) {
  const { slices, rabbits, refresh } = inventory;
  const recordComputer = computers[0];
  const warrens = useWarrens(recordComputer?.client);
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [view, setView] = useState<HomeView>(initialView === "hatch" && recordComputer
    ? { kind: "hatch", computerId: recordComputer.id } : { kind: "gallery" });
  const actions = useRabbitActions(computers, refresh, source?.retire);
  // A committed retire hides a rabbit only in lists fetched before it; a fresher list that has it means a restore.
  const visible = useMemo(() => visibleRabbitRows(rabbits, slices, actions.retire.hidden), [rabbits, slices, actions.retire.hidden]);

  const onOpen = (rabbit: RabbitSummary) => setView({ kind: "profile", computerId: actions.computerOf(rabbit), rabbitId: rabbit.rabbitId });
  const onRetire = (rabbit: RabbitSummary) => { setView({ kind: "gallery" }); actions.onRetire(rabbit); };
  const onNewRabbit = recordComputer ? () => setView({ kind: "hatch", computerId: recordComputer.id }) : undefined;
  const onTemplates = recordComputer ? () => setView({ kind: "templates", computerId: recordComputer.id }) : undefined;
  const templates = useTemplateCatalog(navigation === "sidebar" || view.kind === "hatch" ? recordComputer?.client : undefined);
  const sidebar = <RabbitSidebar rabbits={visible} currentId={view.kind === "profile" ? view.rabbitId : undefined} onOpen={onOpen}
    search={{ query: sidebarQuery, onQueryChange: setSidebarQuery }}
    {...(view.kind === "hatch" ? { currentAction: "new" as const } : view.kind === "templates" ? { currentAction: "templates" as const } : {})}
    onNewRabbit={onNewRabbit} onTemplates={onTemplates} {...(templates.length ? { templateCount: templates.length } : {})}
    warrens={warrens.list} onOpenWarren={(warrenId) => setView({ kind: "warren", warrenId })}
    onNewWarren={recordComputer ? async (name) => {
      const created = await warrens.create(name);
      if (!created.ok) return created.error;
      setView({ kind: "warren", warrenId: created.warrenId });
      return null;
    } : undefined} />;

  return (
    <div className="matrix-rabbits-host" data-rabbits-studio={studio || undefined}>
      <RabbitStudioPresentation.Provider value={studio}>
        <div className="matrix-rabbits-home" data-external-navigation={navigation === "none" || Boolean(navigationTarget) || undefined}>
          {navigation === "none" ? null : navigationTarget ? createPortal(sidebar, navigationTarget) : sidebar}
          <div className="matrix-rabbits-main">
            <HomeMain view={view} setView={setView} recordComputer={recordComputer} templates={templates} visible={visible} slices={slices} refresh={refresh}
              onOpen={onOpen} onRetire={onRetire} onNewRabbit={onNewRabbit} onTemplates={onTemplates} onOpenChat={onOpenChat} actions={actions} warrens={warrens} embedded={navigation === "none"} />
            <Toasts undo={actions.retire.toast ? { label: actions.retire.toast.label, run: () => actions.retire.undo(actions.retire.toast!.key) } : null}
              error={actions.error} onDismiss={actions.dismiss} />
          </div>
        </div>
      </RabbitStudioPresentation.Provider>
    </div>
  );
}
