import { expect, it } from "vite-plus/test";
import { graphicsStream, graphicsOsc } from "./graphics-stream";

it("keeps split APC frames in order without changing adjacent UTF-8 or CSI", () => {
  const input = new TextEncoder().encode("你\x1b[0m\x1b_Gf=24;AAAA\x1b\\好");
  for (let offset = 0; offset <= input.length; offset++) {
    const transform = graphicsStream(() => "!");
    const output = new Uint8Array([...transform(input.slice(0, offset)), ...transform(input.slice(offset))]);
    expect(new TextDecoder().decode(output)).toBe("你\x1b[0m\x1b]" + graphicsOsc + ";f=24;AAAA\x07!好");
  }
});
