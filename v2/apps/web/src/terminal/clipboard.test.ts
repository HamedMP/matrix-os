import { expect, it } from "vite-plus/test";
import { clipboardText } from "./clipboard";

it("decodes bounded UTF-8 clipboard writes and ignores queries, malformed data and other selections", () => {
  expect(clipboardText("c;4pyT")).toBe("✓");
  expect(clipboardText(";YQ==")).toBe("a");
  for (const data of ["c;?", "s;YQ==", "c;Y", "p;AA==", "c;/w==", "c;" + "A".repeat(350000)]) {
    expect(clipboardText(data)).toBeUndefined();
  }
});
