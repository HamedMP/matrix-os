---
name: matrix-ui
description: Change how Matrix Studio looks for the owner - group or pin the sidebar, show or hide status-bar segments, reorder the rail - safely, with undo.
version: 1.0.0
author: Matrix OS
license: MIT
platforms: [linux, macos]
triggers: ["sidebar", "pin this space", "group by", "status bar", "rail", "favourites", "make spaces", "hide the", "undo that layout"]
category: customization
channel_hints: [terminal]
examples: ["Group my sidebar by status", "Pin this space", "Hide the ports segment from the status bar"]
metadata:
  agent:
    tags: [Matrix OS, UI, sidebar, customization]
---

# matrix ui

The full guide, with every key, is `~/matrix.md` (Matrix rewrites it on every start). In short:

```bash
matrix ui get sidebar                         # current config, with its revision
matrix ui set sidebar groupBy status          # one key; values are JSON when they parse
matrix ui diff sidebar '{"thenBy":"status"}'  # preview and read baseRevision
matrix ui patch sidebar --base-revision 14 '{"thenBy":"status"}'  # use the preview's baseRevision
matrix ui undo sidebar --base-revision 15     # use the accepted change's revision
matrix ui reset sidebar                       # back to the defaults, optionally at a supplied revision
```

Surfaces: `sidebar`, `rail`, `tabs`, `statusbar`. Config follows the owner's account on every computer.
For custom sidebar sections, density, style and split, pass `--sidebar-config-version 2` on both the preview and write.

Rules:
- Use only the keys `matrix ui get` shows. Anything else is refused with the reason; fix it and try again.
- Read before changing a list. A patch replaces the whole list.
- If a reviewed revision is stale, read again and show a fresh diff before applying.
- After a change, tell the person what changed and give them the undo command with the accepted revision.
