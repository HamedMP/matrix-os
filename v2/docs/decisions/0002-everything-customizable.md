# 0002 Everything is customizable, by people and by their agents

Status: decided by Hamed on 2026-12-14.

What Matrix ships is only the default. A person changes any of it in Settings, or by asking any coding
agent on their computer ("make the sidebar darker", "add a theme from this screenshot", "bind ⌥1–9 to
Spaces"). The agent needs no special integration: it reads one guide and uses the `matrix` CLI.

## The agent guide

- Every Matrix computer has `~/matrix-os/AGENTS.md` (with `CLAUDE.md` linked to it), written by matrix-core
  on install and refreshed on update. A section marked as the owner's is never overwritten.
- It tells an agent, in under 150 lines: what can be customized, where each piece lives as a file, the CLI
  commands that change it safely, how to validate, and how to undo (`matrix customize undo`, safe mode).
- Settings → Agents & customization shows its path with Open and Copy.

## What is customizable, and where it lives

| Thing                     | Contract                           | File (matrix-core)                             | CLI                                     |
| ------------------------- | ---------------------------------- | ---------------------------------------------- | --------------------------------------- |
| Themes and appearance     | `ThemeDocument` (`@mos/contracts`) | `~/matrix-os/themes/*.json`, `appearance.json` | `matrix theme list/apply/create/import` |
| Keyboard shortcuts        | keymap groups and modifiers        | `keymap.json`                                  | `matrix keys get/set/reset`             |
| Open places and layout    | `Place[]`                          | `layout.json`                                  | `matrix layout …`                       |
| Rail and sidebar sections | rail items, order, visibility      | `rail.json`                                    | `matrix rail …`                         |
| Settings                  | per-key schemas                    | `settings.json`                                | `matrix settings get/set`               |
| Mods                      | manifest (`matrix-mod.toml`)       | `~/matrix-os/mods/`                            | `matrix mod add/enable/disable`         |

## Rules for building it

1. Every customizable thing has a Zod contract in `@mos/contracts` first. The UI, the CLI and matrix-core
   all validate with the same schema, so an agent edit can never put the app in a state the UI cannot draw.
2. The UI reads customizations through `MatrixClient`, never from `localStorage` directly. Until
   matrix-core exists, the simulated client persists them in the browser; the shapes do not change.
3. Every change is undoable and the app has a safe mode that ignores all customizations.
4. Matrix's own shells use only the public API; anything our UI can change, an agent can change.
