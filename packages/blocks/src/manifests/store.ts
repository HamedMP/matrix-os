/**
 * Store and access (stack F4, the Matrix 2.0 design file): manifests only.
 * Server-safe (no React), loaded by the gateway and the kernel. Bound shapes
 * follow the `store.*`, `apps.permissions` and `org.apps.list` operations.
 *
 * The permission review before an install is a trust prompt (spec → Protected
 * core): `app.permissions` only describes what an app asks for, and `get`
 * events go through `store.install`, whose risky scope makes the host ask.
 */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { ROWS } from "#blocks/manifests/data";

const Slug = z.object({ slug: z.string().max(80) });
const Id = z.object({ id: z.string().max(80) });

export const storeHeroManifest = blockManifest({
  type: "store.hero",
  version: 1,
  category: "app",
  summary: "One featured app, large, with what it works with and Get and See details buttons.",
  props: z.object({ badge: z.string().max(24).default("") }),
  binds: { listing: { kind: "any" } },
  events: { get: Slug, open: Slug },
  size: { minSpan: 6, idealSpan: 8, minHeight: 4 },
  use: ["the top of a store view"],
  avoid: ["several apps at once: use app.card in a grid"],
  examples: [{ prompt: "Feature Standup Notes", node: { id: "n_hero", type: "store.hero", props: { badge: "Featured" }, bind: { listing: "featured" }, actions: { get: { op: "store.install", input: { slug: "{{ slug }}" } }, open: { op: "view.open", input: { app: "{{ slug }}" } } } } }],
  empty: "Nothing featured yet",
  a11y: { role: "region", label: "Featured app" },
  copy: ["badge"],
});

export const storeCategoriesManifest = blockManifest({
  type: "store.categories",
  version: 1,
  category: "app",
  summary: "A grid of store categories, such as Work, Money and Games.",
  props: z.object({ title: z.string().max(40).default("Categories") }),
  binds: { categories: ROWS },
  events: { select: Id },
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["browsing the store by kind of app"],
  avoid: ["filters on a list: use chip"],
  examples: [{ prompt: "Store categories", node: { id: "n_cat", type: "store.categories", bind: { categories: "categories" }, actions: { select: { op: "state.set", input: { category: "{{ id }}" } } } } }],
  empty: "No categories",
  a11y: { role: "region", label: "Categories" },
  copy: ["title"],
});

export const appCardManifest = blockManifest({
  type: "app.card",
  version: 1,
  category: "app",
  summary: "A store app with its maker, rating and installs, and a Get button.",
  props: z.object({}),
  binds: { app: { kind: "any" } },
  events: { get: Slug, open: Slug },
  size: { minSpan: 3, idealSpan: 3, minHeight: 2 },
  use: ["one app in a store grid or search result"],
  avoid: ["an app the owner already has: use app.tile"],
  examples: [{ prompt: "Invoice Chaser in the store", node: { id: "n_app", type: "app.card", bind: { app: "listings | first" }, actions: { get: { op: "store.install", input: { slug: "{{ slug }}" } } } } }],
  empty: "No app",
  a11y: { role: "article", label: "App" },
});

export const appPermissionsManifest = blockManifest({
  type: "app.permissions",
  version: 1,
  category: "app",
  summary: "Where an app runs and what it may read, send and keep. Granting stays with the host.",
  props: z.object({}),
  binds: { permissions: { kind: "any" } },
  events: {},
  size: { minSpan: 4, idealSpan: 6, minHeight: 4 },
  use: ["what an app asks for, before or after install"],
  avoid: ["asking the owner to grant access: the host prompt does that"],
  examples: [{ prompt: "What Invoice Chaser can touch", node: { id: "n_perm", type: "app.permissions", bind: { permissions: "permissions" } } }],
  empty: "No permissions listed",
  a11y: { role: "region", label: "Permissions" },
});

export const integrationStatusManifest = blockManifest({
  type: "integration.status",
  version: 1,
  category: "system",
  summary: "The services an app works with, how many are connected, and Connect for the rest.",
  props: z.object({ title: z.string().max(40).default("Works with"), note: z.string().max(120).default("") }),
  binds: { integrations: ROWS },
  events: { connect: Id },
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["the services an app needs before it fully works"],
  avoid: ["one service on its own: use integration.card"],
  examples: [{ prompt: "What Invoice Chaser works with", node: { id: "n_int", type: "integration.status", bind: { integrations: "permissions | pick:integrations" }, actions: { connect: { op: "integrations.connect", input: { id: "{{ id }}" } } } } }],
  empty: "Works on its own",
  a11y: { role: "region", label: "Works with" },
  copy: ["title", "note"],
});

export const versionHistoryManifest = blockManifest({
  type: "version.history",
  version: 1,
  category: "app",
  summary: "An app's versions, newest first, with what changed and which one is current.",
  props: z.object({ title: z.string().max(40).default("Version history"), max: z.int().min(1).max(50).default(10) }),
  binds: { versions: ROWS, current: { kind: "string" } },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["what changed in an app over time"],
  avoid: ["a view's own revisions: the host draws Versions"],
  examples: [{ prompt: "Invoice Chaser's versions", node: { id: "n_ver", type: "version.history", bind: { versions: "listing | pick:versions", current: "listing | pick:version" } } }],
  empty: "No versions yet",
  a11y: { role: "region", label: "Version history" },
  copy: ["title"],
  isEmpty: (data) => !Array.isArray(data.versions) || data.versions.length === 0,
});

export const reviewListManifest = blockManifest({
  type: "review.list",
  version: 1,
  category: "app",
  summary: "Reviews of an app with each one's stars, plus the average and count.",
  props: z.object({ title: z.string().max(40).default("Reviews"), max: z.int().min(1).max(50).default(10) }),
  binds: { reviews: ROWS, rating: { kind: "number" }, count: { kind: "number" } },
  events: {},
  size: { minSpan: 3, idealSpan: 6, minHeight: 3 },
  use: ["what people say about an app"],
  avoid: ["a chat or feed: use feed"],
  examples: [{ prompt: "Reviews of Invoice Chaser", node: { id: "n_rev", type: "review.list", bind: { reviews: "listing | pick:reviews", rating: "listing | pick:rating", count: "listing | pick:reviewCount" } } }],
  empty: "No reviews yet",
  a11y: { role: "region", label: "Reviews" },
  copy: ["title"],
  isEmpty: (data) => !Array.isArray(data.reviews) || data.reviews.length === 0,
});

export const orgAppsManifest = blockManifest({
  type: "org.apps",
  version: 1,
  category: "app",
  summary: "The organization's apps with the owner's role in each, and apps shared with them.",
  props: z.object({}),
  binds: { apps: ROWS, shared: ROWS },
  events: { open: Slug },
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["apps the owner reaches through their organization"],
  avoid: ["the owner's own apps: use app.grid"],
  examples: [{ prompt: "My org's apps", node: { id: "n_org", type: "org.apps", bind: { apps: "orgApps", shared: "sharedApps" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } } }],
  empty: "No org apps yet",
  a11y: { role: "region", label: "Org apps" },
});

export const ROLES = ["admin", "editor", "member", "viewer"] as const;

export const roleBadgeManifest = blockManifest({
  type: "role.badge",
  version: 1,
  category: "app",
  summary: "The owner's role in an app or organization, such as Admin or Viewer.",
  props: z.object({}),
  binds: { role: { kind: "string" } },
  events: {},
  size: { minSpan: 1, idealSpan: 2, minHeight: 1 },
  use: ["a role beside an app or a person"],
  avoid: ["an agent's status: use badge"],
  examples: [{ prompt: "My role in Expense approvals", node: { id: "n_role", type: "role.badge", bind: { role: "orgApps | filter:slug=expenses | first | pick:role" } } }],
  empty: "No role",
  a11y: { role: "status", label: "Role" },
});

export const installStatusManifest = blockManifest({
  type: "install.status",
  version: 1,
  category: "app",
  summary: "One install's progress, then Open when it is installed or Retry with the reason it failed.",
  props: z.object({}),
  binds: { install: { kind: "any" } },
  events: { open: Slug, retry: Slug },
  size: { minSpan: 3, idealSpan: 6, minHeight: 1 },
  use: ["an app being installed"],
  avoid: ["a figure against a limit: use progress"],
  examples: [{ prompt: "How the Invoice Chaser install is going", node: { id: "n_inst", type: "install.status", bind: { install: "installs | first" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } }, retry: { op: "store.install", input: { slug: "{{ slug }}" } } } } }],
  empty: "Nothing installing",
  a11y: { role: "article", label: "Install" },
});
