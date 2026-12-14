import { ColorPalette } from "@mos/ui/components/color-palette";
import { IconPalette } from "@mos/ui/components/icon-palette";
import { NameField } from "@mos/ui/components/name-field";
import { useId, type ReactNode, type Ref } from "react";

import { projectNote, takenMessage, type Draft, type NameProblem } from "./edit-rules";
import { libraryIcon, markColors, markIcons } from "./icons";

type MarkFieldsProps = {
  readonly noun: "project" | "Space";
  readonly draft: Draft;
  readonly onChange: (patch: Partial<Draft>) => void;
  readonly problem: NameProblem | null;
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly autoFocus?: boolean;
  readonly creating?: boolean;
};

const Group = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div className="flex w-72 max-w-full flex-col gap-1">
    <span className="text-small font-medium text-muted-foreground">{label}</span>
    {children}
  </div>
);

export const MarkFields = ({
  noun,
  draft,
  onChange,
  problem,
  inputRef,
  autoFocus,
  creating = false,
}: MarkFieldsProps) => {
  const noteId = useId();
  const taken = problem === "taken";
  const note = noun === "project" && (taken || !creating);
  return (
    <>
      <div className="flex flex-col gap-2">
        <NameField
          label={noun === "project" ? "Project name" : "Space name"}
          mark={libraryIcon({ ...draft, name: draft.name || noun })}
          value={draft.name}
          onValueChange={(name) => onChange({ name })}
          placeholder={noun === "project" ? "Project name" : "Space name"}
          maxLength={80}
          invalid={taken}
          {...(note ? { describedBy: noteId } : {})}
          {...(inputRef ? { inputRef } : {})}
          {...(autoFocus ? { autoFocus } : {})}
        />
        {note ? (
          <p
            id={noteId}
            role={taken ? "alert" : undefined}
            className={
              taken
                ? "min-h-8 text-small text-pretty text-destructive"
                : "min-h-8 text-small text-pretty text-muted-foreground"
            }
          >
            {taken ? takenMessage : projectNote}
          </p>
        ) : null}
      </div>
      <Group label="Color">
        <ColorPalette
          label="Color"
          colors={markColors}
          value={draft.color}
          onValueChange={(color) => onChange({ color })}
        />
      </Group>
      <Group label="Icon">
        <IconPalette
          label="Icon"
          icons={markIcons}
          value={draft.icon}
          color={draft.color}
          onValueChange={(icon) => onChange({ icon })}
        />
      </Group>
    </>
  );
};
