/** A gateway-side inbox source: started once at startup, stopped on close. */
export interface GatewayInboxSource {
  readonly source: string;
  start(): void;
  close(): Promise<void>;
}
