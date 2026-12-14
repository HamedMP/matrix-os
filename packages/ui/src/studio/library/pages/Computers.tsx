import { Directory, type DirectoryProps } from "./Directory.js";

export function Computers(props: Omit<DirectoryProps, "directory">) {
  return <Directory {...props} directory="Computers" />;
}
