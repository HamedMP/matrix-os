"use client";

/**
 * The blackboard as the third Web OS view (spec 2797). Rendered by ShellHome in
 * place of Desktop while the mode is "blackboard" and the gateway gate is open.
 * Draws the owner's board under the host layer: the empty board for a new
 * owner, otherwise the home view. Compose turns, `compose.ask` questions and
 * trust prompts are wired by the compose client (C3); until then the composer
 * says plainly that it cannot change the board yet.
 */
import { useState } from "react";
import { BlockThemeProvider } from "@matrix-os/blocks";
import type { ComposerSettings } from "@matrix-os/contracts/blackboard";
import { ShellNotificationCard } from "@/components/ShellNotificationCard";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { ShellNotificationStack } from "@/components/ShellNotificationStack";
import { BoardView } from "./host/BoardView";
import { HostLayer } from "./host/HostLayer";
import { BLACKBOARD_CSS, BLACKBOARD_STYLE_ID } from "./host/styles";
import type { ComposerModel, ComposerPhase } from "./host/types";
import { useBoard, useBoardWidth } from "./host/useBoard";

const DEFAULT_THEME = { preset: "night" } as const;
const DEFAULT_COMPOSER: ComposerSettings = { rest: "center", voice: "tap", model: "auto" };
const IDLE: ComposerPhase = { kind: "idle" };
const NOT_CONNECTED: ComposerPhase = { kind: "error", message: "Matrix can't change the board yet. Talking to it arrives in a coming update." };
const LOAD_FAILED = "Matrix could not load your board. Try again in a moment.";

export function BlackboardSurface({ gatewayUrl }: { gatewayUrl: string }) {
  const board = useBoard(gatewayUrl);
  const width = useBoardWidth();
  const [phase, setPhase] = useState<ComposerPhase>(IDLE);
  const [model, setModel] = useState<ComposerModel>("auto");
  const empty = board.view === null;

  return (
    <BlockThemeProvider theme={board.space?.theme ?? DEFAULT_THEME}>
      <style href={BLACKBOARD_STYLE_ID} precedence="medium">{BLACKBOARD_CSS}</style>
      <main aria-label="Blackboard" className="absolute inset-0" aria-busy={!board.loaded && !board.failed}>
        <HostLayer
          settings={board.space?.composer ?? DEFAULT_COMPOSER}
          empty={empty}
          views={board.view ? <BoardView view={board.view} results={board.results} width={width} /> : null}
          phase={phase}
          model={model}
          onModelChange={setModel}
          onSubmit={() => setPhase(NOT_CONNECTED)}
        />
      </main>
      {/* Desktop is not mounted here, so the blackboard hosts the shared notification stack. */}
      <ShellNotificationStack>{null}</ShellNotificationStack>
      {board.failed ? (
        <ShellNotificationPortal>
          <ShellNotificationCard role="alert" className="bb-toast" data-tone="error">{LOAD_FAILED}</ShellNotificationCard>
        </ShellNotificationPortal>
      ) : null}
    </BlockThemeProvider>
  );
}
