import { Directory, type DirectoryProps } from "./Directory.js";

export function Spaces(props: Omit<DirectoryProps, "directory">) {
  return <Directory {...props} directory="Spaces" />;
}
