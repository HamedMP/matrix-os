import { expect, it } from "vitest";
import { studioScopeToken } from "@matrix-os/ui/studio/model";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { webBuiltinWindowPath, webWindowRef } from "../../shell/src/components/studio/web-studio-model";

it("opens two persisted Spaces as independent restorable tabs", () => {
  const ref = (id: string): StudioTabRef => ({
    kind: "builtin", computerId: "computer:primary", path: "__space__", params: { space: studioScopeToken(`user:${id}`) },
  });
  const a = ref("aece5f74-e9ba-494d-b3c9-467139e61f55");
  const b = ref("81dda00e-ab80-4829-a7be-f3e34a4f15db");
  const paths = [webBuiltinWindowPath(a), webBuiltinWindowPath(b)];
  expect(paths[0]).not.toBe(paths[1]);
  expect(paths.map((path) => webWindowRef(path, "computer:primary"))).toEqual([a, b]);
  expect(webWindowRef("__space__:not-a-space", "computer:primary")).toBeNull();
});
