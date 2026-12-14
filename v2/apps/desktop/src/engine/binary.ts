import { access, constants } from "node:fs/promises";
import path from "node:path";

export type CoreLocation = { readonly binary: string; readonly env: NodeJS.ProcessEnv };

export type LocateOptions = {
  readonly packaged: boolean;
  readonly resourcesPath: string;
  readonly appDir: string;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
};

const absolute = (value: string | undefined) => (value && path.isAbsolute(value) ? value : undefined);

const executable = async (file: string) => {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EACCES")) return false;
    throw error;
  }
};

const appOnly = /^(?:ELECTRON_|NODE_|npm_|VITE_|MOS_|MATRIX_|CHROME_DESKTOP$|GOOGLE_)/;

const coreEnv = (options: LocateOptions): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(options.env)) if (!appOnly.test(name)) env[name] = value;
  const profile = absolute(options.env.MATRIX_CORE_HOME);
  if (profile) env.MATRIX_CORE_HOME = profile;
  else if (!options.packaged) env.MATRIX_CORE_HOME = path.join(options.home, "matrix-os-dev");
  const cache = absolute(options.env.MATRIX_ENGINE_CACHE);
  if (cache && !options.packaged) env.MATRIX_ENGINE_CACHE = cache;
  return env;
};

export const locateCore = async (options: LocateOptions): Promise<CoreLocation | null> => {
  const override = options.packaged ? undefined : absolute(options.env.MATRIX_CORE_BIN);
  const binary =
    override ??
    (options.packaged
      ? path.join(options.resourcesPath, "engine", "matrix-core")
      : path.resolve(options.appDir, "../../../target/debug/matrix-core"));
  if (!(await executable(binary))) return null;
  return { binary, env: coreEnv(options) };
};
