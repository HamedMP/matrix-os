import { defineConfig } from "vite-plus";

const generated = [
  "**/node_modules/**",
  "**/dist/**",
  "**/dist-electron/**",
  "packages/ui/src/styles/theme.css",
  "packages/ui/src/tokens.ts",
  "pnpm-lock.yaml",
];

export default defineConfig({
  staged: {
    "*": ["vp fmt --no-error-on-unmatched-pattern", "vp lint --no-error-on-unmatched-pattern"],
  },
  fmt: {
    ignorePatterns: [...generated, "scripts/fixtures/**"],
    printWidth: 120,
    sortPackageJson: {},
  },
  lint: {
    ignorePatterns: [...generated, "scripts/fixtures/**"],
    plugins: ["eslint", "oxc", "react", "unicorn", "typescript"],
    jsPlugins: ["@shadcn/lint"],
    settings: {
      shadcn: {
        ui: "@mos/ui/components",
        themeImports: ["^@mos/ui/"],
        note: "See v2/DESIGN.md and the component's .meta.ts for what to use instead.",
      },
    },
    categories: { correctness: "error", suspicious: "error", perf: "warn" },
    rules: {
      "shadcn/no-restyle": ["error", { allow: ["layout"] }],
      "shadcn/no-raw-colors": "error",
      "shadcn/no-arbitrary-values": "error",
      "eslint/no-console": ["error", { allow: ["warn", "error"] }],
      "eslint/no-underscore-dangle": "off",
      "unicorn/consistent-function-scoping": "off",
      "eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "typescript/no-explicit-any": "error",
      "typescript/no-non-null-assertion": "error",
      "typescript/consistent-type-imports": "error",
      "react/no-array-index-key": "error",
      "react/no-unstable-nested-components": "error",
      "react/react-in-jsx-scope": "off",
      "react-hooks/exhaustive-deps": "error",
      "unicorn/no-null": "off",
    },
    overrides: [
      {
        files: ["packages/ui/src/components/**"],
        rules: { "shadcn/no-restyle": "off", "shadcn/no-arbitrary-values": "off" },
      },
      {
        files: ["scripts/**"],
        rules: { "eslint/no-console": "off" },
      },
    ],
  },
});
