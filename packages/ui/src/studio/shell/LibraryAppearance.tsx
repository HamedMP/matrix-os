import * as Popover from "@radix-ui/react-popover";
import { COMPUTER_IDENTITY_COLORS } from "@matrix-os/contracts/studio";
import { Layers, Palette, X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../Button.js";
import { Input } from "../../Input.js";
import { studioSidebarV1ScopeKey, type StudioSidebarV1ScopeRow as Row } from "../model/sidebar-v1.js";
import { useLibrary, type LibraryProps } from "./LibraryContext.js";
import { PlaceMark, symbols } from "./LibraryPlace.js";

export type Appearance = { symbol?: keyof typeof symbols; color?: Row["color"] };
type Target = { row: Row; anchor: DOMRect; account: LibraryProps["account"]; temporary?: boolean };
const keyFor = (row: Row) => studioSidebarV1ScopeKey(row.scope);
const storageKey = (account: string) => "studio.library.icons.v1:" + account;
function load(account: LibraryProps["account"]): Record<string, Appearance> {
  if (!account || typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(storageKey(account)) ?? "{}");
    return Object.fromEntries(
      Object.entries(parsed)
        .slice(-500)
        .flatMap(([key, value]) => {
          const { symbol, color } = (value ?? {}) as Appearance;
          if (symbol !== undefined && (typeof symbol !== "string" || !Object.hasOwn(symbols, symbol))) return [];
          if (color !== undefined && !COMPUTER_IDENTITY_COLORS.some((c) => c === color)) return [];
          return [[key, { symbol, color }]];
        }),
    );
  } catch (error) {
    console.warn("Could not restore Library icons", error instanceof Error ? error.name : "StorageError");
    return {};
  }
}

export function useAppearance(host: LibraryProps, keep: () => void) {
  const [target, open] = useState<Target | null>(null);
  const [saved, setSaved] = useState(() => ({ account: host.account, icons: load(host.account) }));
  if (saved.account !== host.account) {
    setSaved({ account: host.account, icons: load(host.account) });
    open(null);
  }
  const [transient, setTransient] = useState<{ account: LibraryProps["account"]; icons: Record<string, Appearance> }>({
    account: host.account,
    icons: {},
  });
  const ephemeral = (row: Row) => row.scope.kind === "space" && host.temporarySpaces;
  const iconsFor = (row: Row) => {
    const source = ephemeral(row) ? transient : saved;
    return source.account === host.account ? source.icons : {};
  };
  const appearance = (row: Row) => iconsFor(row)[keyFor(row)];
  function editPlace(row: Row, element?: HTMLElement) {
    keep();
    const mark =
      element ??
      Array.from(document.querySelectorAll<HTMLElement>("[data-place-key]")).find((el) => el.dataset.placeKey === keyFor(row));
    open({
      row,
      anchor: mark?.getBoundingClientRect() ?? new DOMRect(20, 50, 1, 1),
      account: host.account,
      temporary: ephemeral(row),
    });
  }
  function save(row: Row, value: Appearance) {
    const key = keyFor(row);
    const icons = Object.fromEntries([
      ...Object.entries(iconsFor(row))
        .filter(([id]) => id !== key)
        .slice(-499),
      [key, value] as const,
    ]);
    const temporary = ephemeral(row);
    if (host.account && !temporary) window.localStorage.setItem(storageKey(host.account), JSON.stringify(icons));
    (temporary ? setTransient : setSaved)({ account: host.account, icons });
    open(null);
  }
  return {
    appearance,
    editPlace,
    scopeMenu(row: Row) {
      const sections = host.scopeMenu?.(row) ?? [];
      if (row.scope.kind !== "project" && !(row.scope.kind === "space" && row.scope.id.startsWith("user:"))) return sections;
      return [
        {
          id: "appearance",
          items: [{ id: "appearance", label: "Edit " + row.scope.kind + "…", icon: Palette, onSelect: () => editPlace(row) }],
        },
        ...sections,
      ];
    },
    editor:
      target && target.account === host.account && target.temporary === ephemeral(target.row) && !host.disabled ? (
        <Editor
          key={keyFor(target.row)}
          target={target}
          host={host}
          initial={appearance(target.row)}
          close={() => open(null)}
          save={save}
        />
      ) : null,
  };
}

export function EditPlaceIcon({ row }: { row: Row }) {
  const lib = useLibrary();
  return (
    <button
      type="button"
      className="st-place-edit-icon"
      aria-label={"Edit " + row.scope.kind + " " + row.label}
      title="Edit name, icon and color"
      onClick={(event) => lib?.editPlace(row, event.currentTarget)}
    >
      <PlaceMark row={row} />
    </button>
  );
}

function Editor({
  target,
  host,
  initial,
  close,
  save,
}: {
  target: Target;
  host: LibraryProps;
  initial?: Appearance;
  close: () => void;
  save: (row: Row, value: Appearance) => void;
}) {
  const { row } = target;
  const controller = host.spacesController;
  const [authority] = useState(() => controller?.captureAuthority());
  const [record] = useState(() =>
    row.scope.kind === "space" ? controller?.getSnapshot().spaces.find((s) => "user:" + s.id === row.scope.id) : undefined,
  );
  const rename = row.scope.kind === "project" ? host.projectRename?.(row) : undefined;
  const [name, setName] = useState(row.label);
  const [symbol, setSymbol] = useState(initial?.symbol);
  const [color, setColor] = useState<Appearance["color"]>(record?.color ?? initial?.color ?? row.color);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const anchor = useRef({ getBoundingClientRect: () => target.anchor });
  const Icon = symbol ? symbols[symbol] : null;
  const kind = row.scope.kind;
  const editable = !!rename || !!record;
  async function submit() {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      if (record && controller && (name.trim() !== record.name || (color ?? null) !== record.color)) {
        await controller.update(
          { id: record.id, baseRevision: record.revision, name: name.trim(), color: color ?? null },
          { canDispatch: () => authority === controller.captureAuthority() },
        );
      } else if (rename && name.trim() !== row.label) await rename(name.trim());
    } catch (err) {
      console.warn("Library edit failed", err instanceof Error ? err.name : "UpdateError");
      setBusy(false);
      setError("Couldn’t update this " + kind + ". Check the name or reopen to try again.");
      return;
    }
    try {
      save(row, { symbol, color: record ? undefined : color });
    } catch (err) {
      console.warn("Library icon unavailable", err instanceof Error ? err.name : "StorageError");
      setError("Couldn’t save this icon on this device.");
      setBusy(false);
    }
  }
  return (
    <Popover.Root
      open
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          className="st-menu st-library-picker st-appearance ph-no-capture"
          align="start"
          sideOffset={6}
          collisionPadding={10}
          aria-label={"Edit " + kind}
        >
          <div className="st-picker-line">
            <strong>Edit {kind}</strong>
            <Popover.Close aria-label="Cancel" disabled={busy}>
              <X size={15} />
            </Popover.Close>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="st-appearance-name">
              <span data-color={color}>
                {Icon ? <Icon size={19} /> : kind === "space" ? <Layers size={18} /> : Array.from(name)[0]?.toLowerCase()}
              </span>
              <Input
                aria-label={kind === "project" ? "Project name" : "Space name"}
                value={name}
                readOnly={!editable}
                maxLength={120}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div role="group" aria-label="Icon">
              {(Object.keys(symbols) as (keyof typeof symbols)[]).map((key) => {
                const Mark = symbols[key];
                return (
                  <button
                    type="button"
                    key={key}
                    aria-label={key}
                    aria-pressed={symbol === key}
                    disabled={busy}
                    onClick={() => setSymbol(symbol === key ? undefined : key)}
                  >
                    <Mark size={16} />
                  </button>
                );
              })}
            </div>
            <div role="group" aria-label="Color">
              {COMPUTER_IDENTITY_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  aria-label={c.charAt(0).toUpperCase() + c.slice(1)}
                  aria-pressed={color === c}
                  data-color={c}
                  disabled={busy}
                  onClick={() => setColor(color === c ? undefined : c)}
                >
                  <span />
                </button>
              ))}
            </div>
            <small>
              {target.temporary
                ? "Only in this window"
                : record
                  ? "Icon saved on this device"
                  : editable
                    ? "Icon and color saved on this device"
                    : "Icon and color only · Folder name is read-only"}
            </small>
            {error && <div role="alert">{error}</div>}
            <Button tone="studio" type="submit" size="sm" disabled={busy || !name.trim()}>
              {busy ? "Saving…" : "Save changes"}
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
