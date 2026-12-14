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
