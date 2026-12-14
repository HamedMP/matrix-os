import { useNavigate, useSearch } from "@tanstack/react-router";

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
    />
  );
};
