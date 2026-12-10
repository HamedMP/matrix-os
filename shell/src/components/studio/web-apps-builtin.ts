// Studio's Apps tab (`__apps__`, Figma 3b.8) is a shared window: Web Desktop and Web Canvas render the same
// launcher grid for it, so switching views never sends `__apps__` to AppViewer as a `/files/__apps__` request.
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { WEB_APPS_PATH, WebAppsWindow } from "./WebAppsTab";

registerBuiltinSurface(WEB_APPS_PATH, WebAppsWindow);
