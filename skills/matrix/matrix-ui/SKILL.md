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
matrix ui patch sidebar '{"thenBy":"none"}'   # several keys; arrays replace whole
matrix ui undo sidebar                        # undo the latest change
matrix ui reset sidebar                       # back to the defaults
```

Surfaces: `sidebar`, `rail`, `tabs`, `statusbar`. Config follows the owner's account on every computer.

Rules:
- Use only the keys `matrix ui get` shows. Anything else is refused with the reason; fix it and try again.
- Read before you change lists (`pins`, `order`, `hidden`): patch with the whole new list.
- After a change, tell the person what changed and that `matrix ui undo <surface>` reverts it.
