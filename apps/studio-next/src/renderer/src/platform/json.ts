/**
 * Reply bodies that may not be JSON (a plain 404 page, an empty 502 from the door). A body that isn't JSON
 * reads as null; any other failure (a deadline while the body streams) is logged by name and also reads as
 * null, so callers fall through to their own "unavailable" path. Server text never reaches the log.
 */
export async function jsonOrNull(response: { json(): Promise<unknown> }, scope: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) console.warn(`[${scope}] reply body unreadable`, error instanceof Error ? error.name : typeof error);
    return null;
  }
}

/**
 * A fallback for one optional part of a page: logs why the part is missing (error name only) and returns
 * `fallback`, so one unreachable list doesn't fail the whole page.
 */
export function orFallback<T>(scope: string, fallback: T): (error: unknown) => T {
  return (error: unknown) => {
    console.warn(`[${scope}] unavailable`, error instanceof Error ? error.name : typeof error);
    return fallback;
  };
}
