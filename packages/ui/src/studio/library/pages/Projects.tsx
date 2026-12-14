import { Directory, type DirectoryProps } from "./Directory.js";

export function Projects(props: Omit<DirectoryProps, "directory">) {
  return <Directory {...props} directory="Projects" />;
}
