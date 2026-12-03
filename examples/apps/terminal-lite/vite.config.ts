import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  // Vite's default target makes esbuild lower xterm's `||=` in a way that minifies to
  // an undeclared name, and the terminal stops at the shell's first mode query.
  build: { target: "es2022" },
});
