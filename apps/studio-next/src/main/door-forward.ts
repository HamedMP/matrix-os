/**
 * One studio:// request forwarded to the door. The deadline covers only the wait for the door's answer:
 * an `AbortSignal.timeout` on the whole fetch would also cut the body, which ends every event stream
 * (`/api/chats/events`, `themes.events`, terminal facts) at the deadline in packaged builds.
 */
export async function forwardToDoor(
  fetchFn: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit,
  answerTimeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("The door did not answer in time", "TimeoutError")), answerTimeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
