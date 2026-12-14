export default {
  esbuild: { jsx: "automatic" },
  test: { include: ["packages/ui/src/studio/library/{ui,shell}/**/*.test.{ts,tsx}"] },
};
