import { hostFiles } from "@mos/client";
import { ChatError } from "@mos/client/chat";
import type { Computer, ListFilesResult } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Folder, FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { FilesBrowser } from "../../files/browser";
import { homePath } from "../../files/paths";
import type { ChatFolder } from "../folder";
import { workspace } from "../workspace";

type Props = { computer: Computer; folder: ChatFolder };

export const FilesPane = ({ computer, folder }: Props) => {
  const root = folder.path ?? homePath;
  const [path, setPath] = useState(root);
  if (computer.isThisComputer)
    return (
      <div className="flex size-full min-h-0 flex-col">
        <FilesBrowser path={path} onNavigate={setPath} showPlaces={false} />
      </div>
    );
  return <RemoteFiles computer={computer} folder={folder} />;
};

function RemoteFiles({ computer, folder }: Props) {
  const root = folder.path ?? "~";
  const [history, setHistory] = useState<string[]>([]);
  const [file, setFile] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [value, setValue] = useState<ListFilesResult | string>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const path = history.at(-1) ?? root;
  useEffect(() => {
    let active = true;
    const load = async () => {
      setError("");
      setValue(undefined);
      try {
        if (file) {
          const result = await workspace(computer.id, { action: "preview", cwd: root, path: file });
          if (active) setValue(result.text);
        } else {
          const result = await hostFiles().list({
            computerId: computer.id,
            path,
            hidden: false,
            limit: 500,
            ...(cursor ? { cursor } : {}),
          });
          if (!active) return;
          if (!result.ok) throw new ChatError("unavailable", "Could not open this remote folder.");
          setValue(result.value);
        }
      } catch (cause) {
        if (active) {
          const message = cause instanceof ChatError ? cause.message : "Could not load the remote file.";
          setError(retry ? message + " Check the connection on this computer." : message);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [computer.id, root, path, file, cursor, retry]);
  return (
    <section className="flex size-full flex-col gap-1 overflow-auto p-2 text-small">
      <div className="flex items-center gap-2">
        {history.length || file ? (
          <Button
            size="sm"
            onClick={() => {
              if (file) setFile(null);
              else setHistory(history.slice(0, -1));
              setCursor(null);
            }}
          >
            Back ↵
          </Button>
        ) : null}
        <span className="truncate" title={file ?? path}>
          {computer.name} · {file ?? path}
        </span>
      </div>
      {error ? (
        <div role="alert">
          {error} <Button onClick={() => setRetry(retry + 1)}>Retry ↵</Button>
        </div>
      ) : value === undefined ? (
        "Loading…"
      ) : typeof value === "string" ? (
        <pre className="select-text font-mono text-mono whitespace-pre-wrap">{value || "Empty file"}</pre>
      ) : (
        <>
          {value.entries.length
            ? value.entries.map((entry) => (
                <div key={entry.path}>
                  <Button
                    variant="ghost"
                    title={entry.name + " · ↵"}
                    onClick={() => {
                      if (entry.kind === "folder") {
                        setHistory([...history, entry.path]);
                        setCursor(null);
                      } else setFile(entry.path);
                    }}
                  >
                    {entry.kind === "folder" ? <Folder /> : <FileText />}
                    {entry.name}
                  </Button>
                </div>
              ))
            : "Empty folder"}
          {value.nextCursor ? <Button onClick={() => setCursor(value.nextCursor)}>Next page ↵</Button> : null}
          {cursor ? <Button onClick={() => setCursor(null)}>First page ↵</Button> : null}
        </>
      )}
    </section>
  );
}
