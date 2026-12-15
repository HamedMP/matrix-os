import { expect, it } from "vite-plus/test";
import { locationOf, pathsOnLine } from "./links";

it("keeps coordinates out of paths and leaves web URLs to the web provider", () => {
  expect(pathsOnLine("at (src/view.tsx:17:8) https://example.com/a.ts ../a.rs:5.").map((x) => x.target)).toEqual([
    { path: "src/view.tsx", line: 17, column: 8 },
    { path: "../a.rs", line: 5, column: 1 },
  ]);
  expect(locationOf("file:///tmp/a%20b")).toEqual({ path: "/tmp/a b", line: 1, column: 1 });
  for (const text of [
    "javascript:alert(1)",
    "data:text/html,test",
    "https://user@site",
    "-bad.rs",
    "file:///tmp/%00",
    "test.ts:0",
  ])
    expect(locationOf(text)).toBeUndefined();
});

it("keeps quoted paths containing spaces together and maps coordinates to the right text", () => {
  const text = `at "src/Hello World.ts:12:8" and 'test dir/one.rs' ./two.c:1`;
  const links = pathsOnLine(text);
  expect(links.map((link) => link.target)).toEqual([
    { path: "src/Hello World.ts", line: 12, column: 8 },
    { path: "test dir/one.rs", line: 1, column: 1 },
    { path: "./two.c", line: 1, column: 1 },
  ]);
  for (const { raw, offset } of links) expect(text.slice(offset, offset + raw.length)).toBe(raw);
});
