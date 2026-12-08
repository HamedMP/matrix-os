import { registerBuiltinSurface } from "../desktop/ws9-builtins";
import { AgentsWindow } from "./AgentsWindow";

// Web Desktop and Web Canvas windows for `__agents__` (WS-9 built-in registry).
registerBuiltinSurface("__agents__", AgentsWindow);
