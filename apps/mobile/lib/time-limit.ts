/** Thrown by `withTimeLimit` for work that did not finish in time. */
export class TimeLimitError extends Error {
  override name = "TimeLimitError";
}

/**
 * `work`'s result, or a `TimeLimitError` once `ms` have passed without one.
 * For work that cannot be cancelled and has no limit of its own, such as
 * Clerk's `getToken`; a late result is dropped.
 */
export function withTimeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeLimitError(`No answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
