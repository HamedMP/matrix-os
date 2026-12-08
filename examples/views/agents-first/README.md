# Example view: Agents first

A prebuilt, sandboxed Matrix view (spec 2773 B5). It lists every terminal workspace as a column and refreshes
live. It asks for one permission, `terminal.list`, and talks to Matrix only through `window.MatrixOS.os`.

Install it (prebuilt-only installs: the files here are the build):

```bash
matrix views install https://github.com/<you>/agents-first --scopes terminal.list --yes
```

or Settings → Views & plugins → Install from Git URL. `matrix views ls` then lists `view:agents-first.main`.
