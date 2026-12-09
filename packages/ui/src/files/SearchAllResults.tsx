"use client";

import { File as FileGlyph, Folder } from "lucide-react";
import { useEffect, useState } from "react";
import type { FilesComputer } from "./files-provider";
import { searchAllComputers, type ComputerSearchOutcome } from "./search-all";
import { parentFilePath } from "./file-presentation";

const STATUS_LABEL: Record<ComputerSearchOutcome["status"], string> = {
  searching: "Searching…",
  searched: "Searched",
  timed_out: "Timed out",
  offline: "Offline",
  no_access: "No access",
  unavailable: "Search isn't available",
};

/**
 * F-7 results from every computer (36.4), streaming in per computer with a
 * snippet and the source path. Each computer shows how its search went.
 */
export function SearchAllResults({ computers, query, content, onOpen }: {
  computers: readonly FilesComputer[];
  query: string;
  content: boolean;
  onOpen: (computer: FilesComputer, folder: string, name: string, type: "file" | "directory") => void;
}) {
  const [outcomes, setOutcomes] = useState<{ key: string; byComputer: Record<string, ComputerSearchOutcome> }>({ key: "", byComputer: {} });
  const key = `${query}\u0000${content}\u0000${computers.map((computer) => `${computer.id}:${computer.status}`).join(",")}`;

  useEffect(() => {
    const controller = new AbortController();
    setOutcomes({ key, byComputer: {} });
    void searchAllComputers(computers, query, {
      content,
      signal: controller.signal,
      onOutcome: (computerId, outcome) => setOutcomes((current) => current.key === key
        ? { key, byComputer: { ...current.byComputer, [computerId]: outcome } }
        : current),
    });
    return () => controller.abort();
  }, [computers, content, key, query]);

  const byComputer = outcomes.key === key ? outcomes.byComputer : {};
  const searchable = computers.filter((computer) => computer.status !== "offline" && computer.provider?.search);
  if (searchable.length === 0) {
    return <p role="status" className="p-6 text-center text-[13px] opacity-70">No computers could be searched</p>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2" data-files-search-results="">
      {computers.map((computer) => {
        const outcome = byComputer[computer.id] ?? { status: "searching" as const };
        const results = outcome.status === "searched" ? outcome.result.results : [];
        return (
          <section key={computer.id} aria-label={`Results on ${computer.name}`} className="mb-3">
            <header data-search-group="" className="flex items-center justify-between px-2 py-1 text-[12px]">
              <span className="font-medium">{computer.name}</span>
              <span role="status" data-search-status={outcome.status} className="opacity-60">
                {outcome.status === "searched" ? `${results.length}${outcome.result.truncated ? "+" : ""} ${results.length === 1 ? "result" : "results"}` : STATUS_LABEL[outcome.status]}
              </span>
            </header>
            {outcome.status === "searched" && results.length === 0 ? <p className="px-2 text-[12px] opacity-50">No matches</p> : null}
            <ul>
              {results.map((result) => (
                <li key={result.path}>
                  <button
                    type="button"
                    data-search-result={result.path}
                    className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]"
                    onClick={() => onOpen(computer, parentFilePath(result.path), result.name, result.type)}
                  >
                    {result.type === "directory" ? <Folder size={14} aria-hidden="true" className="mt-0.5" /> : <FileGlyph size={14} aria-hidden="true" className="mt-0.5 opacity-60" />}
                    <span className="min-w-0 flex-1">
                      <span data-search-result-name="" className="block truncate text-[13px]">{result.name}</span>
                      <span data-search-result-path="" className="block truncate text-[11px] opacity-55">{[computer.name, ...parentFilePath(result.path).split("/").filter(Boolean)].join(" › ")}</span>
                      {result.matches.find((match) => match.type === "content") ? (
                        <span data-search-result-snippet="" className="block truncate text-[12px] opacity-75">{result.matches.find((match) => match.type === "content")!.text}</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
