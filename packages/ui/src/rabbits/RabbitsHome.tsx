import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitGallery } from "./RabbitGallery.js";
import { RabbitSidebar } from "./RabbitSidebar.js";
import { useRabbits, type RabbitComputerSource } from "./use-rabbits.js";

/**
 * The Rabbits surface: sidebar pane plus gallery. Until WS-3's
 * `registerSidebarPane` lands, the pane renders inside the tab.
 */
export function RabbitsHome({ computers, onOpen, onNewRabbit }: {
  /** Memoized by the host; one entry per signed-in Matrix computer. */
  computers: readonly RabbitComputerSource[];
  onOpen?: (rabbit: RabbitSummary) => void;
  onNewRabbit?: () => void;
}) {
  const { slices, rabbits, refresh } = useRabbits(computers);
  return (
    <div className="matrix-rabbits-host">
      <div className="matrix-rabbits-home">
        <RabbitSidebar rabbits={rabbits} onOpen={onOpen} onNewRabbit={onNewRabbit} />
        <RabbitGallery slices={slices} rabbits={rabbits} onRetry={refresh} onOpen={onOpen} onNewRabbit={onNewRabbit} />
      </div>
    </div>
  );
}
