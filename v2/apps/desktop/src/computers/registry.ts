import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { RemoteComputerList, type ComputerId, type RemoteComputer, type UpdateRemoteComputer } from "@mos/contracts";

export type Registry = Awaited<ReturnType<typeof openRegistry>>;

const maxComputers = 32;

export const openRegistry = async (file: string, onChange: (list: readonly RemoteComputer[]) => void) => {
  const load = async (): Promise<RemoteComputer[]> => {
    try {
      const parsed = RemoteComputerList.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (parsed.success) return parsed.data;
      console.error("computers: ignoring an unreadable computers.json");
      return [];
    } catch (error) {
      if (error instanceof SyntaxError) return [];
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
  };

  let list = await load();
  let writing = Promise.resolve();

  const save = (next: RemoteComputer[]) => {
    list = next;
    onChange(list);
    const body = `${JSON.stringify(next, null, 2)}\n`;
    writing = writing.then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, body, { mode: 0o600 });
      await rename(temp, file);
    });
    return writing;
  };

  return {
    list: () => list,
    add: async (computer: RemoteComputer) => {
      const others = list.filter((entry) => entry.id !== computer.id && entry.host !== computer.host);
      if (others.length >= maxComputers) throw new Error("too many computers");
      const existing = list.find((entry) => entry.id === computer.id);
      await save([...others, existing ? { ...computer, name: existing.name, ...pick(existing) } : computer]);
    },
    update: async (change: UpdateRemoteComputer) => {
      if (!list.some((entry) => entry.id === change.id)) return false;
      await save(list.map((entry) => (entry.id === change.id ? { ...entry, ...defined(change) } : entry)));
      return true;
    },
    remove: async (id: ComputerId) => {
      if (!list.some((entry) => entry.id === id)) return false;
      await save(list.filter((entry) => entry.id !== id));
      return true;
    },
  };
};

const pick = (entry: RemoteComputer) => ({
  ...(entry.icon ? { icon: entry.icon } : {}),
  ...(entry.color ? { color: entry.color } : {}),
});

const defined = (change: UpdateRemoteComputer) => ({
  ...(change.name === undefined ? {} : { name: change.name }),
  ...(change.icon === undefined ? {} : { icon: change.icon }),
  ...(change.color === undefined ? {} : { color: change.color }),
});
