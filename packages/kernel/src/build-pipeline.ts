import { mkdirSync, readFileSync, existsSync } from "node:fs";
import * as fs from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface ModuleEntry {
  name: string;
  type: "react-app" | "html-app";
  path: string;
  status: "active" | "inactive";
}

interface ScaffoldOptions {
  name: string;
  title: string;
  description: string;
}

const SIMPLE_SIGNALS = [
  "quick", "simple", "just a", "just an",
  "calculator", "clock", "timer", "stopwatch",
  "converter", "counter", "widget",
];
const writeFileNow = fs.writeFileSync as (
  path: string,
  data: string,
) => void;

function writeTextFile(path: string, content: string): void {
  writeFileNow(path, content);
}

export function detectAppType(message: string): "react" | "html" {
  const lower = message.toLowerCase();
  for (const signal of SIMPLE_SIGNALS) {
    if (lower.includes(signal)) return "html";
  }
  return "react";
}

export function createReactScaffold(modulePath: string, opts: ScaffoldOptions): void {
  mkdirSync(join(modulePath, "src"), { recursive: true });

  writeTextFile(
    join(modulePath, "package.json"),
    JSON.stringify(
      {
        name: `@matrixos/${opts.name}`,
        private: true,
        type: "module",
        scripts: {
          dev: "vite --port 3100",
          build: "vite build",
          preview: "vite preview",
        },
        dependencies: {
          react: "^19.0.0",
          "react-dom": "^19.0.0",
        },
        devDependencies: {
          "@types/react": "^19.0.0",
          "@types/react-dom": "^19.0.0",
          "@vitejs/plugin-react": "^4.4.0",
          typescript: "^5.7.0",
          vite: "^6.1.0",
        },
      },
      null,
      2,
    ),
  );

  writeTextFile(
    join(modulePath, "vite.config.ts"),
    `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
`,
  );

  writeTextFile(
    join(modulePath, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "react-jsx",
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          outDir: "dist",
        },
        include: ["src"],
      },
      null,
      2,
    ),
  );

  writeTextFile(
    join(modulePath, "index.html"),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${opts.title}</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>
`,
  );

  writeTextFile(
    join(modulePath, "module.json"),
    JSON.stringify(
      {
        name: opts.name,
        description: opts.description,
        version: "1.0.0",
        entry: "dist/index.html",
      },
      null,
      2,
    ),
  );

  writeTextFile(
    join(modulePath, "src", "main.tsx"),
    `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./App.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`,
  );

  writeTextFile(
    join(modulePath, "src", "App.tsx"),
    `export default function App() {
  return (
    <div className="app">
      <h1>${opts.title}</h1>
      <p>${opts.description}</p>
    </div>
  );
}
`,
  );

  writeTextFile(
    join(modulePath, "src", "App.css"),
    `:root {
  --bg: var(--matrix-bg, #FAFAF9);
  --fg: var(--matrix-fg, #32352E);
  --primary: var(--matrix-primary, #434E3F);
  --primary-fg: var(--matrix-primary-fg, #FAFAF5);
  --accent: var(--matrix-accent, #D06F25);
  --accent-fg: var(--matrix-accent-fg, #FAFAF5);
  --secondary: var(--matrix-secondary, #F1F0E3);
  --muted: var(--matrix-muted, #E1E1D0);
  --muted-fg: var(--matrix-muted-fg, #747668);
  --card: var(--matrix-card, #FCFCF8);
  --surface: var(--matrix-card, #FCFCF8);
  --border: var(--matrix-border, #D8D6C7);
  --success: var(--matrix-success, #3A7D44);
  --warning: var(--matrix-warning, #E0A12E);
  --danger: var(--matrix-destructive, #D74A3A);
  --sand-light: #F7F1E7;
  --sand-mid: #F3EAE0;
  --sand-warm: #D6AB8B;
  --radius: 22px;
  --shadow: 0 2px 4px rgba(50, 53, 46, 0.06);
}

* { margin: 0; padding: 0; box-sizing: border-box; }

body {
  background: linear-gradient(170deg, var(--sand-light) 0%, var(--sand-mid) 30%, #F7F3ED 60%, var(--sand-light) 100%);
  color: var(--fg);
  font-family: var(--matrix-font-sans, Inter, system-ui, sans-serif);
  min-height: 100vh;
}

.app {
  max-width: 800px;
  margin: 0 auto;
  padding: 2rem;
}

h1, h2 {
  font-family: var(--matrix-font-sans, Inter, system-ui, sans-serif);
  color: var(--fg);
}

h3, h4, h5, h6 {
  font-family: var(--matrix-font-sans, Inter, system-ui, sans-serif);
  font-weight: 600;
  color: var(--fg);
}

h1 { margin-bottom: 1rem; }

button {
  background: var(--primary);
  color: var(--primary-fg);
  border: none;
  padding: 10px 24px;
  border-radius: 50px;
  cursor: pointer;
  font-family: var(--matrix-font-sans, Inter, system-ui, sans-serif);
  font-size: 0.875rem;
  font-weight: 500;
  transition: all 0.2s;
}

button:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(50, 53, 46, 0.1);
}

input, textarea, select {
  background: var(--card);
  color: var(--fg);
  border: 1.5px solid var(--border);
  padding: 12px 20px;
  border-radius: 50px;
  font-family: var(--matrix-font-sans, Inter, system-ui, sans-serif);
  width: 100%;
  outline: none;
  transition: all 0.2s;
}

input:focus, textarea:focus, select:focus {
  border-color: var(--primary);
  box-shadow: 0 0 0 3px rgba(67, 78, 63, 0.08);
}
`,
  );
}

export function registerModule(homePath: string, entry: ModuleEntry): void {
  const modulesPath = join(homePath, "system", "modules.json");
  let modules: ModuleEntry[] = [];

  if (existsSync(modulesPath)) {
    try {
      modules = JSON.parse(readFileSync(modulesPath, "utf-8"));
    } catch (err: unknown) {
      console.warn("[build-pipeline] Could not load module registry:", err instanceof Error ? err.message : String(err));
      modules = [];
    }
  }

  const idx = modules.findIndex((m) => m.name === entry.name);
  if (idx >= 0) {
    modules[idx] = entry;
  } else {
    modules.push(entry);
  }

  mkdirSync(join(homePath, "system"), { recursive: true });
  writeTextFile(modulesPath, JSON.stringify(modules, null, 2) + "\n");
}

export interface OwnerBlockScaffold {
  /** The app slug, `block-<slug>`. */
  appSlug: string;
  /** `block.json`: the block's manifest, already validated by the caller. */
  manifest: { type: string; summary: string; scopes?: readonly string[] } & Record<string, unknown>;
  /** The block's component module: a default-exported React component. */
  source: string;
}

/**
 * The block's own entry. It mounts the owner's component with what the host
 * sends through the narrowed bridge (`window.MatrixOS.props`, `theme`, `emit`)
 * and reports a render error to the host, which then shows the block's error
 * state. Nothing else of the app bridge exists here.
 */
const OWNER_BLOCK_MAIN = `import React from "react";
import { createRoot } from "react-dom/client";
import Block from "./Block";

const bridge = window.MatrixOS;

class Guard extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { bridge.fail("render"); }
  render() { return this.state.failed ? null : this.props.children; }
}

const root = createRoot(document.getElementById("root"));
function draw(input) {
  root.render(
    <Guard>
      <Block props={input.props || {}} data={input.data || {}} width={input.width || 0} theme={bridge.theme} emit={bridge.emit} />
    </Guard>,
  );
}
window.addEventListener("error", () => bridge.fail("script"));
draw(bridge.props);
bridge.onProps(draw);
`;

/**
 * Writes an owner-made block as a Vite app (spec 2797 → Owner-made blocks):
 * `block.json`, a hidden `matrix.json` with its scopes, the entry and the
 * owner's component. Every file is an exclusive create into a fresh
 * directory, so a scaffold never overwrites a file it did not write.
 */
export async function scaffoldOwnerBlock(dir: string, block: OwnerBlockScaffold): Promise<void> {
  await mkdir(join(dir, "src"), { recursive: true });
  const write = (name: string, content: string) => writeFile(join(dir, name), content, { flag: "wx" });
  const matrix = {
    name: block.manifest.summary.slice(0, 60),
    slug: block.appSlug,
    description: block.manifest.summary,
    version: "1.0.0",
    runtime: "vite",
    runtimeVersion: "^1.0.0",
    hidden: true,
    permissions: [...(block.manifest.scopes ?? [])],
    build: {
      install: "true",
      command: "vite build --base ./ --outDir dist",
      output: "dist",
      timeout: 120,
      sourceGlobs: ["src/**", "index.html", "matrix.json", "block.json", "vite.config.mjs"],
    },
  };
  await write("block.json", `${JSON.stringify(block.manifest, null, 2)}\n`);
  await write("matrix.json", `${JSON.stringify(matrix, null, 2)}\n`);
  await write("index.html", `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`);
  // The automatic JSX runtime, so the owner's component needs no React import.
  await write("vite.config.mjs", `export default { base: "./", esbuild: { jsx: "automatic" }, build: { outDir: "dist", emptyOutDir: true } };\n`);
  await write(join("src", "main.jsx"), OWNER_BLOCK_MAIN);
  await write(join("src", "Block.jsx"), block.source);
}
