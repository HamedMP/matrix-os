import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { WebStoreHost } from "./WebStoreHost";

/** `__matrix-store__` on Web Desktop and Web Canvas through the WS-9 built-in registry (R-UI-1). */
registerBuiltinSurface("__matrix-store__", WebStoreHost);
