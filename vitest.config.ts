import path from "node:path";
import { defineConfig } from "vitest/config";
import postgresOnlyFiles from "./scripts/ci/remaining-postgres-only-files.json";
import { DurationSequencer, testWorkers } from "./scripts/ci/test-sequencer";
import { reactCompilerForTests } from "./tests/helpers/react-compiler-vite-plugin";

export default defineConfig({
  plugins: [
    // shell/src and packages/ui/src compile through the React Compiler, as in the Next build.
    reactCompilerForTests(__dirname),
    {
      name: "chess-app-test-mock",
      enforce: "pre",
      resolveId(source, importer) {
        if (source === "@matrix-os/ui") {
          return path.resolve(__dirname, "packages/ui/src/index.ts");
        }
        if (!importer) return null;
        const normalized = importer.split(path.sep).join("/");
        if (
          source === "@tiptap/react" &&
          normalized.endsWith("/home/apps/notes/src/RichEditor.tsx")
        ) {
          return path.resolve(__dirname, "tests/default-apps/mocks/tiptap-react.ts");
        }
        if (
          source === "@tiptap/starter-kit" &&
          normalized.endsWith("/home/apps/notes/src/RichEditor.tsx")
        ) {
          return path.resolve(__dirname, "tests/default-apps/mocks/tiptap-starter-kit.ts");
        }
        if (source !== "chess.js") return null;
        // Keep FakeChess scoped to the chess app integration test and the
        // component it renders so lower-level chess unit tests opt in explicitly.
        if (
          normalized.endsWith("/tests/default-apps/chess-app.test.tsx") ||
          normalized.endsWith("/home/apps/games/chess/src/App.tsx")
        ) {
          return path.resolve(__dirname, "tests/default-apps/mocks/chess-js.ts");
        }
        return null;
      },
    },
  ],
  resolve: {
    conditions: ["node"],
    alias: {
      "@matrix-os/terminal-runtime/held-launch-channel": path.resolve(__dirname, "packages/terminal-runtime/src/held-launch-channel.ts"),
      "@matrix-os/terminal-runtime/workspace-launch-protocol": path.resolve(__dirname, "packages/terminal-runtime/src/workspace-launch-protocol.ts"),
      "@matrix-os/terminal-runtime/generation-closure": path.resolve(__dirname, "packages/terminal-runtime/src/generation-closure.mjs"),
      "@matrix-os/terminal-runtime/native-host-descriptor": path.resolve(__dirname, "packages/terminal-runtime/src/native-host-descriptor.ts"),
      "@matrix-os/terminal-runtime/native-host-unit": path.resolve(__dirname, "packages/terminal-runtime/src/native-host-unit.ts"),
      "@matrix-os/terminal-runtime/native-host-lifecycle": path.resolve(__dirname, "packages/terminal-runtime/src/native-host-lifecycle.ts"),
      "@matrix-os/terminal-runtime/generation-lock": path.resolve(__dirname, "packages/terminal-runtime/src/generation-lock.ts"),
      "@matrix-os/contracts/work-computer-host": path.resolve(__dirname, "packages/contracts/src/work-computer-host.ts"),
      "@matrix-os/contracts/work-computers": path.resolve(__dirname, "packages/contracts/src/work-computers.ts"),
      "@matrix-os/contracts/studio": path.resolve(__dirname, "packages/contracts/src/studio/index.ts"),
      "@matrix-os/contracts/schedules": path.resolve(__dirname, "packages/contracts/src/schedules.ts"),
      "@matrix-os/contracts/tasks": path.resolve(__dirname, "packages/contracts/src/tasks.ts"),
      "@matrix-os/brand/studio": path.resolve(__dirname, "packages/brand/src/studio/index.ts"),
      "@matrix-os/ui/studio/model": path.resolve(__dirname, "packages/ui/src/studio/model/index.ts"),
      "@matrix-os/ui/studio": path.resolve(__dirname, "packages/ui/src/studio/index.ts"),
      "@matrix-os/brand/themes": path.resolve(__dirname, "packages/brand/src/themes"),
      "@matrix-os/ui/routine-action": path.resolve(__dirname, "packages/ui/src/routine-action/index.ts"),
      "@matrix-os/ui/appearance": path.resolve(__dirname, "packages/ui/src/appearance/index.ts"),
      "@matrix-os/ui/shortcuts": path.resolve(__dirname, "packages/ui/src/shortcuts/index.ts"),
      "@matrix-os/ui/collaborative-app-sharing": path.resolve(__dirname, "packages/ui/src/collaboration/collaborative-app-sharing.ts"),
      "@matrix-os/ui/growth/studio": path.resolve(__dirname, "packages/ui/src/growth/register-studio.ts"),
      "@matrix-os/ui/growth": path.resolve(__dirname, "packages/ui/src/growth/index.ts"),
      "@matrix-os/ui/feature-flags": path.resolve(__dirname, "packages/ui/src/feature-flags.ts"),
      "@matrix-os/ui/team": path.resolve(__dirname, "packages/ui/src/team/index.ts"),
      "@matrix-os/ui/agents": path.resolve(__dirname, "packages/ui/src/agents/index.ts"),
      "@matrix-os/ui/billing": path.resolve(__dirname, "packages/ui/src/billing/index.ts"),
      "@matrix-os/ui/terminal-search": path.resolve(__dirname, "packages/ui/src/terminal-search/index.ts"),
      "@matrix-os/ui/settings": path.resolve(__dirname, "packages/ui/src/settings/index.ts"),
      "@matrix-os/ui/ai-accounts": path.resolve(__dirname, "packages/ui/src/ai-accounts/index.ts"),
      "@matrix-os/ui/terminal-appearance": path.resolve(__dirname, "packages/ui/src/terminal-appearance/index.ts"),
      "@matrix-os/ui/fleet": path.resolve(__dirname, "packages/ui/src/fleet/index.ts"),
      "@matrix-os/ui/random-uuid": path.resolve(__dirname, "packages/ui/src/random-uuid.ts"),
      "@matrix-os/brand/boot-screen": path.resolve(__dirname, "packages/brand/src/boot-screen.ts"),
      "vitest-environment-gateway-renderer": path.resolve(__dirname, "tests/helpers/gateway-renderer-environment.ts"),
      "@": path.resolve(__dirname, "shell/src"),
      "@desktop": path.resolve(__dirname, "desktop/src"),
      "@renderer": path.resolve(__dirname, "desktop/src/renderer/src"),
      "@matrix-os/brand/tokens": path.resolve(__dirname, "packages/brand/src/tokens.ts"),
      "@matrix-os/brand/marks": path.resolve(__dirname, "packages/brand/src/marks.ts"),
      "@matrix-os/brand": path.resolve(__dirname, "packages/brand/src/index.ts"),
      "@matrix-os/contracts/discovery": path.resolve(__dirname, "packages/contracts/src/discovery/index.ts"),
      "@matrix-os/contracts/notifications": path.resolve(__dirname, "packages/contracts/src/notifications.ts"),
      "@matrix-os/contracts/lifecycle": path.resolve(__dirname, "packages/contracts/src/lifecycle/index.ts"),
      "@matrix-os/contracts/mobile": path.resolve(__dirname, "packages/contracts/src/mobile.ts"),
      "@matrix-os/contracts/ai-accounts": path.resolve(__dirname, "packages/contracts/src/ai-accounts/index.ts"),
      "@matrix-os/contracts/mac-verification-terminal": path.resolve(__dirname, "packages/contracts/src/mac-verification-terminal.ts"),
      "@matrix-os/contracts/terminal-engine": path.resolve(__dirname, "packages/contracts/src/terminal-engine.ts"),
      "@matrix-os/contracts/terminal-search": path.resolve(__dirname, "packages/contracts/src/terminal-search.ts"),
      "@matrix-os/contracts/terminal-agent-status": path.resolve(__dirname, "packages/contracts/src/terminal-agent-status.ts"),
      "@matrix-os/contracts/terminal-themes": path.resolve(__dirname, "packages/contracts/src/terminal-themes.ts"),
      "@matrix-os/contracts/terminal-appearance": path.resolve(__dirname, "packages/contracts/src/terminal-appearance.ts"),
      "@matrix-os/terminal-themes": path.resolve(__dirname, "packages/terminal-themes/src/index.ts"),
      "@matrix-os/contracts/command-preview-policy": path.resolve(__dirname, "packages/contracts/src/command-preview-policy.mjs"),
      "@matrix-os/contracts/integration-marketplace": path.resolve(__dirname, "packages/contracts/src/integration-marketplace.ts"),
      "@matrix-os/contracts/managed-integrations": path.resolve(__dirname, "packages/contracts/src/managed-integrations.ts"),
      "@matrix-os/contracts/remote-mcp-catalog": path.resolve(__dirname, "packages/contracts/src/remote-mcp-catalog.ts"),
      "@matrix-os/contracts/bokio-integration": path.resolve(__dirname, "packages/contracts/src/bokio-integration.ts"),
      "@matrix-os/contracts/data-imports": path.resolve(__dirname, "packages/contracts/src/data-imports.ts"),
      "@matrix-os/contracts/http-request-deadlines": path.resolve(__dirname, "packages/contracts/src/http-request-deadlines.ts"),
      "@matrix-os/contracts/chat-subagent": path.resolve(__dirname, "packages/contracts/src/chat-subagent.ts"),
      "@matrix-os/contracts/app-gallery-bridge-policy": path.resolve(__dirname, "packages/contracts/src/app-gallery-bridge-policy.ts"),
      "@matrix-os/contracts/app-gallery-inventory": path.resolve(__dirname, "packages/contracts/src/app-gallery-inventory.ts"),
      "@matrix-os/contracts/app-gallery": path.resolve(__dirname, "packages/contracts/src/app-gallery.ts"),
      "@matrix-os/contracts/codex-chat-import": path.resolve(__dirname, "packages/contracts/src/codex-chat-import.ts"),
      "@matrix-os/contracts/collaboration": path.resolve(__dirname, "packages/contracts/src/collaboration.ts"),
      "@matrix-os/contracts/ai-usage/node": path.resolve(__dirname, "packages/contracts/src/ai-usage/node.ts"),
      "@matrix-os/contracts/ai-usage": path.resolve(__dirname, "packages/contracts/src/ai-usage/index.ts"),
      "@matrix-os/contracts/local-chat-import": path.resolve(__dirname, "packages/contracts/src/local-chat-import/index.ts"),
      "@matrix-os/contracts/routine-destination": path.resolve(__dirname, "packages/contracts/src/routine-destination.ts"),
      "@matrix-os/contracts/herdr-terminals": path.resolve(__dirname, "packages/contracts/src/herdr-terminals.ts"),
      "@matrix-os/contracts/agents-orchestration": path.resolve(__dirname, "packages/contracts/src/agents-orchestration/index.ts"),
      "@matrix-os/contracts/agents-mission": path.resolve(__dirname, "packages/contracts/src/agents-orchestration/mission/index.ts"),
      "@matrix-os/contracts/browser-runs": path.resolve(__dirname, "packages/contracts/src/browser-runs/index.ts"),
      "@matrix-os/contracts/academy": path.resolve(__dirname, "packages/contracts/src/academy/index.ts"),
      "@matrix-os/contracts/compute-nodes": path.resolve(__dirname, "packages/contracts/src/compute-nodes/index.ts"),
      "@matrix-os/contracts/setup-import": path.resolve(__dirname, "packages/contracts/src/setup-import/index.ts"),
      "@matrix-os/contracts/runtime-lifecycle": path.resolve(__dirname, "packages/contracts/src/runtime-lifecycle.ts"),
      "@matrix-os/contracts/free-plan-copy": path.resolve(__dirname, "packages/contracts/src/free-plan-copy.ts"),
      "@matrix-os/contracts/onboarding-guardian": path.resolve(__dirname, "packages/contracts/src/onboarding-guardian.ts"),
      "@matrix-os/contracts/store": path.resolve(__dirname, "packages/contracts/src/store/index.ts"),
      "@matrix-os/contracts/brain": path.resolve(__dirname, "packages/contracts/src/brain/index.ts"),
      "@matrix-os/contracts/growth": path.resolve(__dirname, "packages/contracts/src/growth/index.ts"),
      "@matrix-os/contracts/routine-cli": path.resolve(__dirname, "packages/contracts/src/routine-cli.ts"),
      "@matrix-os/contracts/bots": path.resolve(__dirname, "packages/contracts/src/bots/index.ts"),
      "@matrix-os/contracts/rabbits": path.resolve(__dirname, "packages/contracts/src/rabbits/index.ts"),
      "@matrix-os/contracts/keyboard-shortcuts": path.resolve(__dirname, "packages/contracts/src/keyboard-shortcuts.ts"),
      "@matrix-os/contracts/voice-session": path.resolve(__dirname, "packages/contracts/src/voice-session.ts"),
      "@matrix-os/contracts/voice-preferences": path.resolve(__dirname, "packages/contracts/src/voice-preferences.ts"),
      "@matrix-os/contracts/slack-bridge": path.resolve(__dirname, "packages/contracts/src/slack-bridge.ts"),
      "@matrix-os/bot-runtime": path.resolve(__dirname, "packages/bot-runtime/src/index.ts"),
      "@matrix-os/herdr-core-client/protocol": path.resolve(__dirname, "packages/herdr-core-client/src/protocol.ts"),
      "@matrix-os/herdr-core-client/client": path.resolve(__dirname, "packages/herdr-core-client/src/client.ts"),
      "@matrix-os/herdr-core-client/sessions": path.resolve(__dirname, "packages/herdr-core-client/src/sessions.ts"),
      "@matrix-os/herdr-core-client/session-host": path.resolve(__dirname, "packages/herdr-core-client/src/session-host.ts"),
      "@matrix-os/herdr-core-client/terminal": path.resolve(__dirname, "packages/herdr-core-client/src/terminal.ts"),
      "@matrix-os/herdr-core-client/describe-error": path.resolve(__dirname, "packages/herdr-core-client/src/describe-error.ts"),
      "@matrix-os/herdr-core-client": path.resolve(__dirname, "packages/herdr-core-client/src/index.ts"),
      "@matrix-os/contracts/preview-pair-artifact": path.resolve(__dirname, "packages/contracts/src/preview-pair-artifact.ts"),
      "@matrix-os/contracts/preview-pair-launch": path.resolve(__dirname, "packages/contracts/src/preview-pair-launch.ts"),
      "@matrix-os/contracts/project-task-client": path.resolve(__dirname, "packages/contracts/src/project-task-client.ts"),
      "@matrix-os/contracts/preview-pair-control": path.resolve(__dirname, "packages/contracts/src/preview-pair-control.ts"),
      "@matrix-os/contracts/preview-pair": path.resolve(__dirname, "packages/contracts/src/preview-pair.ts"),
      "@matrix-os/contracts/app-files": path.resolve(__dirname, "packages/contracts/src/app-files.ts"),
      "@matrix-os/contracts/mission-goal-workers": path.resolve(__dirname, "packages/contracts/src/mission-goal-workers.ts"),
      "@matrix-os/contracts/mission-worker-grant": path.resolve(__dirname, "packages/contracts/src/mission-worker-grant.ts"),
      "@matrix-os/contracts/mission-placements": path.resolve(__dirname, "packages/contracts/src/mission-placements.ts"),
      "@matrix-os/contracts/app-os": path.resolve(__dirname, "packages/contracts/src/app-os/index.ts"),
      "@matrix-os/contracts/public-api/mcp": path.resolve(__dirname, "packages/contracts/src/public-api/domains/mcp.ts"),
      "@matrix-os/contracts/public-api": path.resolve(__dirname, "packages/contracts/src/public-api/index.ts"),
      "@matrix-os/contracts/view-registry": path.resolve(__dirname, "packages/contracts/src/view-registry.ts"),
      "@matrix-os/contracts/theme-file": path.resolve(__dirname, "packages/contracts/src/theme-file.ts"),
      "@matrix-os/contracts/cli-map": path.resolve(__dirname, "packages/contracts/src/cli-map.ts"),
      "@matrix-os/client": path.resolve(__dirname, "packages/client/src/index.ts"),
      "@matrix-os/contracts/app-data": path.resolve(__dirname, "packages/contracts/src/app-data.ts"),
      "@matrix-os/contracts/owner-file-lock": path.resolve(__dirname, "packages/contracts/src/owner-file-lock.ts"),
      "@matrix-os/contracts/office-open-with": path.resolve(__dirname, "packages/contracts/src/office-open-with.ts"),
      "@matrix-os/contracts/office-documents": path.resolve(__dirname, "packages/contracts/src/office-documents.ts"),
      "@matrix-os/contracts/office-home": path.resolve(__dirname, "packages/contracts/src/office-home.ts"),
      "@matrix-os/contracts/ask-about": path.resolve(__dirname, "packages/contracts/src/ask-about.ts"),
      "@matrix-os/contracts/project-tasks": path.resolve(__dirname, "packages/contracts/src/project-tasks.ts"),
      "@matrix-os/contracts": path.resolve(__dirname, "packages/contracts/src/index.ts"),
      "@matrix-os/observability/postgres": path.resolve(__dirname, "packages/observability/src/postgres.ts"),
      "@matrix-os/observability/client": path.resolve(
        __dirname,
        "packages/observability/src/client.ts",
      ),
      "@matrix-os/observability/events": path.resolve(
        __dirname,
        "packages/observability/src/events.ts",
      ),
      "@matrix-os/kernel/security/external-content": path.resolve(
        __dirname,
        "packages/kernel/src/security/external-content.ts",
      ),
      "@matrix-os/kernel/security/audit": path.resolve(
        __dirname,
        "packages/kernel/src/security/audit.ts",
      ),
      "@matrix-os/kernel/security/ssrf-guard": path.resolve(
        __dirname,
        "packages/kernel/src/security/ssrf-guard.ts",
      ),
      "@matrix-os/kernel/security/pinned-fetch": path.resolve(
        __dirname,
        "packages/kernel/src/security/pinned-fetch.ts",
      ),
      "@matrix-os/kernel/skill-registry": path.resolve(
        __dirname,
        "packages/kernel/src/skill-registry.ts",
      ),
      "@matrix-os/kernel": path.resolve(__dirname, "packages/kernel/src/index.ts"),
      vitest: path.resolve(__dirname, "node_modules/vitest"),
      "@tanstack/react-query": path.resolve(__dirname, "shell/node_modules/@tanstack/react-query"),
      react: path.resolve(__dirname, "node_modules/react"),
      "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
      "@aws-sdk/client-s3": path.resolve(__dirname, "node_modules/@aws-sdk/client-s3"),
    },
  },
  test: {
    // Tests must never send CLI telemetry. CI lanes (e.g. Linux qualification) may export PostHog
    // tokens with no network, and a failed capture would add stray lines to spawned CLI stderr.
    env: { MATRIX_NO_TELEMETRY: "1" },
    // Generates home/apps/_shared/office-engine (git-ignored) for the office app suites.
    globalSetup: ["tests/helpers/office-engine-global-setup.ts"],
    globals: true,
    setupFiles: ["tests/setup/flush-jsdom-timers.ts"],
    server: {
      deps: { inline: ["@testing-library/jest-dom"] },
    },
    // CI runners are sometimes slow under load; tests that rely on async
    // waitFor polling can exceed the 5s vitest default.
    testTimeout: 20_000,
    // DB-provisioning hooks (createTestPlatformDb and friends) are the
    // slowest step and the dominant full-suite flake under disk/IO pressure:
    // rotating "Hook timed out in 20000ms" failures across platform suites on
    // loaded agent machines while every victim passes in isolation. Hooks are
    // setup, not assertions — a generous ceiling only delays the report for
    // genuinely broken hooks (timeouts must cover observed runtime with margin).
    hookTimeout: 60_000,
    // PGlite-backed suites are memory- and CPU-heavy during database startup.
    // Keep file-level parallelism bounded so full-suite runs do not starve
    // KyselyPGlite.create() hooks under shared CI or agent-machine load.
    maxWorkers: testWorkers(),
    sequence: { sequencer: DurationSequencer },
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    // tests/e2e is owned by vitest.e2e.config.ts (bun run test:e2e); the
    // desktop suites there launch Electron, which fails on headless unit
    // runners when the unit glob accidentally collects them.
    exclude: ["tests/**/*.integration.ts", "tests/e2e/**", "node_modules", "dist", ".next",
      // The funded PostgreSQL lane runs every assertion in these suites via remaining-postgres.mjs.
      ...(!process.env.MATRIX_TEST_POSTGRES_URL ? postgresOnlyFiles : []),
      // Mandatory Collaboration PostgreSQL lane owns the archive-delete lock race.
      ...(!process.env.MATRIX_TEST_POSTGRES_URL ? ["tests/gateway/chat-archive-delete-postgres.test.ts"] : []),
      ...(!process.env.MATRIX_TEST_POSTGRES_URL ? ["tests/gateway/ws5/*-postgres.test.ts"] : []),
      // These real-driver suites run in the mandatory disposable PostgreSQL lane.
      // A WASM fallback cannot qualify row/advisory locks or transaction draining.
      ...(!process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL ? [
        "tests/gateway/google-data/provenance/**",
        "tests/gateway/google-broker-collection-startup.test.ts",
      ] : []),
    ],
    coverage: {
      provider: "v8",
      include: [
        "packages/kernel/src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "packages/gateway/src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "packages/platform/src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "packages/hostd/src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "desktop/src/renderer/src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
      ],
      exclude: [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.integration.ts",
        "**/*.d.ts",
        "**/*.d.mts",
        "**/*.d.cts",
        "desktop/src/renderer/src/main.tsx",
      ],
      thresholds: {
        statements: 99,
        branches: 95,
        functions: 99,
        lines: 99,
      },
    },
  },
});
