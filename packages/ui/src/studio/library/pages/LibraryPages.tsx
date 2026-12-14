"use client";

import { useState, useSyncExternalStore } from "react";
import type { StudioSpace } from "@matrix-os/contracts/studio";
import { Flyout } from "../ui/index.js";
import type { StudioSpacesSnapshot } from "../../shell/studio-spaces.js";
import { Computers } from "./Computers.js";
import { Membership } from "./Membership.js";
import { NewProject } from "./NewProject.js";
import { Overview } from "./Overview.js";
import { PlaceEditor } from "./PlaceEditor.js";
import { Projects } from "./Projects.js";
import { Spaces } from "./Spaces.js";
import type { LibraryPagesProps, PageDialog, PlaceRow } from "./pageTypes.js";
import { usePagePreferences } from "./pagePreferences.js";
import "./views.css";

const emptySpaceSnapshot: StudioSpacesSnapshot = { status: "signed-out", spaces: [] };
const emptyStore = () => emptySpaceSnapshot;
const emptySubscribe = () => () => undefined;
const directoryViews = { Computers, Projects, Spaces };

function Pages({ host, snapshot }: { host: LibraryPagesProps; snapshot: StudioSpacesSnapshot }) {
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const show = host.onDialog ?? setDialog;
  const state = host.onDialog ? host.dialog : dialog;
  const preferences = usePagePreferences(host, snapshot.spaces, !!snapshot.temporary);
  const { route } = host;
  const close = () => show(null);
  const recordStart = (space: StudioSpace, location: { computerId: string; path: string }) => {
    const row: PlaceRow = { key: `user:${space.id}`, scope: { kind: "space", id: `user:${space.id}` }, label: space.name };
    preferences.saveProjectSpace(row, location);
    host.onProjectSpaceCreated?.(space, location);
  };
  const Directory = route?.kind === "directory" ? directoryViews[route.directory] : undefined;
  return <>
    {Directory && route?.kind === "directory" && <Directory key={route.directory} host={host} preferences={preferences} show={show} />}
    {route?.kind === "overview" && <Overview key={route.row.key} host={host} row={route.row} section={route.section}
      records={snapshot.spaces} preferences={preferences} show={show} />}
    {route?.kind === "new-project" && <NewProject host={{ ...host, onProjectSpaceCreated: recordStart }} />}
    {state && <Flyout anchor={state.anchor} label={state.kind === "edit" ? "Edit place" : "Space membership"} onClose={close}
      className="st-lib-page-flyout ph-no-capture">
      <div data-studio-v2 className={state.kind === "edit" ? "st-lib-place-sheet" : "st-lib-membership-sheet"}>
        {state.kind === "edit" ? <PlaceEditor key={state.row?.key ?? "new"} host={host} state={state} records={snapshot.spaces}
          preferences={preferences} close={close} />
          : <Membership key={`${state.resource}:${state.place?.key ?? state.tab?.key ?? ""}`} host={host} state={state} records={snapshot.spaces}
            preferences={preferences} close={close} show={show} />}
      </div>
    </Flyout>}
  </>;
}

export function LibraryPages(host: LibraryPagesProps) {
  const controller = host.spaces?.controller;
  const snapshot = useSyncExternalStore(controller?.subscribe ?? emptySubscribe, controller?.getSnapshot ?? emptyStore, emptyStore);
  return <Pages key={JSON.stringify([host.account ?? null, !!snapshot.temporary])} host={host} snapshot={snapshot} />;
}
