import { useState } from "react";

import { FilesBrowser } from "./browser";
import { homePath } from "./paths";

export const FilesApp = () => {
  const [path, setPath] = useState(homePath);
  return <FilesBrowser path={path} onNavigate={setPath} />;
};
