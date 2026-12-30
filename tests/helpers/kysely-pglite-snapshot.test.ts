import { KyselyPGlite } from "kysely-pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as original from "../../node_modules/kysely-pglite/dist/index.js";

type Engine = InstanceType<typeof KyselyPGlite>;
const engines: Engine[] = [];
const own = (engine: Engine) => { engines.push(engine); return engine; };
afterEach(async () => {
  vi.restoreAllMocks();
  for (const engine of engines.splice(0)) await engine.client.close();
});

const describeServer = async (engine: Engine) => ({
  settings: (await engine.client.query("SELECT name, setting FROM pg_settings ORDER BY name")).rows,
  databases: (await engine.client.query("SELECT datname, encoding, datcollate, datctype FROM pg_database ORDER BY datname")).rows,
  tables: (await engine.client.query("SELECT schemaname, tablename FROM pg_tables ORDER BY 1, 2")).rows,
  extensions: (await engine.client.query("SELECT extname, extversion FROM pg_extension ORDER BY 1")).rows,
});

describe("kysely-pglite test alias", () => {
  it("restores engines that match a cold start and share nothing", async () => {
    const cold = own(await original.KyselyPGlite.create());
    const coldStart = vi.spyOn(original.KyselyPGlite, "create");
    const [first, second] = [own(await KyselyPGlite.create()), own(await KyselyPGlite.create())];

    expect(await describeServer(first)).toEqual(await describeServer(cold));
    expect(coldStart.mock.calls.at(-1)?.[0]).toEqual({ loadDataDir: expect.any(Blob) });

    await first.client.exec("CREATE TABLE isolated (id SERIAL PRIMARY KEY); INSERT INTO isolated DEFAULT VALUES");
    expect((await second.client.query("SELECT to_regclass('public.isolated') AS found")).rows).toEqual([{ found: null }]);
  }, 60_000);

  it("passes explicit options through untouched", async () => {
    const create = vi.spyOn(original.KyselyPGlite, "create");
    const options = { relaxedDurability: true };
    own(await KyselyPGlite.create(options));

    expect(create).toHaveBeenCalledExactlyOnceWith(options);
  }, 60_000);
});
