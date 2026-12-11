import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));
const { buildMenuTemplate, menuCommands, toAccelerator } = await import("./menu");

type Item = { label?: string; accelerator?: string; registerAccelerator?: boolean; submenu?: Item[]; role?: string; click?: (...args: unknown[]) => void };

function flatten(items: Item[]): Item[] {
  return items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
}

const actions = (command = vi.fn()) => ({
  appName: "Matrix", isMac: true, isPackaged: false, command,
  newWindow: vi.fn(), closeWindow: vi.fn(), reload: vi.fn(), toggleDevTools: vi.fn(), zoom: vi.fn(), openExternal: vi.fn(),
});

describe("toAccelerator", () => {
  it("maps renderer key strings to Electron accelerators", () => {
    expect(toAccelerator("mod+t")).toBe("CmdOrCtrl+T");
    expect(toAccelerator("mod+shift+enter")).toBe("CmdOrCtrl+Shift+Enter");
    expect(toAccelerator("mod+alt+b")).toBe("CmdOrCtrl+Alt+B");
    expect(toAccelerator("ctrl+shift+tab")).toBe("Ctrl+Shift+Tab");
    expect(toAccelerator("mod+,")).toBe("CmdOrCtrl+,");
    expect(toAccelerator("mod+[")).toBe("CmdOrCtrl+[");
    expect(toAccelerator("f2")).toBe("F2");
  });
});

describe("buildMenuTemplate", () => {
  it("shows the full accelerator map and never binds a key twice", () => {
    const all = flatten(buildMenuTemplate(actions()) as Item[]).filter((item) => item.accelerator);
    const keys = all.map((item) => item.accelerator);
    expect(keys).toEqual(expect.arrayContaining(["CmdOrCtrl+K", "CmdOrCtrl+T", "CmdOrCtrl+N", "CmdOrCtrl+D", "CmdOrCtrl+W", "CmdOrCtrl+P", "CmdOrCtrl+,", "CmdOrCtrl+1"]));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps ⌘W on the renderer's Close Tab, not the window role", () => {
    const all = flatten(buildMenuTemplate(actions()) as Item[]);
    expect(all.find((item) => item.accelerator === "CmdOrCtrl+W")?.label).toBe("Close Tab");
    expect(all.some((item) => item.role === "close")).toBe(false);
  });

  it("runs the command on a click but ignores an unhandled key press", () => {
    const command = vi.fn();
    const newTerminal = flatten(buildMenuTemplate(actions(command)) as Item[]).find((item) => item.label === "New Terminal")!;
    newTerminal.click!({}, undefined, { triggeredByAccelerator: true });
    expect(command).not.toHaveBeenCalled();
    newTerminal.click!({}, undefined, { triggeredByAccelerator: false });
    expect(command).toHaveBeenCalledWith({ id: "terminal.new", label: "New Terminal", keys: "mod+t" });
  });

  it("lets the packaged Studio Next File menu export the current profile on click", () => {
    const command = vi.fn();
    const file = (buildMenuTemplate({ ...actions(command), isPackaged: true }) as Item[]).find((item) => item.label === "File");
    const exportSpaces = file?.submenu?.find((item) => item.label === "Export Studio Spaces…");
    expect(exportSpaces?.accelerator).toBeUndefined();
    exportSpaces?.click?.({}, undefined, { triggeredByAccelerator: false });
    expect(command).toHaveBeenCalledExactlyOnceWith({ id: "studio.export-spaces", label: "Export Studio Spaces…" });
  });

  it("displays but does not register accelerators off macOS", () => {
    const all = flatten(buildMenuTemplate({ ...actions(), isMac: false }) as Item[]);
    expect(all.find((item) => item.label === "New Terminal")?.registerAccelerator).toBe(false);
    expect(all.find((item) => item.label === "Split Right")?.accelerator).toBe("Ctrl+Shift+D");
  });

  it("has every command id once", () => {
    const ids = Object.values(menuCommands(true)).flat().map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
