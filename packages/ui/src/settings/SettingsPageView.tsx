import { useEffect, useState, type ComponentType } from "react";
import type { SettingsHostContext, SettingsPage, SettingsPageProps } from "./registry.js";
import { loadSettingsPage } from "./page-loader.js";
import { Button } from "../Button.js";

type LoadState =
  | { status: "loading"; page: SettingsPage }
  | { status: "ready"; page: SettingsPage; Component: ComponentType<SettingsPageProps> }
  | { status: "failed"; page: SettingsPage };

const SKELETON_DELAY_MS = 150;

/** Renders one page; a skeleton only after 150 ms, and a failed load as an error with Retry. */
export function SettingsPageView({ page, context, tab, onNavigate }: { page: SettingsPage; context: SettingsHostContext; tab?: string; onNavigate?: (pageId: string) => void }) {
  const [state, setState] = useState<LoadState>({ status: "loading", page });
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);
  const current = state.page === page ? state : { status: "loading" as const, page };

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => { if (live) setSlow(true); }, SKELETON_DELAY_MS);
    loadSettingsPage(page).then(
      (Component) => { if (live) setState({ status: "ready", page, Component }); },
      (error: unknown) => {
        console.warn("[settings] page failed to load", page.id, error instanceof Error ? error.name : typeof error);
        if (live) setState({ status: "failed", page });
      },
    ).finally(() => clearTimeout(timer));
    return () => {
      live = false;
      clearTimeout(timer);
      setSlow(false);
    };
  }, [page, attempt]);

  if (current.status === "ready") {
    const { Component } = current;
    const navigation = onNavigate ? { onNavigate } : {};
    return tab === undefined ? <Component context={context} {...navigation} /> : <Component context={context} tab={tab} {...navigation} />;
  }
  if (current.status === "failed") {
    return (
      <div className="mx-settings-error" role="alert">
        <p>This page didn’t load.</p>
        <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>
      </div>
    );
  }
  return slow ? <div className="mx-settings-skeleton" aria-busy="true" aria-label={`Loading ${page.label}`} /> : null;
}
