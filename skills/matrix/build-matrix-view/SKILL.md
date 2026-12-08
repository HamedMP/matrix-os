---
triggers: ["build a view", "build my own view", "custom view", "new Matrix view", "Matrix skin"]
name: matrix-build-matrix-view
description: Build a sandboxed Matrix view (a whole-screen shell such as an agents-first layout or a skin) as a Matrix app that contributes a view, using only the public Matrix API with the fewest permissions.
version: 1.0.0
author: Matrix OS
license: MIT
platforms: [linux, macos]
related_skills: [matrix-app-builder, matrix-design-system, matrix-app-ui-patterns]
metadata:
  agent:
    tags: [Matrix OS, views, sandboxed, public API]
    related_skills: [matrix-app-builder, matrix-design-system, matrix-app-ui-patterns]
---

# Build a Matrix view

A view replaces the whole Matrix screen (like Studio, Desktop or Canvas) while chats, terminals and apps stay the
same. Third-party views run sandboxed: they are Matrix apps that declare `contributes.views`, and they reach Matrix
only through the App OS bridge with the scopes the owner grants. There is no in-process tier.

## When to Use

The owner asks for a new layout or skin ("agents on the left, terminals in columns", "a calmer view for writing"),
or picks "Build your own view…" in the view picker.

## Steps

1. Ask one question if the layout is unclear: what goes where, and which computers it shows.
2. Scaffold a Vite React TypeScript app in `~/apps/<slug>` with the `matrix-app-builder` skill. The slug is
   lowercase letters, digits and `-`, at most 32 characters.
3. In `matrix.json`, declare the view and only the scopes it needs:

   ```json
   {
     "name": "Agents first",
     "slug": "agents-first",
     "version": "0.1.0",
     "runtime": "vite",
     "runtimeVersion": "^1.0.0",
     "build": { "output": "dist" },
     "permissions": ["terminal.list", "agents.read"],
     "contributes": {
       "views": [{ "id": "main", "title": "Agents first", "description": "Agents across computers as columns", "entry": "index.html" }]
     }
   }
   ```

   - At most 4 views per app; `id` is `[a-z0-9-]`, `entry` is a path inside the app.
   - Prefer ordinary scopes (`terminal.list`, `agents.read`, `views.state`, `system.read`). Ask before adding a risky
     one (`terminal.observe`, `terminal.control`, `chats.send`); the owner approves each risky scope once.
   - Never ask for an `*.approve` scope, `tokens.manage` or `views.install`: views never get them.
4. In the app, use `window.MatrixOS.os.call(name, input)` and `window.MatrixOS.os.subscribe(name, input, …)` from the
   bridge. Never `fetch("/api/…")`: the sandbox blocks it. Keep your own layout in `views.state.get` /
   `views.state.patch` (at most 256 KB, revision-checked). Read `window.MatrixOS.features` to hide work behind flags.
5. Follow the Matrix theme tokens (`matrix-design-system`), so the owner's theme and accent apply.
6. Build (`npm run build` in the app via the builder skill) and check that `matrix views ls` lists
   `view:<slug>.main` as `sandboxed`. Open Settings → Views & plugins to see it with its permissions.
7. Tell the owner how to switch to it (the view picker) and which permissions it asked for, in plain words.

## Done when

- `matrix views ls` shows the view, and Settings → Views & plugins lists its permissions.
- The view uses no scope beyond what it declares, and every call it makes is through the bridge.
