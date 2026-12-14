import type { FileErrorCode } from "@mos/contracts";

export const opProblem = (code: FileErrorCode, subject: string) => {
  switch (code) {
    case "exists":
      return `There's already an item named “${subject}” here.`;
    case "not-allowed":
      return "You don't have permission to change this.";
    case "not-found":
      return `“${subject}” isn't there any more.`;
    case "invalid":
      return "That isn't a valid name, or a folder can't go inside itself.";
    case "too-large":
      return "That file is larger than 100 MB.";
    case "unavailable":
      return "Files on this computer need the desktop app.";
    case "not-a-folder":
    case "not-a-file":
    case "not-text":
    case "conflict":
    case "failed":
      return "Something went wrong. Try again in a moment.";
  }
};
