import { defineConfig } from "vite";
import { rendererConfig } from "./renderer.config";

// The renderer as a plain web page (captures, quick browser checks). Port from STUDIO_WEB_PORT (53xx).
const port = Number(process.env.STUDIO_WEB_PORT ?? 0) || undefined;
export default defineConfig(rendererConfig(port ? { port } : {}));
