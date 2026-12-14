import type { FilesPort } from "@mos/client";
import { filesLimits, type ComputerId, type FileEntry, type FileResult } from "@mos/contracts";
import { Select } from "@mos/ui/components/select";
import { createContext } from "react";

import { computerIcon } from "../labels";
import { useWorld } from "../world";
import { computerOf, homePath, locatedPath, plainPath } from "./paths";

export const FilesScope = createContext<ComputerId | undefined>(undefined);

export const useFileComputer = (path: string) => {
  const world = useWorld();
  const id = computerOf(path);
  return world.computers.find((computer) => (id ? computer.id === id : computer.isThisComputer));
};

export const ComputerPicker = ({
  path,
  onOpen,
}: {
  readonly path: string;
  readonly onOpen: (path: string) => void;
}) => {
  const world = useWorld();
  const here = useFileComputer(path);
  const id = computerOf(path);
  const options = world.computers.map((computer) => ({
    label: computer.reachability === "online" ? computer.name : `${computer.name} · Offline`,
    value: computer.id,
    icon: computerIcon(computer),
  }));
  if (id && !here) options.push({ label: "Unavailable computer", value: id, icon: null });
  const value = here?.id ?? id;
  if (!value) return null;
  return (
    <div className="px-1 py-2">
      <Select
        label="Computer"
        hideLabel
        options={options}
        value={value}
        onValueChange={(next) => {
          const computer = world.computers.find((candidate) => candidate.id === next);
          if (computer) onOpen(locatedPath(computer.isThisComputer ? undefined : computer.id, homePath));
        }}
      />
    </div>
  );
};

const mapResult = async <T, U>(request: Promise<FileResult<T>>, map: (value: T) => U): Promise<FileResult<U>> => {
  const result = await request;
  return result.ok ? { ok: true, value: map(result.value) } : result;
};

const denied = { ok: false, error: "not-allowed" } as const;

export const filesOn = (files: FilesPort, computerId: ComputerId): FilesPort => {
  const entry = (item: FileEntry) => ({ ...item, path: locatedPath(computerId, item.path) });
  const target = (path: string) => ({ computerId, path: plainPath(path) });
  const onThisComputer = (path: string) => computerOf(path) === computerId;
  return {
    availability: files.availability,
    list: async ({ path, ...input }) => {
      const first = await files.list({ ...input, ...target(path) });
      if (!first.ok) return first;
      const entries = first.value.entries.map(entry);
      let cursor = first.value.nextCursor;
      const limit = input.limit ?? filesLimits.listEntries;
      for (let page = 1; cursor !== null && entries.length < limit && page < 8; page++) {
        const next = await files.list({ ...input, ...target(path), cursor, limit: limit - entries.length });
        if (!next.ok) return next;
        entries.push(...next.value.entries.map(entry));
        if (next.value.nextCursor === cursor) break;
        cursor = next.value.nextCursor;
      }
      return {
        ok: true,
        value: {
          ...first.value,
          folder: entry(first.value.folder),
          entries,
          nextCursor: cursor,
          truncated: first.value.truncated || cursor !== null,
        },
      };
    },
    stat: ({ path }) => mapResult(files.stat(target(path)), entry),
    readText: ({ path }) =>
      mapResult(files.readText(target(path)), (result) => ({ ...result, entry: entry(result.entry) })),
    writeText: ({ path, ...input }) =>
      mapResult(files.writeText({ ...input, ...target(path) }), (result) => ({
        ...result,
        entry: entry(result.entry),
      })),
    mediaUrl: ({ path }) => files.mediaUrl(target(path)),
    openWithSystem: async () => denied,
    reveal: async () => denied,
    download: ({ path }) => files.download(target(path)),
    create: ({ folder, ...input }) =>
      mapResult(files.create({ ...input, computerId, folder: plainPath(folder) }), entry),
    rename: ({ path, name }) => mapResult(files.rename({ ...target(path), name }), entry),
    duplicate: ({ path }) => mapResult(files.duplicate(target(path)), entry),
    upload: ({ folder, ...input }) =>
      mapResult(files.upload({ ...input, computerId, folder: plainPath(folder) }), entry),
    trash: async ({ paths }) =>
      paths.every(onThisComputer) ? files.trash({ computerId, paths: paths.map(plainPath) }) : denied,
    transfer: async ({ paths, folder, mode }) =>
      paths.every(onThisComputer) && onThisComputer(folder)
        ? mapResult(
            files.transfer({ computerId, paths: paths.map(plainPath), folder: plainPath(folder), mode }),
            (result) => ({ entries: result.entries.map(entry) }),
          )
        : denied,
  };
};
