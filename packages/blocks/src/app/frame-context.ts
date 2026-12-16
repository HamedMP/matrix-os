/**
 * The host's app renderer, for app.window and app.live. Apps run only in the
 * host's sandboxed frame, which this package cannot import, so the host fills
 * this context (see AppFrameProvider). Without it, or for a slug the gateway
 * would refuse, the blocks get null and draw a placeholder.
 */
import { createContext, useContext, type ReactNode } from "react";
import { SLUG } from "../manifests/app.js";
import { record, text } from "../values.js";

export interface AppFrameRequest {
  slug: string;
  name: string;
  /** `window` is the whole app; `live` is its compact live surface. */
  mode: "window" | "live";
}

export type AppFrameRenderer = (request: AppFrameRequest) => ReactNode;

export const AppFrameContext = createContext<AppFrameRenderer | null>(null);

function readApp(value: unknown): { slug: string; name: string; safe: boolean } {
  const app = record(value);
  const slug = text(app.slug, 80);
  return { slug, name: text(app.name, 60) || slug || "App", safe: SLUG.test(slug) };
}

/** The bound app and the host's drawing of it, or null when there is no host or the slug is unsafe. */
export function useHostedApp(value: unknown, mode: AppFrameRequest["mode"]): { app: ReturnType<typeof readApp>; hosted: ReactNode } {
  const renderApp = useContext(AppFrameContext);
  const app = readApp(value);
  const hosted = renderApp && app.safe ? renderApp({ slug: app.slug, name: app.name, mode }) : null;
  return { app, hosted };
}
