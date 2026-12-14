import type { ComponentMeta } from "../meta";

export const fileSectionMeta = {
  component: "FileSection",
  whenNotToUse: [
    {
      when: "A folder listing that is not grouped",
      why: "A single unlabeled section adds a header with nothing to say.",
      instead: "render the rows straight into <FileList>, <FileGrid>, <FileGallery> or <FileColumn>",
    },
  ],
  limits: { maxLabelChars: 32 },
  aliases: ["sticky group header", "Finder group"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileGrid label="Files in Downloads" grouped><FileSection label="Today" count={3} layout="tiles">…</FileSection></FileGrid>',
} satisfies ComponentMeta;
