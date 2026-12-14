const encoder = new TextEncoder();
const sequences = ["", "\x1b[?25l", "\x1b[?25h\x1b[?25l"].map((cursor) =>
  encoder.encode(`\x1b7\x1b[r\x1b8${cursor}\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[<u\x1b[>5u\x1b[>4;2m`),
);

// Claude restores the old cursor immediately after resetting the scroll region.
// Match the complete startup negotiation, even when it spans transport frames.
export const freshScreen = () => {
  const positions = new Uint8Array(sequences.length);
  return (data: Uint8Array, rows: number) => {
    let at = 0;
    while (at < data.length) {
      if (!positions.some(Boolean)) {
        at = data.indexOf(27, at);
        if (at < 0) break;
      }
      const byte = data[at++];
      for (const [index, seq] of sequences.entries()) {
        const next = byte === seq[positions[index] ?? 0] ? (positions[index] ?? 0) + 1 : byte === 27 ? 1 : 0;
        positions[index] = next;
        if (next !== seq.length) continue;
        positions.fill(0);
        const home = encoder.encode("\n".repeat(rows) + "\x1b[H");
        const output = new Uint8Array(data.length + home.length);
        output.set(data.subarray(0, at));
        output.set(home, at);
        output.set(data.subarray(at), at + home.length);
        return output;
      }
    }
    return data;
  };
};
