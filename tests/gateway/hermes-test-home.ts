import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A disposable test-owned Matrix home with no Hermes install, as on CI. The Hermes adapter resolves `<home>/.hermes`
// before the fake spawn, so a host whose real /home/matrix/home belongs to another account must not decide a suite.
// Call at module scope: the home is removed after the calling test file finishes.
export function useDisposableHermesHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "matrix-hermes-home-")));
  afterAll(() => { rmSync(home, { recursive: true, force: true }); });
  return home;
}
