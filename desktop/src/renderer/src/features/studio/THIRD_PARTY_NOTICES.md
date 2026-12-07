# Third-party notices: Studio

Studio's visual design (layout, measurements, colors, typography, component
recipes and states) is ported from Orca, https://github.com/stablyai/orca,
which is distributed under the MIT License reproduced below. No Orca code is
bundled as a dependency, and Studio shows Matrix's name and logo, not Orca's.

## Files that derive from Orca

| Studio file | Derived from (Orca `src/renderer/src/`) |
| --- | --- |
| `studio-tokens.css` | `assets/main.css` (light and dark color tokens, radius, font stack) |
| `studio.css` | `assets/main.css` (`.titlebar-left`, `.sidebar-toggle`, `.titlebar-app-name`, card hover/active rules), `components/app-rail/AppRailFrame.tsx`, `AppRailButton.tsx`, `components/sidebar/chrome/SidebarNav.tsx`, `components/sidebar/SidebarSectionHeader.tsx`, `components/sidebar/workspace-card/surface/worktree-card-surface.tsx`, `components/tab-bar/strip/drop-indicator.ts`, `components/status-bar/StatusBarSurface.tsx`, `components/right-sidebar/RightSidebar.tsx`, `components/ui/menu-item.ts`, `components/ui/menu-surface.ts` |
| `studio-parts.tsx` | `components/sidebar/workspace-card/surface/StatusIndicator.tsx`, `components/agent/status/AgentWorkingSpinner.tsx`, `components/app-rail/AppRailButton.tsx` |
| `StudioShell.tsx`, `StudioRail.tsx`, `StudioTitlebar.tsx`, `StudioSidebar.tsx`, `StudioTabBar.tsx`, `StudioRightPanel.tsx`, `StudioStatusBar.tsx` | Component structure of Orca's app rail, titlebar, workspace sidebar, tab bar, right sidebar and status bar |

## Orca license

```
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
