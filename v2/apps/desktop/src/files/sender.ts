export type SenderEvent = {
  readonly senderFrame: { readonly url: string } | null;
  readonly sender: { readonly mainFrame: unknown };
};

export const isTrustedSender = (event: SenderEvent, isAppUrl: (url: string) => boolean) => {
  const frame = event.senderFrame;
  return frame !== null && frame === event.sender.mainFrame && isAppUrl(frame.url);
};
