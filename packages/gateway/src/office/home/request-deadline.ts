import type { OfficeDeadline } from "../deadline.js";
import { OfficeHomeError } from "./errors.js";

export async function withinOfficeHomeDeadline<T>(deadline: OfficeDeadline, work: () => Promise<T>): Promise<T> {
  const remaining = deadline.remainingMs();
  if (remaining <= 0) throw new OfficeHomeError("unavailable");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new OfficeHomeError("unavailable")), Math.ceil(remaining));
    });
    return await Promise.race([work(), expired]);
  } finally {
    clearTimeout(timer);
  }
}
