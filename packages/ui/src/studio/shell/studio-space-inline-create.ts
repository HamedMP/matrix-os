import { StudioSpaceCreateInputSchema, type StudioSpace, type StudioSpaceCreateInput } from "@matrix-os/contracts/studio";
import type { InlineCreateMode } from "./inline-create.js";
import type { SpacePageCreateAction, SpacePageCreateActions } from "./StudioSpacePage.js";
import type { StudioSpacesController } from "./studio-spaces.js";

type SpaceScope = Pick<StudioSpaceCreateInput, "placement" | "linkedProject">;
type SpaceCreator = Pick<StudioSpacesController, "captureAuthority" | "create">;
export type StudioSpaceLinkedFolder = NonNullable<StudioSpace["linkedProject"]>["folder"];
const INVALID_NAME = "Enter a space name of up to 120 characters.";
const UNAVAILABLE = "Couldn't create the space. Try again.";

/** One editor, one owner binding, and one request identity for a retry of the same input. */
export function createStudioSpaceInlineMode({ controller, scope, isScopeCurrent, onCreated }: {
  controller: SpaceCreator;
  scope?: SpaceScope;
  isScopeCurrent?: () => boolean;
  onCreated(space: StudioSpace): void;
}): InlineCreateMode {
  const authority = controller.captureAuthority();
  let attempt: { name: string; requestId: string } | undefined;
  const current = (signal: AbortSignal) => !signal.aborted && authority !== null && controller.captureAuthority() === authority && (isScopeCurrent?.() ?? true);
  return {
    id: "space",
    label: "Space",
    placeholder: () => "space name",
    busyLabel: "Creating…",
    validate: (value) => StudioSpaceCreateInputSchema.shape.name.safeParse(value).success ? null : INVALID_NAME,
    async submit(value, _place, signal) {
      if (!current(signal)) return { ok: false, error: UNAVAILABLE };
      const name = StudioSpaceCreateInputSchema.shape.name.safeParse(value);
      if (!name.success) return { ok: false, error: INVALID_NAME };
      if (attempt?.name !== name.data) attempt = { name: name.data, requestId: crypto.randomUUID() };
      const input = StudioSpaceCreateInputSchema.safeParse({ ...scope, ...attempt });
      if (!input.success) return { ok: false, error: UNAVAILABLE };
      try {
        const space = await controller.create(input.data, { signal, canDispatch: () => current(signal) });
        if (!current(signal)) return { ok: false, error: UNAVAILABLE };
        onCreated(space);
        attempt = undefined;
        return { ok: true };
      } catch (error: unknown) {
        if (current(signal)) console.warn("[studio] inline Space create failed:", error instanceof Error ? error.name : "UnknownError");
        return { ok: false, error: UNAVAILABLE };
      }
    },
  };
}

/** A writable 97.3 scope comes from the persisted record. The host resolves its exact Files/project transport. */
export function createStudioSpacePageInlineActions({ controller, authorityKey, folderAction, onCreated }: {
  controller: SpaceCreator & Pick<StudioSpacesController, "getSnapshot">;
  authorityKey: string;
  folderAction(folder: StudioSpaceLinkedFolder, isScopeCurrent: () => boolean): SpacePageCreateAction | undefined;
  onCreated(space: StudioSpace): void;
}): (spaceId: string) => SpacePageCreateActions {
  const authority = controller.captureAuthority();
  return (spaceId) => {
    const snapshot = controller.getSnapshot();
    if (!authority || controller.captureAuthority() !== authority || snapshot.status !== "ready") return {};
    const space = snapshot.spaces.find(({ id }) => spaceId === `user:${id}`);
    if (!space) return {};
    const isScopeCurrent = () => {
      const current = controller.getSnapshot();
      return controller.captureAuthority() === authority && current.status === "ready"
        && current.spaces.some((record) => record.id === space.id && record.revision === space.revision);
    };
    const folder = space.linkedProject ? folderAction(space.linkedProject.folder, isScopeCurrent) : undefined;
    return {
      space: {
        bindingKey: JSON.stringify([authorityKey, space.id, space.revision]),
        place: { computerId: "local", parentFolder: "" },
        computerLabel: "your workspace",
        mode: createStudioSpaceInlineMode({ controller, scope: { placement: space.placement, linkedProject: space.linkedProject }, isScopeCurrent, onCreated }),
      },
      ...(folder ? { folder } : {}),
    };
  };
}
