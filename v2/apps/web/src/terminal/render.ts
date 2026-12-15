import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

let accelerated: boolean | undefined;
const hardwareWebgl = () => {
  const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  if (!gl) return false;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer: unknown = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return typeof renderer !== "string" || !/swiftshader|llvmpipe|softpipe|software rasterizer/i.test(renderer);
};

export const enableAcceleration = (terminal: Terminal) => {
  try {
    accelerated ??= hardwareWebgl();
    if (!accelerated) return;
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    terminal.loadAddon(webgl);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    console.warn("terminal: WebGL unavailable, using the DOM renderer");
  }
};

export const followTitle = (terminal: Terminal, notify: (title: string) => void) => {
  let last: string | undefined;
  let next = "";
  let timer = 0;
  const subscription = terminal.onTitleChange((title) => {
    next = title.replace(/^[\u2800-\u28ff✢✳✶✻✽·•\s]+/u, "").slice(0, 120);
    if (timer || next === last) return;
    timer = window.setTimeout(() => {
      timer = 0;
      if (next === last) return;
      last = next;
      notify(next);
    }, 200);
  });
  return {
    dispose: () => {
      window.clearTimeout(timer);
      subscription.dispose();
    },
  };
};

// xterm 6 queues dirty rows on rAF even for the first echo. Flush just that
// pending frame when available. Other versions keep their normal scheduler.
const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object" ? Reflect.get(value, key) : undefined;

export const echoFrames = (term: Terminal) => {
  let until = 0;
  const key = term.onKey(() => {
    until = performance.now() + 40;
  });
  const parsed = term.onWriteParsed(() => {
    if (!until) return;
    const echo = performance.now() <= until;
    until = 0;
    if (!echo || term.modes.synchronizedOutputMode || !term.element?.isConnected) return;
    const service = field(field(term, "_core"), "_renderService");
    const queue = field(service, "_renderDebouncer");
    const frame = field(queue, "_animationFrame");
    const flush = field(queue, "_innerRefresh");
    if (typeof frame !== "number" || typeof flush !== "function") return;
    cancelAnimationFrame(frame);
    Reflect.apply(flush, queue, []);
  });
  return {
    dispose() {
      key.dispose();
      parsed.dispose();
    },
  };
};

export const initialHistory = 4096;
export const historyLimit = 200_000;

// Each terminal allocates its whole row index up front, even while empty.
export const terminalWriter = (term: Terminal) => {
  let queued = 0;
  return (data: Uint8Array, done: () => void) => {
    queued += data.length;
    const capacity = term.options.scrollback ?? 0;
    if (capacity < historyLimit) {
      const need = term.buffer.normal.length + queued;
      if (need > capacity) term.options.scrollback = Math.min(historyLimit, Math.max(need, capacity * 2));
    }
    term.write(data, () => {
      queued -= data.length;
      done();
    });
  };
};
