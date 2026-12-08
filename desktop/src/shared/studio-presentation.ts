// Host → native app theme transport (Studio v2 D41). The renderer sends the
// painted Matrix palette (and, inside Studio, the Studio mode) for one embed;
// main validates and forwards it to the app view; the app preload validates
// again, paints the document root, and dispatches the Web `os:theme-update`
// message. The app preload is one sandboxed bundle, so this module depends on
// zod only.
import { z } from "zod/v4";

/** Main → app preload event carrying one validated presentation. */
export const STUDIO_PRESENTATION_EVENT = "embed:studio-presentation";
export const MAX_PRESENTATION_VARIABLES = 64;
export const MAX_PRESENTATION_VALUE_LENGTH = 200;

const VARIABLE_NAME = /^--matrix-[a-z0-9-]{1,48}$/;
// Values may hold colors, lengths and font stacks. Anything that can end the
// declaration, open markup, escape characters or fetch a resource is refused.
// eslint-disable-next-line no-control-regex
const UNSAFE_VALUE = /[;{}<>\\\u0000-\u001f\u007f]|\b(?:url|expression|image|image-set|cross-fade|element|paint|src)\s*\(/i;

export function isSafePresentationValue(value: string): boolean {
  return value.length > 0 && value.length <= MAX_PRESENTATION_VALUE_LENGTH && !UNSAFE_VALUE.test(value);
}

export function isPresentationVariableName(name: string): boolean {
  return VARIABLE_NAME.test(name);
}

export const StudioThemeSchema = z.enum(["light", "dark"]);
export type StudioTheme = z.infer<typeof StudioThemeSchema>;

const PresentationVariablesSchema = z
  .record(z.string().regex(VARIABLE_NAME), z.string().refine(isSafePresentationValue))
  .refine((variables) => Object.keys(variables).length <= MAX_PRESENTATION_VARIABLES, "too many variables");

export const StudioPresentationSchema = z.strictObject({
  /** The Studio mode while the embed shows inside Studio; null on any other surface. */
  studio: z.strictObject({ theme: StudioThemeSchema }).nullable(),
  variables: PresentationVariablesSchema,
});
export type StudioPresentation = z.infer<typeof StudioPresentationSchema>;

export const EMBED_PRESENTATION_INVOKE = {
  "embed:set-presentation": {
    request: z.strictObject({ embedId: z.string().min(1).max(64), presentation: StudioPresentationSchema }),
    response: z.strictObject({ ok: z.boolean() }),
  },
} as const;

export function sanitizeStudioPresentation(input: unknown): StudioPresentation | null {
  const parsed = StudioPresentationSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** The Web app contract (`shell/src/lib/os-bridge.ts`): null clears the Studio markers. */
export function studioPresentationMessage(presentation: StudioPresentation) {
  return {
    type: "os:theme-update" as const,
    payload: { ...presentation.variables },
    studio: presentation.studio ? { theme: presentation.studio.theme } : null,
  };
}

export interface PresentationRoot {
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): string };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/**
 * Paints a validated presentation on the app's document root. `previous` is the
 * set this function returned last time, so host variables dropped from the new
 * palette are removed while the app's own inline properties are left alone.
 */
export function applyStudioPresentation(
  root: PresentationRoot,
  presentation: StudioPresentation,
  previous: ReadonlySet<string> = new Set(),
): Set<string> {
  const applied = new Set(Object.keys(presentation.variables));
  for (const name of previous) if (!applied.has(name)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(presentation.variables)) root.style.setProperty(name, value);
  if (presentation.studio) {
    root.setAttribute("data-studio-v2", "");
    root.setAttribute("data-studio-theme", presentation.studio.theme);
  } else {
    root.removeAttribute("data-studio-v2");
    root.removeAttribute("data-studio-theme");
  }
  return applied;
}

interface PresentationDocument {
  readonly documentElement: PresentationRoot | null;
  addEventListener(type: "readystatechange", listener: () => void): void;
  removeEventListener(type: "readystatechange", listener: () => void): void;
}

/** The preload's global scope (its `window`); read lazily on each message. */
interface PresentationScope {
  readonly document?: PresentationDocument;
  postMessage(message: unknown, targetOrigin: string): void;
  readonly location: { readonly origin: string };
}

/**
 * The app preload's listener for `STUDIO_PRESENTATION_EVENT`. Re-validates the
 * payload, keeps only the latest one until the document root exists, then
 * paints it and posts `os:theme-update` to the page's own origin.
 */
export function createStudioPresentationReceiver(win: PresentationScope) {
  let pending: StudioPresentation | null = null;
  let owned: Set<string> = new Set();
  let waiting = false;

  const flush = (): boolean => {
    const root = win.document?.documentElement;
    if (!root) return false;
    const presentation = pending;
    pending = null;
    if (!presentation) return true;
    owned = applyStudioPresentation(root, presentation, owned);
    try {
      win.postMessage(studioPresentationMessage(presentation), win.location.origin);
    } catch (error: unknown) {
      console.warn("[studio-presentation] theme update not delivered:", error instanceof Error ? error.name : "UnknownError");
    }
    return true;
  };
  const onReadyStateChange = () => {
    if (!flush()) return;
    waiting = false;
    win.document?.removeEventListener("readystatechange", onReadyStateChange);
  };

  return (_event: unknown, payload: unknown): void => {
    const presentation = sanitizeStudioPresentation(payload);
    if (!presentation) {
      console.warn("[studio-presentation] rejected invalid presentation");
      return;
    }
    pending = presentation;
    if (flush() || waiting || !win.document) return;
    waiting = true;
    win.document.addEventListener("readystatechange", onReadyStateChange);
  };
}
