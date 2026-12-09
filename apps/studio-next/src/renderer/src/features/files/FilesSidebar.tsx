import type { FileTag } from "@matrix-os/contracts/files-api";
import { Building2, Cloud, Download, Folder, History, House, Laptop, Server, Trash2, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Dot, NavRow, Overline, type Glyph } from "@matrix-os/studio-ui";
import type { StudioComputer } from "@/platform/computers";
import { filesApi } from "./api";
import { encodeLocation, TAG_COLOR, TAG_LABEL, type FilesLocation } from "./locations";

export const COMPUTER_GLYPH: Record<StudioComputer["kind"], Glyph> = { cloud: Cloud, "this-mac": Laptop, ssh: Server, "offline-laptop": Laptop };

interface Favorite { label: string; path: string; icon: Glyph }

/** Home, up to three projects and Downloads (when the computer has one). Read once per tab. */
function useFavorites(reload: number): Favorite[] {
  const [favorites, setFavorites] = useState<Favorite[]>([{ label: "Home", path: "", icon: House }]);
  useEffect(() => {
    let live = true;
    Promise.allSettled([filesApi.projects(), filesApi.list("")]).then(([projects, root]) => {
      if (!live) return;
      const list: Favorite[] = [{ label: "Home", path: "", icon: House }];
      if (projects.status === "fulfilled") {
        for (const project of projects.value.projects.slice(0, 3)) list.push({ label: project.name, path: project.path ?? `projects/${project.slug ?? project.name}`, icon: Folder });
      }
      if (root.status === "fulfilled" && root.value.entries.some((entry) => entry.name === "Downloads" && entry.type === "directory")) {
        list.push({ label: "Downloads", path: "Downloads", icon: Download });
      }
      setFavorites(list);
    });
    return () => { live = false; };
  }, [reload]);
  return favorites;
}

function useUsedTags(reload: number): FileTag[] {
  const [tags, setTags] = useState<FileTag[]>([]);
  useEffect(() => {
    let live = true;
    const order: FileTag[] = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];
    Promise.all(order.map((tag) => filesApi.tags({ tag }).then((result) => (result.tags.length ? tag : null), () => null))).then((found) => {
      if (live) setTags(found.filter((tag): tag is FileTag => tag !== null));
    });
    return () => { live = false; };
  }, [reload]);
  return tags;
}

const HEALTH_TONE = { online: "done", reconnecting: "needs-you", offline: "idle" } as const;

/** Files sidebar (36.1 `Files sidebar`, 220px on chrome): Favorites, Recent, Computers, Shared, Tags, Trash. */
export function FilesSidebar({ location, computers, localSlot, onGo, reload }: {
  location: FilesLocation;
  computers: readonly StudioComputer[];
  localSlot: string;
  onGo(location: FilesLocation): void;
  reload: number;
}) {
  const favorites = useFavorites(reload);
  const tags = useUsedTags(reload);
  const current = encodeLocation(location);
  const isFolder = (path: string) => location.kind === "folder" && location.path === path;
  const section = "mt-0.5 px-0 pt-0.5";
  return (
    <nav aria-label="Files places" className="flex h-full w-[220px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border-default bg-surface-chrome px-2 py-2.5">
      <Overline className={section}>Favorites</Overline>
      {favorites.map((favorite) => (
        <NavRow key={favorite.path || "home"} label={favorite.label} icon={favorite.icon} selected={isFolder(favorite.path) && favorite.path !== ""} onClick={() => onGo({ kind: "folder", path: favorite.path })} />
      ))}
      <Overline className={section}>Recent</Overline>
      <NavRow label="Recent files" icon={History} selected={current === "recent"} onClick={() => onGo({ kind: "recent" })} />
      <Overline className={section}>Computers</Overline>
      {computers.map((computer) => {
        const local = computer.slot === localSlot;
        const selected = local ? location.kind === "folder" && !favorites.some((favorite) => favorite.path !== "" && isFolder(favorite.path)) : current === `computer:${computer.slot}`;
        return (
          <NavRow
            key={computer.slot}
            label={computer.label}
            icon={COMPUTER_GLYPH[computer.kind]}
            selected={selected}
            trail={<Dot tone={HEALTH_TONE[computer.health]} ring={computer.health === "offline"} />}
            onClick={() => onGo(local ? { kind: "folder", path: "" } : { kind: "computer", slot: computer.slot })}
          />
        );
      })}
      <Overline className={section}>Shared</Overline>
      <NavRow label="Org drive" icon={Building2} selected={current === "shared:org"} onClick={() => onGo({ kind: "shared", id: "org" })} />
      <NavRow label="Shared with me" icon={Users} selected={current === "shared:with-me"} onClick={() => onGo({ kind: "shared", id: "with-me" })} />
      <Overline className={section}>Tags</Overline>
      {tags.map((tag) => (
        <NavRow
          key={tag}
          label={TAG_LABEL[tag]}
          lead={<span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: TAG_COLOR[tag] }} />}
          selected={current === `tag:${tag}`}
          onClick={() => onGo({ kind: "tag", tag })}
        />
      ))}
      <NavRow label="Trash" icon={Trash2} selected={current === "trash"} onClick={() => onGo({ kind: "trash" })} />
    </nav>
  );
}
