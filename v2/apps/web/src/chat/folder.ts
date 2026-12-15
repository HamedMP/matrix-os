import type { WorldSnapshot } from "@mos/client";
import { FolderPath, type ComputerId, type ProjectId, type SpaceId } from "@mos/contracts";

export type ChatFolder = {
  readonly computerId: ComputerId;
  readonly path: FolderPath | null;
  readonly label: string;
  readonly title: string;
};

type Place = {
  readonly computerId: ComputerId;
  readonly projectId: ProjectId | null;
  readonly spaceId: SpaceId | null;
  readonly checkout?: { path: FolderPath; branch: string | null } | null | undefined;
};

const home = (computerId: ComputerId): ChatFolder => ({
  computerId,
  path: null,
  label: "Home folder",
  title: "Runs in your home folder on the selected computer",
});

const valid = (path: string) => {
  const parsed = FolderPath.safeParse(path);
  return parsed.success ? parsed.data : null;
};

const trimmed = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

const samePath = (planned: string, actual: string) => {
  const a = trimmed(planned);
  const b = trimmed(actual);
  return a === b || (a.startsWith("~/") && b.endsWith(a.slice(1)));
};

export const folderForPlace = (world: WorldSnapshot, place: Place): ChatFolder => {
  if (place.checkout) {
    const { path, branch } = place.checkout;
    return { computerId: place.computerId, path, label: "Checkout · " + (branch ?? path), title: "Runs in " + path };
  }
  const project = world.projects.find((candidate) => candidate.id === place.projectId);
  const location = project?.locations.find((candidate) => candidate.computerId === place.computerId);
  const projectPath = location ? valid(location.path) : null;
  if (location && projectPath) {
    return {
      computerId: place.computerId,
      path: projectPath,
      label: location.branch ? `Project root · ${location.branch}` : "Project root",
      title: `Runs in ${location.path}`,
    };
  }
  const space = world.spaces.find((candidate) => candidate.id === place.spaceId);
  const start = space?.startIn?.computerId === place.computerId ? space.startIn : null;
  const spacePath = start ? valid(start.path) : null;
  if (start && spacePath)
    return { computerId: place.computerId, path: spacePath, label: "Space folder", title: `Runs in ${start.path}` };
  return home(place.computerId);
};

export const folderOfSession = (world: WorldSnapshot, place: Place, cwd: string | null): ChatFolder => {
  if (cwd === null) return home(place.computerId);
  const planned = folderForPlace(world, place);
  if (planned.path && samePath(planned.path, cwd)) return { ...planned, path: valid(cwd) };
  const name = trimmed(cwd).split("/").at(-1) || cwd;
  return { computerId: place.computerId, path: valid(cwd), label: name, title: `Runs in ${cwd}` };
};
