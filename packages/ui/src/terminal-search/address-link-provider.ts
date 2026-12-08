// xterm link provider for terminal addresses in output (spec 2772 S3, C1).
// Links attach only: activating one calls `attach`, never writes to any terminal.
import { findTerminalAddresses } from "@matrix-os/contracts/terminal-search";

/** The slice of xterm's buffer this provider reads. */
export interface AddressLinkBuffer {
  buffer: { active: { getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined } };
}

export interface AddressLinkRange {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

export interface AddressLink {
  range: AddressLinkRange;
  text: string;
  decorations: { underline: boolean; pointerCursor: boolean };
  activate(event: MouseEvent, text: string): void;
  hover?(event: MouseEvent, text: string): void;
  leave?(event: MouseEvent, text: string): void;
}

export interface AddressLinkOptions<T> {
  /** The terminal an address names, or undefined (unknown addresses are not links). */
  resolve(address: string): T | undefined;
  attach(target: T, address: string): void;
  hover?(target: T, address: string, event: MouseEvent): void;
  leave?(target: T, address: string, event: MouseEvent): void;
}

export function createTerminalAddressLinkProvider<T>(terminal: AddressLinkBuffer, options: AddressLinkOptions<T>) {
  return {
    provideLinks(bufferLineNumber: number, callback: (links: AddressLink[] | undefined) => void): void {
      const line = terminal.buffer.active.getLine(bufferLineNumber - 1)?.translateToString(true);
      if (!line) { callback(undefined); return; }
      const links: AddressLink[] = [];
      for (const hit of findTerminalAddresses(line)) {
        const target = options.resolve(hit.address);
        if (target === undefined) continue;
        links.push({
          range: { start: { x: hit.start + 1, y: bufferLineNumber }, end: { x: hit.end, y: bufferLineNumber } },
          text: hit.address,
          decorations: { underline: true, pointerCursor: true },
          activate: () => options.attach(target, hit.address),
          ...(options.hover ? { hover: (event: MouseEvent) => options.hover!(target, hit.address, event) } : {}),
          ...(options.leave ? { leave: (event: MouseEvent) => options.leave!(target, hit.address, event) } : {}),
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  };
}
