import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Ellipsis } from "lucide-react";
import { useContext } from "react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { rabbitMenuItems, type RabbitMenuActions } from "./rabbit-menu-model.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";

/** The ⋯ button; the same menu opens on right-click and ⇧F10 on the card (see RabbitCard). */
export function RabbitMenu({ rabbit, actions, open, onOpenChange }: {
  rabbit: RabbitSummary; actions: RabbitMenuActions; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const studio = useContext(RabbitStudioPresentation);
  const items = rabbitMenuItems(rabbit, actions);
  if (items.length === 0) return null;
  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="matrix-rabbit-menu-trigger" aria-label={`Actions for ${rabbit.name}`}>
          <Ellipsis aria-hidden="true" size={15} strokeWidth={1.5} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="matrix-rabbit-menu" data-rabbits-studio={studio || undefined} sideOffset={4} align="end">
          {items.map((item) => (
            <div key={item.id}>
              {item.separatorBefore ? <DropdownMenu.Separator className="matrix-rabbit-menu-separator" /> : null}
              <DropdownMenu.Item className="matrix-rabbit-menu-item" data-destructive={item.id === "retire" || undefined} onSelect={item.run}>{item.label}</DropdownMenu.Item>
            </div>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
