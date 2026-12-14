import { useEffect, useState } from "react";

export type BrowserFolder = { readonly path: string; readonly name: string };
export type BrowserResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };
export type BrowserPage = {
  readonly folder: string;
  readonly entries: readonly BrowserFolder[];
  readonly nextCursor: string | null;
  readonly truncated: boolean;
};
export type FolderSource = {
  readonly list: (path: string, hidden: boolean, cursor?: string) => Promise<BrowserResult<BrowserPage>>;
  readonly create: (folder: string, name: string) => Promise<BrowserResult<BrowserFolder>>;
};

type Column = {
  readonly source: FolderSource;
  readonly revision: string;
  readonly hidden: boolean;
  readonly path: string;
  readonly result: BrowserResult<BrowserPage>;
};

export const useColumn = (source: FolderSource, path: string | undefined, hidden: boolean, version: number) => {
  const [column, setColumn] = useState<Column>();
  const [attempt, setAttempt] = useState(0);
  const revision = `${version}:${attempt}`;
  const [loadingMore, setLoadingMore] = useState<Column>();
  const [pageError, setPageError] = useState<{ readonly column: Column; readonly error: string }>();

  useEffect(() => {
    if (path === undefined) return;
    let active = true;
    void source.list(path, hidden).then((result) => {
      if (active) setColumn({ source, revision, hidden, path, result });
    });
    return () => {
      active = false;
    };
  }, [source, path, hidden, revision]);

  const current =
    column?.path === path && column?.source === source && column.hidden === hidden && column.revision === revision
      ? column
      : undefined;

  const more = async () => {
    if (!current?.result.ok || current === loadingMore || current.result.value.nextCursor === null) return;
    setLoadingMore(current);
    setPageError(undefined);
    const next = await source.list(current.path, hidden, current.result.value.nextCursor);
    setLoadingMore((pending) => (pending === current ? undefined : pending));
    if (!next.ok) {
      setPageError({ column: current, error: next.error });
      return;
    }
    const previous = current.result.value;
    const paths = new Set(previous.entries.map((entry) => entry.path));
    const entries = [...previous.entries, ...next.value.entries.filter((entry) => !paths.has(entry.path))];
    setColumn((latest) =>
      latest === current ? { ...current, result: { ok: true, value: { ...next.value, entries } } } : latest,
    );
  };

  return {
    result: current?.result,
    retry: () => {
      setColumn(undefined);
      setAttempt((value) => value + 1);
    },
    more,
    loadingMore: current !== undefined && current === loadingMore,
    pageError: current !== undefined && pageError?.column === current ? pageError.error : undefined,
  };
};

export type BrowserColumn = ReturnType<typeof useColumn>;

export type BrowserChoice = {
  readonly path: string;
  readonly column: BrowserColumn | undefined;
  readonly prefix: string;
  readonly folders: readonly BrowserFolder[];
  readonly selected: string | undefined;
  readonly choice: string | undefined;
};
