# Design library colors and alert dialog keys

Ticket: [ENG-651](https://linear.app/matrix-os/issue/ENG-651). Design source: [library](https://matrix-os-design-library.vercel.app/library). Preview: https://claude.ai/artifact/RJb4EWadjtJSvGbd2cP9rV

## Goal

Every surface uses the library colors. Alert dialogs show the keys that answer them.

Surfaces: Web Canvas, Web Desktop, Electron Desktop, Web Mobile. Native Mobile has its own tokens; its retired colors are replaced in layer 3 and it shows no keyboard keys.

## Decisions (approved by Hamed, 2026-12-02)

- Dialog style A: each action button carries its own keycap.
- Solid `#BA5236` is allowed for the final confirm only. `DESIGN.md` changes to match the library.
- Permanent deletes need ⌘⏎ (Ctrl+Enter on Windows and Linux), and focus starts on Cancel. Other confirms keep plain Return. Esc always cancels.

Considered and not chosen: B, key hints in a footer (wider, repeats labels); C, an action list (danger as text only).

## Design

- `packages/ui/src/styles.css` derives `--matrix-*` from the host theme, with library values as fallbacks. Dark mode and custom themes follow the host.
- One shared `AlertDialog` in `packages/ui` owns layout, focus, keys and busy state. Web and Electron adopt it.
- Keys work only while the dialog is open, ignore repeats and IME composition, and do nothing while busy.
- Colors a person picks (terminal spaces, document text, drawing palettes) are data and stay as they are.

## Stack

1. Shared tokens, `Button`, `Badge`, `Input`, `DESIGN.md`.
2. `AlertDialog` with keys, adopted by existing alert dialogs.
3. Hardcoded colors in Web, Electron, platform pages and Native Mobile.
4. Bundled apps and the app theme bridge.
5. `check:patterns` rule that blocks retired colors on added lines.

## Acceptance

- Shared components resolve to library values on Web and Electron, light and dark.
- Return cannot confirm a permanent delete. Esc cancels every alert dialog.
- Adding a retired color fails `bun run check:patterns`.
- Each layer carries live evidence for the surfaces it changes.

## Risks

- Custom themes: shared components now follow them. Previously they stayed green.
- No endpoints, storage or IPC change, so auth, transactions and shutdown are not affected.
