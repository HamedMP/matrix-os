import type { StudioDeepLink } from "../../../shared/host";
import type { AppIntent } from "../../../shared/window-channels";
import type { SessionRow, Tab } from "@/platform/feature";

/**
 * Pure: what the desktop app's native events mean in the shell. Deep links (`matrixos://open/…`),
 * app intents (`MatrixOS.openApp / generate / navigate`) and popups from Browser tabs become a
 * tab to open, a session row to open, or a draft for an agent. Nothing here trusts its input:
 * every id was bounded in the preload, and slugs are checked again before they name a path.
 */

export type TabInput = Omit<Tab, "id"> & { id?: string };
export type HostAction =
  | { kind: "tab"; tab: TabInput }
  | { kind: "row"; row: SessionRow }
  | { kind: "project"; computer: string; id: string }
  | { kind: "none"; reason: string };

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Gateway apps the Files feature hosts with a file path (Figma H.1/H.2). */
const OFFICE = new Set(["docs", "sheets", "calendar", "mail"]);
/** The Apps feature's running-app tab (features/apps/actions.ts). */
const APP_KIND = "apps.app";

const title = (slug: string) => slug.charAt(0).toUpperCase() + slug.slice(1);

/** One running app in its own tab, on a computer. */
export function appTab(slug: string, computer: string | null, name?: string, query?: Record<string, string>): TabInput | null {
  if (!SLUG.test(slug)) return null;
  const search = query && Object.keys(query).length > 0 ? `?${new URLSearchParams(query).toString()}` : "";
  return { id: `${APP_KIND}:${slug}`, kind: APP_KIND, title: (name ?? title(slug)).slice(0, 80), computer, params: { slug, path: `/apps/${slug}/${search}` } };
}

/** `matrixos://open/<target>/<id>?computer=<slot>`. Session rows win for chats and terminals (they know the tab shape). */
export function deepLinkAction(link: StudioDeepLink, rows: { terminals: readonly SessionRow[]; chats: readonly SessionRow[] }): HostAction {
  if (link.kind !== "open") return { kind: "none", reason: "auth" };
  const computer = link.computer ?? "primary";
  const onComputer = (row: SessionRow) => !link.computer || row.computer === link.computer;
  switch (link.target) {
    case "chat": {
      const row = rows.chats.find((candidate) => candidate.id === `chat:${link.id}` && onComputer(candidate));
      if (row) return { kind: "row", row };
      return { kind: "tab", tab: { kind: "chat", title: "Chat", computer: link.computer ?? null, params: { chatId: link.id } } };
    }
    case "terminal": {
      // Terminal rows are keyed `<computer>|<workspace>:<tab>`; the link names the tab (`tt_…`) or `<workspace>:<tab>`.
      const row = rows.terminals.find((candidate) => (candidate.id === link.id || candidate.id.endsWith(`:${link.id}`) || candidate.id.endsWith(`|${link.id}`)) && onComputer(candidate));
      return row ? { kind: "row", row } : { kind: "none", reason: "That terminal isn’t running any more." };
    }
    case "project":
      return { kind: "project", computer, id: link.id };
    case "app": {
      const tab = appTab(link.id, computer);
      return tab ? { kind: "tab", tab } : { kind: "none", reason: "That app link isn’t valid." };
    }
    case "computer": {
      // The id is the computer's runtime slot; the Computers feature keys its cards `slot:<slot>` (3b.17).
      if (!SLUG.test(link.id)) return { kind: "none", reason: "That computer link isn’t valid." };
      return { kind: "tab", tab: { id: `computer:slot:${link.id}`, kind: "computer", title: "Computer", computer: link.id, params: { card: `slot:${link.id}`, slot: link.id, nodeId: null } } };
    }
  }
}

/**
 * An app asked the host to act. `generate` and `navigate` go to an agent the way Web Desktop sends
 * them to the kernel (`[App: notes] …`), as a draft the person sends; `open-app` opens the app,
 * an Office app on its file, or the file's folder.
 */
export function intentAction(intent: AppIntent): HostAction | { kind: "draft"; computer: string; text: string } {
  const computer = intent.computer;
  if (intent.type === "generate") return { kind: "draft", computer, text: `[App: ${intent.app}] ${intent.context}` };
  if (intent.type === "navigate") {
    return { kind: "draft", computer, text: `[App: ${intent.app}] Navigate to ${intent.route}${intent.context ? `: ${intent.context}` : ""}` };
  }
  const path = intent.path.replace(/^\/files\//, "").replace(/^\/+/, "");
  const name = intent.name.trim().toLowerCase();
  if (OFFICE.has(name)) {
    return { kind: "tab", tab: { kind: "app", title: path.split("/").pop() || title(name), computer, params: { app: name, ...(path ? { path } : {}) } } };
  }
  // "apps/games/2048/index.html" or "apps/notes/" -> the app folder's slug.
  const app = /^apps\/(?:[a-z0-9-]+\/)*?([a-z0-9][a-z0-9-]{0,63})\/(?:index\.html)?$/.exec(path);
  if (app) {
    const tab = appTab(app[1]!, computer, intent.name);
    if (tab) return { kind: "tab", tab };
  }
  if (path && !path.includes("..")) {
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    return { kind: "tab", tab: { kind: "files", title: "Files", computer, params: { location: `folder:${folder}` } } };
  }
  const tab = SLUG.test(name) ? appTab(name, computer, intent.name) : null;
  return tab ? { kind: "tab", tab } : { kind: "none", reason: "That app isn’t on this computer." };
}

/** A Browser-tab popup (target=_blank, window.open) as a new Browser tab on the same computer as the active one. */
export function popupTab(url: string, activeComputer: string | null): TabInput | null {
  if (!/^https?:\/\//i.test(url) || url.length > 4096) return null;
  return { kind: "browser", title: "New tab", computer: activeComputer, params: { url } };
}
