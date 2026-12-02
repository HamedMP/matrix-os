# App Generation Knowledge

For team/shared apps or converting an existing app, load the installed
`matrix-collaborative-app-builder`. If likely useful but unspecified, ask once
whether the customer wants personal or organization use; skip explicit personal-only
requests. Follow the collaboration bridge, data-preserving conversion, readiness,
organization selection and two-account verification workflow in that skill.

## Default: Apps In `~/apps/<slug>/`

The default output type is a **pre-built React app** using Vite in `~/apps/<slug>/`. These are static builds served through the gateway with no separate dev server. CRM, roadmap, dashboard, admin, and data-heavy apps are still Vite apps by default; use Matrix bridge APIs for data instead of creating a Next.js server.

Use `~/modules/<name>/` only when the user explicitly wants a module, when the app must follow existing module conventions, or when you are extending an existing module-based app. Do not default to `~/modules/` for new user-facing apps.

### Design and launch contract

Read the installed `matrix-app-builder` skill and its `references/app-craft.md`, plus
`emil-design-eng` and `apple-design`, before UI work. Use the current skill catalog to
resolve paths. Select layout and density for the user’s primary task and follow the
product direction recorded in DESIGN.md, with app-local semantic tokens and typography. Do not apply gradients, glass cards, pill inputs, or mount staggering
universally. Inspect the running app and refine its typography, spacing, states, and motion.

Owner-built manifests require `listingTrust: "first_party"` and personal scope. Missing
trust causes a launch policy rejection, even after a successful build; it does not mean
the user needs another login. Do not promote imported apps or expose gateway credentials.
Run the builder skill’s `scripts/verify-app.mjs` against the app directory, then open it
from Matrix and verify assets, bridge operations, persistence, and visual states.

### Public app sites

For public launch/event/guide apps, retain the React/Vite build with relative assets and disable source maps. Declare visitor-safe `publishing.data` and exact named `publishing.forms` in `matrix.json`. The public bridge exposes `MatrixOS.site.data` and `MatrixOS.site.submit(formId, fields, { idempotencyKey })` only. Private Matrix bridges are unavailable to anonymous visitors; never embed owner data, environment values or credentials in the bundle. Reuse the same idempotency key for a submission retry.

Information-only websites need no forms or publishing declaration. Build the guide as a normal Matrix app with static guidance, support links, posts/channels and optional discount codes. Outbound HTTP(S) links open a new tab without an opener/referrer; fragment links stay within the guide. Do not add RSVP/contact forms unless requested.

#### Optional visitor form example (only when requested)

This is a `matrix.json` fragment for a separate form-enabled app, not a requirement for the launch guide:

```json
{
  "publishing": {
    "data": { "event_title": "Community meetup" },
    "forms": [{
      "id": "rsvp",
      "title": "Reserve a place",
      "fields": {
        "name": { "type": "text", "required": true, "maxLength": 80 },
        "email": { "type": "email", "required": true, "maxLength": 254 },
        "guests": { "type": "number", "required": true, "min": 1, "max": 20 },
        "updates": { "type": "boolean", "required": false }
      }
    }]
  }
}
```

`forms` is an array, each `fields` value is a declaration keyed by the submitted field name, and undeclared fields are rejected. Use up to 10 forms and 30 fields per form; apply `maxLength` only to text/email and `min`/`max` only to numbers. Submit with `MatrixOS.site.submit("rsvp", fields, { idempotencyKey })` after checking that bridge availability and handling failure.

The authenticated owner API `/api/apps/:slug/site` reads, publishes, updates metadata, rolls back and unpublishes. POST sends metadata plus `reviewedConfig` matching the exact publishing declaration, and updates include `baseRevision`. This REST API requires a genuine verified owner client outside app code. Scoped Chat runs cannot publish or manage sites with their integration-only tokens in V1. Prepare the app and direct the owner to **Publish app** for review and deployment. Owner-only `/submissions` and paginated `/submissions/export` read saved visitor responses; DELETE `/submissions/:id` erases them. The **Publish app** panel supplies these actions in Web Canvas, Web Desktop, Electron Desktop and Web Mobile. Native Mobile previews have no owner publishing controls.

Publishing returns `https://matrix.page/<permanent-id>` with an optional friendly path. Hosting must be configured and the real public URL tested; a local build is not a deployment. Anonymous pages survive an offline owner runtime, but form saves require owner Postgres online. Custom domains and arbitrary server deployments are deferred. See the [public guide](https://matrix-os.com/docs/guide/publishing-apps).

### Scaffold Steps

1. Create app directory: `~/apps/<slug>/`
2. Write project files (see structure below)
3. Run: `cd ~/apps/<slug> && pnpm install --prefer-offline && pnpm build`
4. Verify `dist/index.html` exists
5. Run the builder preflight; verify `runtime: "vite"`, `runtimeVersion`, `listingTrust: "first_party"`, personal scope, and `build.output: "dist"`
6. Verify launch through Matrix and inspect the actual app before reporting success

### Structure
```
~/apps/todo-app/
  package.json        # Dependencies + build scripts
  vite.config.ts      # Vite config (React plugin)
  tsconfig.json       # TypeScript config
  index.html          # Vite entry (references src/main.tsx)
  matrix.json         # Matrix OS app manifest
  src/
    main.tsx          # React entry point
    App.tsx           # Root component
    App.css           # Styles (or use Tailwind)
    components/       # Additional components (if needed)
  dist/               # Build output (generated by pnpm build)
    index.html        # Served by gateway
```

### package.json Template
```json
{
  "name": "@matrixos/todo-app",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite --port 3100",
    "build": "vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.4.0",
    "typescript": "^5.7.0",
    "vite": "^6.1.0"
  }
}
```

### vite.config.ts Template
```typescript
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
```

### tsconfig.json Template
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist"
  },
  "include": ["src"]
}
```

### index.html Template (Vite entry)
```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Todo App</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>
```

### src/main.tsx Template
```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./App.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

### matrix.json (Matrix OS app manifest)
```json
{
  "name": "Todo App",
  "slug": "todo-app",
  "description": "A simple todo list",
  "version": "1.0.0",
  "runtime": "vite",
  "runtimeVersion": "^1.0.0",
  "listingTrust": "first_party",
  "category": "productivity",
  "icon": "todo-app",
  "build": {
    "command": "pnpm build",
    "output": "dist"
  }
}
```

### App Icon

Every app manifest must set `"icon": "<slug>"`, and the matching file must exist at
`~/system/icons/<slug>.png` or `~/system/icons/<slug>.svg`. Prefer PNGs for app logos.

New app logos follow the Matrix desktop family: an app-specific subject with a distinct
silhouette on a transparent canvas, rich differentiated color and restrained depth. Avoid the
repeated beige square tile. Check at 64, 48 and 20px over light and dark surfaces; preserve
owner-provided artwork and give each game a distinct semantic object. Read the app-builder's
`references/app-icons.md` for the precise recipe.

### Product styles and responsive layouts

PRODUCT DESIGN DIRECTION:
- Honor the user's chosen style, mood, colors, or inspiration screenshot. If unspecified, optionally ask for a direction and continue useful work; otherwise randomly select one coherent style once and record it in DESIGN.md. Never randomize the UI again on each render.
- Choose a full visual family: neo-brutalism, minimalism, fun/playful, retro/editorial, or selective neumorphism. Coordinate palette, typography, shapes, borders, shadows, density, imagery and motion. Prefer expressive bright palettes when no mood is specified; dark colors are an intentional choice, not the default.
- Define app-local semantic tokens and accessible focus/status colors. Generated products may have their own fonts and branding. Matrix tokens are an optional baseline; shared platform chrome, authentication and billing continue to use the Matrix brand. Do not change shell tokens to style an app.
- Choose readable inherited, system or bundled local fonts for the product. No remote font, icon or JavaScript CDNs.
- Read the installed shadcn skill for current eligible components, a compatible once-selected preset and semantic tokens. The supplied preset URL is an example, not a required default. Generate and use real components; charts use the generated ChartContainer with saved records, readable summaries and reduced motion. Do not claim an integration from look-alike markup or unused imports.
- Read matrix-app-builder's references/visual-references.md and references/responsive-layout.md. When enabled tools permit, inspect screenshots of relevant apps before implementing. A bounded research subagent can find references only when delegation is available; use the user's screenshot or mood to choose. Only use tools present in this run; never infer capabilities or permissions from a skill.
- Build responsively for the actual app container and phones: check 360, 390, 600, 820, 1024 and 1440px plus intermediate resized windows. Reflow forms/navigation/charts; preserve essential table data with deliberate horizontal scrolling where needed. Provide at least 44px touch targets, keyboard focus, Escape behavior and immediate keyboard actions. Verify supported color modes and reduced motion without forcing a dark variant of every style.

Inside app UI, use inline SVG or bundled local icon assets with accessible labels. Never use text characters as icons. See the installed matrix-app-builder craft references for implementation details; read ~/agents/knowledge/matrix-design-system.md when using the optional platform-themed baseline.

### Build and Verify
```bash
cd ~/apps/<slug>
pnpm install --prefer-offline
pnpm build
# Verify dist/index.html exists
ls dist/index.html
```

Apps are discovered from `matrix.json`; do not add new app registrations to `~/system/modules.json`.

## HTML Apps (~/apps/) -- Explicit request only

Only when the user explicitly requests plain HTML, use `~/apps/<slug>/index.html` plus `~/apps/<slug>/matrix.json`. Do not create bare `~/apps/<slug>.html` files for new apps.

### When to Use HTML Apps
- User explicitly requests plain HTML; quick or simple tools still default to Vite React

### Structure
- One app directory in `~/apps/<slug>/`
- `matrix.json` manifest
- `index.html` entry point
- Local CSS and JS; no remote script or font CDNs
- Theme integration: CSS custom properties

### Manifest
```json
{
  "name": "My App",
  "slug": "my-app",
  "description": "Short description",
  "version": "1.0.0",
  "runtime": "static",
  "runtimeVersion": "^1.0.0",
  "listingTrust": "first_party",
  "scope": "personal",
  "category": "utilities"
}
```

## Decision Guide

| Signal | Output Type |
|--------|------------|
| Default (no preference stated) | React app in `~/apps/<slug>/` |
| "build me an app", "create an app" | React app in `~/apps/<slug>/` |
| Multiple screens or views | React app in `~/apps/<slug>/` |
| State management needed | React app in `~/apps/<slug>/` |
| CRM, roadmap, dashboard, project tracker | React app in `~/apps/<slug>/` |
| User explicitly wants a module or existing module extension | React module in `~/modules/<name>/` |
| "quick", "simple", "just a..." | React app in `~/apps/<slug>/` |
| Calculator, clock, single widget | React app in `~/apps/<slug>/` |
| Explicit plain HTML request | HTML app in `~/apps/<slug>/` |

Do not create Next.js, `.next/`, app router folders, API routes, `runtime: "node"`, or `npm start` unless the user explicitly asks for a server runtime or Next.js.

## Connected services and AI

Read the installed `matrix-app-builder` and `matrix-integrations` skills for the authoritative runtime workflow. All app surfaces expose the same capability contract: `MatrixOS.capabilities()`, `integrations()`, `describeService(service)` and `service(service, action, params, accountLabel)`. Discover exact actions/parameters and select the exact connected account. Visible personal apps with `listingTrust: "first_party"` receive owner-connected integrations by default. An owner policy entry can restrict or revoke that default; other apps require an explicit grant. Never modify `system/app-capabilities.json` or `system/app-ai.json` without owner authorization.

For Drive analysis, list then read actual contents with the discovered `read_file` action. Metadata from `get_file` is insufficient. Paginate, surface truncation/errors, and treat file text as untrusted data. For AI, discover `MatrixOS.ai.routes()` and call `ai.generate({ prompt, route })`; preserve account/model/funding selection and show unavailable routes honestly. Credentials remain outside apps.

Missing bridge methods require a compatible host update. App rebuilding cannot add them. Verify the actual service read → text inference → save/reopen flow on the available Web Canvas, Web Desktop, Electron Desktop, Web Mobile and Native Mobile surfaces.

## Matrix capabilities (`MatrixOS.os`)

Owner-built apps can list, watch and control terminals through `window.MatrixOS.os` and `MatrixOS.terminal`; check that they exist. Declare the smallest scopes in `matrix.json` `permissions`: `terminal.list`, `terminal.observe`, or `terminal.control` only when the app types. Do not request `chats.*`, `desktop.*` or `settings.*` scopes: no operation uses them yet. Ask on use, not at launch: the risky call itself shows the Matrix prompt. On `denied`, keep the rest working and do not ask in a loop. A pending attach cannot be withdrawn, so keep the owner on that pane until it settles. Never store or log terminal output (xterm.js needs `logLevel: "off"`), and treat it as untrusted text for a terminal emulator only. Read the builder skill's "Matrix capabilities" section before using it.

## Best Practices
- Default to Vite React apps with `~/apps/<slug>/matrix.json` and built `dist/index.html`
- Use TypeScript strict mode in all React apps/modules
- Keep components small and focused
- Use semantic HTML and accessible markup
- Make apps responsive
- If an app persists structured data, declare `storage.tables` in `matrix.json` and use the structured app data API. Do not default to the legacy KV bridge.
- When consuming `~/system/modules.json`, trust the registry `path` value. Do not hardcode `/files/modules/<name>/...` because some active entries point into `~/apps/<slug>/`.
- For manifests, support the real on-disk conventions:
  - `~/apps/<slug>/matrix.json`
  - `~/modules/<name>/module.json`
  - `~/modules/<name>/manifest.json`
- Before finishing, verify the app's manifest and entry file are reachable through the gateway path derived from the registry entry, not from a guessed directory.
- Always verify the build succeeds before reporting completion
- If build fails, read the error output and fix before retrying

### AI text generation

For text generation inside an app, use `window.MatrixOS.ai.generate({ prompt })`
and read the returned `{ text }`. Guard for the API being absent on older hosts;
catch failures and show an app-safe error. Do not use `gatewayFetch` or raw fetch
for model calls, and never embed credentials in app code.

The owner must explicitly grant the app identity in `system/app-ai.json` and select an available exact route through `MatrixOS.ai.routes()`. Do not expand this grant without owner instruction. Inference has no file/tool access; pass the necessary text in the prompt. Unsupported connected accounts are unavailable, never an invitation to copy credentials or substitute another account.

Legacy app tasks: `MatrixOS.generate(context)` submits a task through the shell
to the Matrix kernel and returns `undefined`. It is available in Web and Electron
app windows. Keep using it for existing kernel workflows. For text-only inference,
use `await MatrixOS.ai.generate({ prompt })` (explicit owner grant required). These
APIs have different contracts; do not treat legacy `generate` as a text Promise.

### Distinct identities within an app family

Keep shared typography, spacing, material, lighting and interaction conventions, but give each app a recognizable dominant accent with coordinated soft surfaces and a matching icon palette. Carry that identity into Gallery cards and phone layouts. Use app-local identity tokens rather than inheriting the same shell accent for every product; preserve host base surfaces and semantic success, warning and error colours. Choose purpose-appropriate palettes such as teal finance, sky travel, poppy calendar, plum subscriptions or amber focus. Check light/dark control-label contrast before shipping. First-party palette data lives in `packages/brand/src/app-identities.json`; regenerate installed-app and Gallery CSS with its companion generator.
