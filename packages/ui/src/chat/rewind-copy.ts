/** "Rewound N messages", shared by the rewind marker and the hosts' keyboard-revert toast. */
export function rewoundMessagesLabel(hiddenMessages: number): string {
  return `Rewound ${hiddenMessages} ${hiddenMessages === 1 ? "message" : "messages"}`;
}
