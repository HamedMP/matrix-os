const encoder = new TextEncoder();
const decoder = new TextDecoder();
const maxCommand = 8192;
export const graphicsOsc = 6975;

// xterm does not expose APC handlers. Route Kitty frames through its ordered
// OSC parser, preserving ordinary byte runs (including partial UTF-8).
export const graphicsStream = (advance: (control: string) => string) => {
  let carry = new Uint8Array();
  return (input: Uint8Array) => {
    if (!carry.length && !input.includes(27)) return input;
    let bytes = input;
    if (carry.length) {
      bytes = new Uint8Array(carry.length + input.length);
      bytes.set(carry);
      bytes.set(input, carry.length);
      carry = new Uint8Array();
    }
    const parts: Uint8Array[] = [];
    let from = 0;
    for (let i = bytes.indexOf(27); i >= 0; i = bytes.indexOf(27, i + 1)) {
      if (i + 1 < bytes.length && bytes[i + 1] !== 95) continue;
      if (i + 2 < bytes.length && bytes[i + 2] !== 71) continue;
      const end = bytes.indexOf(27, i + 3);
      if ((end < 0 ? bytes.length : end) - i > maxCommand) continue;
      if (end === -1 || end + 1 === bytes.length) {
        carry = bytes.slice(i);
        bytes = bytes.subarray(0, i);
        break;
      }
      if (bytes[end + 1] !== 92) continue;
      const data = decoder.decode(bytes.subarray(i + 3, end));
      if (!/^[a-zA-Z0-9,=_+;/.-]*$/.test(data)) continue;
      parts.push(bytes.subarray(from, i), encoder.encode("\x1b]" + graphicsOsc + ";" + data + "\x07" + advance(data)));
      from = end + 2;
      i = end + 1;
    }
    if (!parts.length) return bytes;
    parts.push(bytes.subarray(from));
    const output = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      output.set(part, offset);
      offset += part.length;
    }
    return output;
  };
};
