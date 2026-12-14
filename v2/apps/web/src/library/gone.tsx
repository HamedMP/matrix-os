import { Button } from "@mos/ui/components/button";
import { Link } from "@tanstack/react-router";
import { FolderX } from "lucide-react";

import { EmptyState } from "./empty-state";

export const Gone = ({ noun, to }: { readonly noun: "project" | "Space"; readonly to: "/projects" | "/spaces" }) => (
  <EmptyState
    icon={<FolderX />}
    title={`This ${noun} is gone`}
    body={`It was deleted. If you deleted it just now, you can undo that from the ${noun === "project" ? "Projects" : "Spaces"} list.`}
    action={
      <Button variant="primary" size="md" nativeButton={false} render={<Link to={to} />}>
        {noun === "project" ? "All projects" : "All Spaces"}
      </Button>
    }
  />
);
