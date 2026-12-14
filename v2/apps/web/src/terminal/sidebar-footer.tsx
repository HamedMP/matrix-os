import { Kbd } from "@mos/ui/components/kbd";
import { SidebarRow } from "@mos/ui/components/sidebar-row";
import { useRouter } from "@tanstack/react-router";
import { SquareTerminal } from "lucide-react";

import { useWorld } from "../world";
import { runNewTerminal } from "./keys";

export const NewTerminalRow = () => {
  const router = useRouter();
  const world = useWorld();
  return (
    <SidebarRow
      icon={<SquareTerminal />}
      label="New terminal"
      meta={<Kbd>⌘T</Kbd>}
      onClick={() => runNewTerminal(router, world)}
    />
  );
};
