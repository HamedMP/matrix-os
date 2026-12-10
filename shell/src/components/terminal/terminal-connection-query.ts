interface TerminalConnectionQueryInput {
  terminalRef: { workspaceId: string; tabId: string };
  fromSeq: number;
  mobile: boolean;
  chatId?: string;
  lease?: "exclusive" | "observe" | null;
  size?: { cols: number; rows: number } | null;
}

/** Keep Terminal WebSocket capability requests together as the protocol grows. */
export function buildTerminalConnectionQuery(input: TerminalConnectionQueryInput) {
  return {
    workspaceId: input.terminalRef.workspaceId,
    tabId: input.terminalRef.tabId,
    fromSeq: String(input.fromSeq),
    client: input.mobile ? "mobile" : "browser",
    inputCapability: "binary-input-v1",
    scrollCapability: "native-scroll-v1",
    // Credit flow control (spec 2772 P7); a gateway without it ignores the parameter.
    creditCapability: "credit-v1",
    ...(input.chatId ? { chat: input.chatId } : {}),
    ...(input.lease ? { lease: input.lease } : {}),
    ...(input.size ? { cols: String(input.size.cols), rows: String(input.size.rows) } : {}),
  };
}
