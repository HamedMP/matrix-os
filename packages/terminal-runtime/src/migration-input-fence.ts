const MAX_HELD_BYTES = 64 * 1024;
type Write = (data: Uint8Array) => Promise<void>;

export class MigrationInputFence {
  private readonly deadline = performance.now() + 2_000;
  private bytes = 0;
  private committing = false;
  private readonly controller = new AbortController();
  private readonly release: (writer?: Write) => void;
  private readonly destination: Promise<Write | undefined>;
  private readonly timer: NodeJS.Timeout;

  constructor(readonly key: string) {
    const { promise, resolve } = Promise.withResolvers<Write | undefined>();
    this.destination = promise;
    this.release = resolve;
    this.timer = setTimeout(() => this.abort(), 2_000).unref();
  }

  get signal(): AbortSignal { return this.controller.signal; }

  hold(bytes: number, original: Write, useReplacement: boolean): Write {
    this.bytes += bytes;
    if (this.bytes > MAX_HELD_BYTES && !this.committing) this.abort();
    return async (data) => {
      const replacement = await this.destination;
      await (useReplacement && replacement ? replacement : original)(data);
    };
  }

  commit(): void {
    if (performance.now() >= this.deadline) this.abort();
    this.signal.throwIfAborted();
    this.committing = true;
    clearTimeout(this.timer);
  }

  finish(writer?: Write): void {
    clearTimeout(this.timer);
    this.release(writer);
  }

  private abort(): void {
    this.controller.abort();
    this.finish();
  }
}
