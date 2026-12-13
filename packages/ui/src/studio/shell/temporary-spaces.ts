import {
  MAX_STUDIO_SPACE_MEMBERS,
  MAX_STUDIO_SPACES,
  StudioSpaceSchema,
  StudioSpaceCreateInputSchema,
  StudioSpaceUpdateInputSchema,
  StudioSpaceSetMembershipInputSchema,
  studioSpaceItemKey,
  type StudioSpace,
  type StudioSpaceMembership,
} from "@matrix-os/contracts/studio";
import type { StudioSpacesSdk } from "./studio-spaces.js";

// Explicit window-only work on older platforms. No disk, account mutations,
// implicit upload, import or fallback from an authorization failure.
export function temporarySpaces(): StudioSpacesSdk {
  const records = new Map<string, StudioSpace>();
  const members = new Map<string, StudioSpaceMembership>();
  function save(space: StudioSpace) {
    const next = StudioSpaceSchema.parse(space);
    records.set(next.id, next);
    return next;
  }
  function existing(id: string, revision: number) {
    const current = records.get(id);
    if (!current || current.revision !== revision) throw new Error("Space changed");
    return current;
  }
  function change(current: StudioSpace, patch: Partial<StudioSpace>) {
    return save({ ...current, ...patch, revision: current.revision + 1, updatedAt: new Date().toISOString() });
  }
  const unsupported = async () => {
    throw new Error("Connect to import Spaces");
  };
  return {
    async list() {
      return { spaces: [...records.values()] };
    },
    async create(raw) {
      const { requestId, ...input } = StudioSpaceCreateInputSchema.parse(raw);
      const prior = records.get(requestId);
      if (prior) return prior;
      if (records.size >= MAX_STUDIO_SPACES) throw new Error("Space limit reached");
      return save({
        id: requestId,
        revision: 1,
        placement: { kind: "all" },
        linkedProject: null,
        color: null,
        pinned: false,
        source: { kind: "created" },
        updatedAt: new Date().toISOString(),
        ...input,
      });
    },
    async update(raw) {
      const { id, baseRevision, ...patch } = StudioSpaceUpdateInputSchema.parse(raw);
      return change(existing(id, baseRevision), patch);
    },
    async delete({ id, baseRevision }) {
      existing(id, baseRevision);
      records.delete(id);
      for (const [key, value] of members) if (value.spaceId === id) members.delete(key);
      return { id };
    },
    async members({ items }) {
      const keys = items.map(studioSpaceItemKey);
      return { memberships: [...members.values()].filter((m) => keys.includes(studioSpaceItemKey(m.item))) };
    },
    async setMembership(raw) {
      const { id, baseRevision, item, present } = StudioSpaceSetMembershipInputSchema.parse(raw);
      const key = id + ":" + studioSpaceItemKey(item);
      if (!members.has(key) && members.size >= MAX_STUDIO_SPACE_MEMBERS) throw new Error("Membership limit reached");
      const space = change(existing(id, baseRevision), {});
      members.set(key, { spaceId: id, item, present });
      return space;
    },
    importLegacy: unsupported,
    mapHerdr: unsupported,
  };
}
