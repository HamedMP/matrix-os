/** Which Store view a launch opens: `__matrix-store__:<view>` on Web, `{ view }` params in Studio (R-UI-3). */
export const STORE_VIEWS = ["discover", "my-apps", "publishing", "search"] as const;
export type StoreInitialView = (typeof STORE_VIEWS)[number];

export function storeViewFromPath(path: string | undefined): StoreInitialView {
  const suffix = path?.split(":")[1];
  return (STORE_VIEWS as readonly string[]).includes(suffix ?? "") ? suffix as StoreInitialView : "discover";
}

export function storeViewFromParams(params: Readonly<Record<string, string>> | undefined): StoreInitialView {
  const view = params?.view;
  return (STORE_VIEWS as readonly string[]).includes(view ?? "") ? view as StoreInitialView : "discover";
}

/** The ⌘K entries, shared by the Web palette and the Studio command registry. */
export const STORE_COMMANDS: readonly { id: string; title: string; view: StoreInitialView; keywords: readonly string[] }[] = [
  { id: "store-open", title: "Open Matrix Store", view: "discover", keywords: ["store", "apps", "install", "gallery", "browse", "get apps"] },
  { id: "store-search", title: "Search the Store", view: "search", keywords: ["store", "find app", "search apps"] },
  { id: "store-my-apps", title: "My apps", view: "my-apps", keywords: ["installed", "uninstall", "store"] },
  { id: "store-updates", title: "Check for app updates", view: "my-apps", keywords: ["update", "upgrade", "store"] },
  { id: "store-publish", title: "Publish an app", view: "publishing", keywords: ["share", "publish", "release", "store"] },
];
