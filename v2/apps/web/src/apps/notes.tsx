import type { AppProps } from "./registry";
import { noteLimit, setNote, useNote } from "./notes-store";

export const NotesApp = ({ windowId }: AppProps) => {
  const text = useNote(windowId);
  return (
    <textarea
      aria-label="Note"
      value={text}
      maxLength={noteLimit}
      placeholder="Write anything. It stays here when you close the window."
      spellCheck
      onChange={(event) => setNote(windowId, event.target.value)}
      className="block size-full resize-none bg-background px-4 py-3 text-chat text-foreground outline-none placeholder:text-faint-foreground"
    />
  );
};
