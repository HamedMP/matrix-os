import { useNavigate, useSearch } from "@tanstack/react-router";

import { openPlace } from "../keyboard/places";
import { FilesBrowser } from "./browser";
import { homePath, rememberFilesPath } from "./paths";

export const FilesPlace = () => {
  const { path = homePath } = useSearch({ from: "/files" });
  const navigate = useNavigate();
  return (
    <FilesBrowser
      path={path}
      showPlaces={false}
      onNavigate={(next) => {
        rememberFilesPath(next);
        void navigate({ to: "/files", search: { path: next } });
      }}
      onOpenInTab={(entry) => {
        openPlace({ kind: "file", path: entry.path });
        void navigate({ to: "/file", search: { path: entry.path } });
      }}
    />
  );
};
