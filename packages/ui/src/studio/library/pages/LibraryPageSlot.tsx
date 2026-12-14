"use client";

import { useState } from "react";
import { studioSidebarV1ScopeKey } from "../../model/sidebar-v1.js";
import type { LibraryRenderState } from "../shell/index.js";
import { LibraryPages } from "./LibraryPages.js";
import type { LibraryPagesProps, PageDialog, PageRoute } from "./pageTypes.js";

type Services = Pick<LibraryPagesProps, "spaces" | "renameProject" | "updateComputer" | "onDetach" | "projectFor" | "onLaunch"
  | "lastComputerId" | "classifyCheckout" | "onProjectComplete" | "onProjectSpaceCreated">;

export function isLibraryPage(route: LibraryRenderState["route"]) {
  return route.kind === "overview" || route.kind === "directory" || route.kind === "new-project";
}

export function LibraryPageSlot({ state, dialogOnly, ...services }: Services & { state: LibraryRenderState; dialogOnly?: boolean }) {
  const { route: location, place, lib, dialog, onDialog, onRoute } = state;
  const [local, setLocal] = useState<{ route: LibraryRenderState["route"]; dialog: PageDialog } | null>(null);
  const localDialog = local?.route === location ? local.dialog : null;
  let route: PageRoute | null = null;
  if (!dialogOnly && location.kind === "overview" && place) route = { kind: "overview", row: place, section: location.section };
  if (!dialogOnly && (location.kind === "directory" || location.kind === "new-project")) route = location;
  return <LibraryPages {...services} account={lib.account} model={lib.model} places={lib.scopes} route={route}
    folder={lib.folder?.host} dialog={localDialog ?? dialog} quick={lib.quick} jump={lib.jump}
    openSessionKeys={lib.left.flatMap(({ id }) => lib.sessionKey?.(id) ?? [])}
    activeSessionKey={lib.activeId ? lib.sessionKey?.(lib.activeId) : undefined}
    onOpenSession={lib.onOpen} onAddComputer={lib.create?.Computers}
    onDialog={(next) => {
      if (dialog) onDialog(null);
      setLocal(next ? { route: location, dialog: next } : null);
    }}
    onBack={() => lib.backward ? lib.history(-1) : onRoute({ kind: "directory", directory: "Projects" })}
    onRoute={(next) => {
      setLocal(null);
      if (next.kind !== "overview") {
        onRoute(next);
        return;
      }
      const id = studioSidebarV1ScopeKey(next.row.scope);
      if (location.kind !== "overview" || location.place !== id) lib.choose(next.row);
      onRoute({ kind: "overview", place: id, section: next.section });
    }}
  />;
}
