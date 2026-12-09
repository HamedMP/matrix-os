/** Retry transient snapshot failures after an SSE cursor has already advanced. */
export function themeEventRefresh(read: () => Promise<void>) {
  const delays = [250, 1000, 4000];
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    generation++;
    clearTimeout(timer);
  }
  function reload() {
    cancel();
    const origin = generation;
    async function attempt(index: number) {
      try {
        await read();
      } catch (error) {
        if (generation !== origin) return;
        const delay = delays[index];
        if (delay === undefined) {
          console.warn('[appearance] theme snapshot unavailable:', error instanceof Error ? error.name : typeof error);
          return;
        }
        timer = setTimeout(() => { void attempt(index + 1); }, delay);
      }
    }
    void attempt(0);
  }
  return { reload, cancel };
}
