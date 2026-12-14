import type { IMarker, Terminal } from "@xterm/xterm";
import { graphicsOsc, graphicsStream } from "./graphics-stream";

const maxPixels = 4_194_304;
const maxBytes = maxPixels * 4;
type Options = Record<string, string>;
type Image = { source: ImageBitmap; pixels: number };
type Placement = {
  id: number;
  marker: IMarker;
  canvas: HTMLCanvasElement;
  screen: string;
  cols: number;
  rows: number;
  x: number;
};

const options = (data: string): Options =>
  Object.fromEntries(
    data
      .split(";", 1)[0]
      ?.split(",")
      .map((field) => field.split("=")) ?? [],
  );
const validSize = (w: number, h: number) =>
  Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= maxPixels;
const pngSize = (raw: Uint8Array) => {
  if (raw.length < 33) return;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(12) !== 0x49484452) return;
  return { w: view.getUint32(16), h: view.getUint32(20) };
};

const decode = async (control: Options, payload: string) => {
  if (control.t && control.t !== "d") return;
  let bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  if (control.o === "z") {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size <= maxBytes) {
      // eslint-disable-next-line no-await-in-loop -- enforce the decompressed byte limit before reading further
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      chunks.push(part.value);
    }
    if (size > maxBytes) {
      await reader.cancel();
      return;
    }
    bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
  }
  const format = Number(control.f ?? 32);
  if (format === 100) {
    const size = pngSize(bytes);
    if (!size || !validSize(size.w, size.h)) return;
    return createImageBitmap(new Blob([bytes], { type: "image/png" }));
  }
  const width = Number(control.s),
    height = Number(control.v);
  if (!validSize(width, height) || ![24, 32].includes(format) || bytes.length !== (width * height * format) / 8) return;
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (format === 32) rgba.set(bytes);
  else
    for (let i = 0, j = 0; i < bytes.length; i += 3, j += 4) {
      rgba[j] = bytes[i] ?? 0;
      rgba[j + 1] = bytes[i + 1] ?? 0;
      rgba[j + 2] = bytes[i + 2] ?? 0;
      rgba[j + 3] = 255;
    }
  return createImageBitmap(new ImageData(rgba, width, height));
};

export const terminalGraphics = (term: Terminal, reply: (data: string) => void) => {
  const images = new Map<number, Image>();
  const visible = new Set<Placement>();
  let partial: { control: Options; data: string } | undefined;
  let first: Options | undefined;
  let epoch = 0;
  let generated = -1;
  const remove = (id?: number) => {
    for (const item of visible) if (id === undefined || item.id === id) item.marker.dispose();
    for (const [key, value] of images)
      if (id === undefined || id === key) {
        value.source.close();
        images.delete(key);
      }
  };
  const reset = () => {
    epoch++;
    remove();
    partial = undefined;
    first = undefined;
    return false;
  };
  const cell = () => {
    const bounds = term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
    return {
      width: (bounds?.width || term.cols * 8) / term.cols,
      height: (bounds?.height || term.rows * 16) / term.rows,
    };
  };
  const render = () => {
    if (!visible.size) return;
    const buffer = term.buffer.active;
    const { width, height } = cell();
    for (const item of visible) {
      const y = item.marker.line - buffer.viewportY;
      Object.assign(item.canvas.style, {
        display: item.screen === buffer.type && y + item.rows > 0 && y < term.rows ? "block" : "none",
        top: y * height + "px",
        left: item.x * width + "px",
        width: item.cols * width + "px",
        height: item.rows * height + "px",
      });
    }
  };
  const place = (id: number, control: Options) => {
    const source = images.get(id)?.source;
    const screen = term.element?.querySelector(".xterm-screen");
    if (!source || !screen) return false;
    const { width, height } = cell();
    const cols = Math.min(1000, Math.max(1, Number(control.c) || Math.ceil(source.width / width)));
    const rows = Math.min(500, Math.max(1, Number(control.r) || Math.ceil(source.height / height)));
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(source, 0, 0);
    const marker = term.registerMarker(0);
    if (!marker) return false;
    let pixels = source.width * source.height;
    for (const old of visible) pixels += old.canvas.width * old.canvas.height;
    for (const old of visible) {
      if (visible.size < 32 && pixels <= maxPixels * 2) break;
      pixels -= old.canvas.width * old.canvas.height;
      old.marker.dispose();
    }
    const item = { marker, canvas, id, cols, rows, screen: term.buffer.active.type, x: term.buffer.active.cursorX };
    visible.add(item);
    marker.onDispose(() => {
      canvas.remove();
      visible.delete(item);
    });
    Object.assign(canvas.style, { position: "absolute", pointerEvents: "none", zIndex: 3 });
    screen.append(canvas);
    render();
    return true;
  };
  const handle = async (data: string) => {
    const control = options(data);
    const chunk = data.includes(";") ? data.slice(data.indexOf(";") + 1) : "";
    const transfer = partial ?? { control, data: "" };
    if (transfer.data.length + chunk.length > Math.ceil(maxBytes / 3) * 4) {
      partial = undefined;
      return true;
    }
    transfer.data += chunk;
    partial = control.m === "1" ? transfer : undefined;
    if (partial) return true;
    const opts = transfer.control;
    const id = Number(opts.i) || generated--;
    const action = opts.a ?? "t";
    if (action === "d") {
      remove(opts.d?.toLowerCase() === "i" ? id : undefined);
      return true;
    }
    const generation = epoch;
    let success = false;
    try {
      if (action === "p") success = place(id, opts);
      else if (["t", "T", "q"].includes(action)) {
        const source = await decode(opts, transfer.data);
        if (source) {
          if (epoch !== generation) {
            source.close();
            return true;
          }
          success = true;
          if (action === "q") source.close();
          else {
            remove(id);
            const size = source.width * source.height;
            let pixels = size;
            for (const image of images.values()) pixels += image.pixels;
            for (const [key, image] of images) {
              if (images.size < 32 && pixels <= maxPixels * 2) break;
              pixels -= image.pixels;
              remove(key);
            }
            images.set(id, { source, pixels: size });
            if (action === "T") success = place(id, opts);
          }
        }
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
    }
    if (
      epoch === generation &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      id <= 0xffffffff &&
      opts.q !== "2" &&
      (!success || opts.q !== "1")
    )
      reply("\x1b_Gi=" + id + ";" + (success ? "OK" : "EINVAL:invalid image") + "\x1b\\");
    return true;
  };
  const parser = term.parser.registerOscHandler(graphicsOsc, handle);
  const redraw = term.onRender(render);
  const clear = term.parser.registerCsiHandler({ final: "J" }, (params) => {
    if (params[0] === 2)
      for (const item of visible)
        if (item.screen === term.buffer.active.type && item.marker.line >= term.buffer.active.baseY)
          item.marker.dispose();
    return false;
  });
  const ris = term.parser.registerEscHandler({ final: "c" }, reset);
  return {
    connect() {
      reset();
      return graphicsStream((data) => {
        const opts = options(data);
        first ??= opts;
        if (opts.m === "1") return "";
        const command = first;
        first = undefined;
        if (!["T", "p"].includes(command.a ?? "") || command.C === "1" || (command.t && command.t !== "d")) return "";
        const size = cell();
        const source = images.get(Number(command.i))?.source;
        const rows = Number(command.r) || Math.ceil((Number(command.v) || source?.height || 0) / size.height);
        const cols = Number(command.c) || Math.ceil((Number(command.s) || source?.width || 0) / size.width);
        return (
          "\n".repeat(Math.min(term.rows, Math.max(0, rows - 1))) +
          (cols > 0 ? "\x1b[" + Math.min(term.cols, Math.floor(cols)) + "C" : "")
        );
      });
    },
    dispose() {
      reset();
      parser.dispose();
      redraw.dispose();
      clear.dispose();
      ris.dispose();
    },
  };
};
