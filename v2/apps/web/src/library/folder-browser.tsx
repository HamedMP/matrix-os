import type { Computer } from "@mos/contracts";
import { ColumnBrowser } from "@mos/ui/components/column-browser";
import { useMemo } from "react";

import { useFiles } from "../files/use-files";
import { foldersOn } from "./new-project-folders";

type Props = {
  readonly computer: Computer;
  readonly label: string;
  readonly hideLabel?: boolean;
  readonly value: string;
  readonly onValueChange: (path: string) => void;
  readonly disabled?: boolean;
};

export const FolderBrowser = ({
  computer,
  label,
  hideLabel = false,
  value,
  onValueChange,
  disabled = false,
}: Props) => {
  const files = useFiles();
  const computerId = computer.isThisComputer ? undefined : computer.id;
  const online = computer.reachability === "online";
  const source = useMemo(() => foldersOn(files, computerId, online), [files, computerId, online]);
  return (
    <ColumnBrowser
      label={label}
      hideLabel={hideLabel}
      value={value}
      onValueChange={onValueChange}
      onChoose={onValueChange}
      source={source}
      disabled={disabled}
    />
  );
};
