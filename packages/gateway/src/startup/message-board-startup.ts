/**
 * Starts the owner message board (spec 2700) on its own: a failure leaves the
 * board off and is logged with its real reason server-side, while the rest of
 * the owner database keeps running. Clients only ever see `board_unavailable`.
 */
export async function startOwnerMessageBoard<T>(start: () => Promise<T>): Promise<T | null> {
  try {
    return await start();
  } catch (error: unknown) {
    console.error("[message-board] startup failed; the board stays unavailable until the gateway restarts:", describeStartupError(error));
    return null;
  }
}

function describeStartupError(error: unknown): string {
  if (!(error instanceof Error)) return "UnknownError";
  const raw = (error as unknown as { code?: unknown }).code;
  const code = typeof raw === "string" ? ` (${raw})` : "";
  return `${error.name}${code}: ${error.message}`.slice(0, 500);
}
