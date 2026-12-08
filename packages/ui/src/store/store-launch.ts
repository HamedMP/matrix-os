import { StoreListingIdSchema } from "@matrix-os/contracts/store";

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

const LISTING_PATH_PREFIX = "__matrix-store__:listing:";

/** The Store window path that opens on one listing's detail (a share link): `__matrix-store__:listing:<id>`. */
export function storeListingPath(listingId: string): string {
  return `${LISTING_PATH_PREFIX}${listingId}`;
}

function listingId(value: string | undefined): string | undefined {
  return value !== undefined && StoreListingIdSchema.safeParse(value).success ? value : undefined;
}

/** The listing a Store window path names, if it names one (a listing id itself contains ":"). */
export function storeListingFromPath(path: string | undefined): string | undefined {
  return path?.startsWith(LISTING_PATH_PREFIX) ? listingId(path.slice(LISTING_PATH_PREFIX.length)) : undefined;
}

/** The listing a Studio Store tab names in its params (`{ listing }`), if any. */
export function storeListingFromParams(params: Readonly<Record<string, string>> | undefined): string | undefined {
  return listingId(params?.listing);
}

/** The ⌘K entries, shared by the Web palette and the Studio command registry. */
export const STORE_COMMANDS: readonly { id: string; title: string; view: StoreInitialView; keywords: readonly string[] }[] = [
  { id: "store-open", title: "Open Matrix Store", view: "discover", keywords: ["store", "apps", "install", "gallery", "browse", "get apps"] },
  { id: "store-search", title: "Search the Store", view: "search", keywords: ["store", "find app", "search apps"] },
  { id: "store-my-apps", title: "My apps", view: "my-apps", keywords: ["installed", "uninstall", "store"] },
  { id: "store-updates", title: "Check for app updates", view: "my-apps", keywords: ["update", "upgrade", "store"] },
  { id: "store-publish", title: "Publish an app", view: "publishing", keywords: ["share", "publish", "release", "store"] },
];
