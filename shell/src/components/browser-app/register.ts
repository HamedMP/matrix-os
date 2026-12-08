import { registerBuiltinSurface } from "../desktop/ws9-builtins";
import { WebBrowserApp } from "./WebBrowserApp";

// WS-9 C1: one Browser app for `__browser__` in Web Desktop and Web Canvas.
registerBuiltinSurface("__browser__", WebBrowserApp);
