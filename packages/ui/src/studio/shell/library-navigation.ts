export const modifiers = ["Meta", "Alt", "Meta+Ctrl", "Ctrl"] as const;
export type Modifier = (typeof modifiers)[number];
export type Row = "top" | "left" | "computer" | "space";
export type Bindings = Record<Row | "directory", Modifier>;
export const defaults: Bindings = { top: "Meta", left: "Alt", computer: "Meta+Ctrl", space: "Ctrl", directory: "Alt" };

export function changeBinding(keys: Bindings, row: keyof Bindings, next: Modifier): Bindings {
  const result = { ...keys, [row]: next };
  if (row !== "directory") {
    const collision = (Object.keys(keys) as (keyof Bindings)[]).find((k) => k !== "directory" && keys[k] === next);
    if (collision) result[collision] = keys[row];
  }
  return result;
}

export function modifier(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">) {
  return [e.metaKey && "Meta", e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean).join("+");
}

export type Intent = { target: keyof Bindings | "view" | "history" | "overview"; key: string };
export function interpret(keys: Bindings, mod: string, code: string, typing: boolean): Intent | null {
  const key = code.replace(/^(Digit|Numpad|Key)/, "");
  if (mod === "Meta+Alt" && /^[1-4]$/.test(key)) return { target: "view", key };
  if (mod === "Meta" && (code === "BracketLeft" || code === "BracketRight")) return { target: "history", key: code };
  if (mod === "Meta" && key === "0") return { target: "overview", key };
  if (mod === "Alt" && key === "0") return { target: "computer", key };
  if (!typing && mod === keys.directory && /^[CPS]$/.test(key)) return { target: "directory", key };
  if (typing && mod === "Alt") return null;
  const target = (["top", "left", "computer", "space"] as const).find((k) => keys[k] === mod);
  if (target && (/^[1-9]$/.test(key) || (key === "W" && (target === "top" || target === "left")))) return { target, key };
  return null;
}

export function arrange(ids: string[], order: readonly string[], pinned: readonly string[]) {
  const visible = new Set(ids);
  const list = [...new Set([...order.filter((id) => visible.has(id)), ...ids])];
  return list.sort((a, b) => Number(pinned.includes(b)) - Number(pinned.includes(a)));
}
export function moveTab(ids: string[], id: string, to: number, pinned: readonly string[]) {
  const next = ids.filter((item) => item !== id);
  if (next.length === ids.length) return ids;
  next.splice(Math.max(0, to), 0, id);
  return arrange(next, [], pinned);
}
export function nextPreview(previous: string | null, id: string, dirty: boolean, pinned: readonly string[]) {
  const close = previous && previous !== id && !dirty && !pinned.includes(previous) ? previous : null;
  return { preview: id, close };
}
