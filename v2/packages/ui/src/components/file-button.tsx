import { useRef, type ReactNode } from "react";

import { Button } from "./button";

type FileButtonProps = {
  readonly accept: string;
  readonly icon?: ReactNode;
  readonly children: string;
  readonly onFile: (file: File) => void;
};

const FileButton = ({ accept, icon, children, onFile }: FileButtonProps) => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant="ghost" size="md" onClick={() => input.current?.click()}>
        {icon}
        {children}
      </Button>
      <input
        ref={input}
        type="file"
        accept={accept}
        tabIndex={-1}
        aria-hidden="true"
        className="hidden"
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          event.target.value = "";
          if (file) onFile(file);
        }}
      />
    </>
  );
};

export { FileButton };
