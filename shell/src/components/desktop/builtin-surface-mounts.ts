// One import line per workstream that registers a built-in window through
// `registerBuiltinSurface` (ws9-builtins.tsx). Keep this file additive: each
// line imports a module whose top level calls `registerBuiltinSurface(...)`.
import "../agents/agents-builtin";
import "@/components/rabbits/rabbits-builtin";
import "../brain/register-brain-surface";
import "@/components/store/web-store-surface";
import "@/components/discovery/discover-builtin";
import "@/components/browser-runs/browser-runs-builtin"; // WS-9 agent browser use
import "@/components/mission-control/mission-control-builtin"; // WS-4 mission control
import "@/components/academy/academy-registrations"; // WS-18 Academy
import "@/components/compute/compute-builtins"; // spec 2798 compute nodes + setup import
import "@/components/studio/web-apps-builtin"; // Studio's Apps tab (Figma 3b.8)
import "@/components/studio/web-inbox-builtin"; // Studio's Inbox tab (Figma 97.9)
import "@/components/studio/web-scope-page-builtins"; // Studio's space and computer pages (Figma 97.3, 97.5)
import "@/components/studio/web-folder-builtin"; // Studio's folder page (Figma 99.1)
import "@/components/studio/web-shared-builtin"; // Studio's shared-item tab (spec 2789 §19)

export {};
import "../browser-app/register";
