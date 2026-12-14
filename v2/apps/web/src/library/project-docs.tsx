import { FilePath, type Project } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { ListRow } from "@mos/ui/components/list-row";
import { Link } from "@tanstack/react-router";
import { FileText, RotateCw } from "lucide-react";

import { useFileQuery, useFiles } from "../files/use-files";
import { useWorld } from "../world";
import { PanelCard, Quiet } from "./place-lists";

export const ProjectDocs = ({
  project,
  preview = false,
}: {
  readonly project: Project;
  readonly preview?: boolean;
}) => {
  const files = useFiles();
  const world = useWorld();
  const local = world.computers.find((computer) => computer.isThisComputer);
  const checkout = project.locations.find(
    (location) => location.computerId === local?.id && location.git?.kind !== "worktree",
  );
  const path = FilePath.safeParse(checkout?.path);
  const folder = files.availability === "available" && path.success ? path.data : null;
  const { result, reload } = useFileQuery(folder, () => files.list({ path: folder ?? "~" }));
  const docs = result?.ok
    ? result.value.entries.filter((entry) => entry.kind === "file" && /\.(md|mdx|markdown)$/i.test(entry.name))
    : [];
  return (
    <PanelCard title="Docs" {...(preview ? { jump: { label: "Docs", view: "docs" } } : {})}>
      {folder === null ? (
        <Quiet>Open Matrix Desktop on a computer with this project to browse its docs.</Quiet>
      ) : result === undefined ? (
        <p role="status" className="py-2 text-small text-muted-foreground">
          Loading docs…
        </p>
      ) : !result.ok ? (
        <div role="alert" className="flex items-center justify-between gap-2">
          <Quiet>Could not load docs.</Quiet>
          <Button onClick={reload}>
            <RotateCw />
            Retry
          </Button>
        </div>
      ) : docs.length === 0 ? (
        <Quiet>No Markdown documents in this project folder.</Quiet>
      ) : (
        docs
          .slice(0, preview ? 3 : undefined)
          .map((doc) => (
            <ListRow
              key={doc.path}
              icon={<FileText />}
              label={doc.name}
              render={<Link to="/file" search={{ path: doc.path }} />}
            />
          ))
      )}
    </PanelCard>
  );
};
