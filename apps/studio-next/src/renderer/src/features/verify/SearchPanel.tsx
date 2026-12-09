import { CaseSensitive, ChevronDown, ChevronRight, FileCode, Regex, WholeWord } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { FilesTextSearchResult } from "@matrix-os/contracts/files-api";
import { useWorkspace } from "@/platform/workspace";
import { useComputersStore } from "@/platform/use-computers";
import { Icon, IconButton, Input, Select } from "@matrix-os/studio-ui";
import { verifyApi, type TextSearchOptions, type VerifyProject } from "./api";
import { parentFolder, resultLine, splitHits } from "./model";

const DEBOUNCE_MS = 250;

/**
 * Right panel · Search (3b.14 `3062:16715`): text search across a project on the computer, grouped by
 * file, hits marked. A hit opens Files at its folder.
 */
export function SearchPanel() {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<TextSearchOptions>({ caseSensitive: false, wholeWord: false, regex: false });
  const [projects, setProjects] = useState<VerifyProject[]>([]);
  const [scope, setScope] = useState("");
  const [result, setResult] = useState<FilesTextSearchResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const computer = useComputersStore((state) => state.computers[0]?.slot ?? "primary");

  useEffect(() => {
    verifyApi.projects().then(
      (list) => { setProjects(list); setScope((current) => current || list[0]?.path || ""); },
      (error: unknown) => console.warn("[verify] projects failed", error instanceof Error ? error.message : "unknown"),
    );
  }, []);

  useEffect(() => {
    const text = query.trim();
    if (!text) { setResult(null); setFailed(false); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      verifyApi.textSearch(text, scope, options, controller.signal).then(
        (next) => { setResult(next); setFailed(false); },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          console.warn("[verify] search failed", error instanceof Error ? error.message : "unknown");
          setFailed(true);
        },
      );
    }, DEBOUNCE_MS);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [query, scope, options]);

  const scopes = useMemo(() => [{ value: "", label: "Everything" }, ...projects.map((project) => ({ value: project.path, label: project.name }))], [projects]);
  const toggle = (key: keyof TextSearchOptions) => setOptions((current) => ({ ...current, [key]: !current[key] }));
  const openHit = (path: string) => {
    useWorkspace.getState().openTab({ kind: "files", title: "Files", computer, params: { location: `folder:${parentFolder(path)}` } });
  };

  return (
    <div className="flex flex-col gap-2 p-2">
      <Input aria-label="Search in files" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search in files" className="w-full" autoFocus />
      <div className="flex items-center gap-0.5">
        <IconButton icon={CaseSensitive} label="Match case" active={options.caseSensitive} onClick={() => toggle("caseSensitive")} />
        <IconButton icon={WholeWord} label="Whole word" active={options.wholeWord} onClick={() => toggle("wholeWord")} />
        <IconButton icon={Regex} label="Regular expression" active={options.regex} onClick={() => toggle("regex")} />
        <span className="min-w-0 flex-1" />
        <Select label="Search in" value={scope} onChange={setScope} options={scopes} />
      </div>
      {failed ? <span className="type-small px-1 text-text-muted">Search didn’t answer. Try again.</span> : null}
      {result ? <span className="type-caption px-1 text-text-muted">{resultLine(result)}</span> : null}
      {result?.status === "ok" ? (
        <div className="flex flex-col">
          {result.files.map((file) => {
            const open = !collapsed.includes(file.path);
            return (
              <div key={file.path} className="flex flex-col">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setCollapsed((current) => (open ? [...current, file.path] : current.filter((item) => item !== file.path)))}
                  className="flex h-7 items-center gap-1.5 rounded-md px-1 text-left hover:bg-sidebar-hover"
                >
                  <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="text-text-muted" />
                  <Icon icon={FileCode} size={14} className="text-text-muted" />
                  <span className="type-small-medium min-w-0 flex-1 truncate text-text-primary" title={file.path}>{file.path.replace(/^projects\/[^/]+\//, "")}</span>
                  <span className="type-caption text-text-faint">{file.matches.length}</span>
                </button>
                {open ? file.matches.map((match) => (
                  <button key={`${file.path}:${match.line}`} type="button" onClick={() => openHit(file.path)} className="flex h-6 items-center gap-3 rounded-md pr-1 pl-7 text-left hover:bg-sidebar-hover">
                    <span className="type-mono w-8 shrink-0 text-right text-text-faint">{match.line}</span>
                    <span className="type-mono min-w-0 flex-1 truncate text-text-primary">
                      {splitHits(match.text.trimStart(), match.ranges, match.text.length - match.text.trimStart().length).map((part, index) => (
                        part.hit ? <span key={index} className="text-status-working">{part.text}</span> : <span key={index}>{part.text}</span>
                      ))}
                    </span>
                  </button>
                )) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {!query ? <span className="type-small px-1 pt-2 text-text-faint">Searches file contents on this computer.</span> : null}
    </div>
  );
}
