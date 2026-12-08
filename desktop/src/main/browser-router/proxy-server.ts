import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import type { RouteStream } from "./route-client";

/**
 * The local end of a routed partition (spec 2787 C2, "the local listener is not
 * an open door"): an HTTP proxy on 127.0.0.1 that answers only requests
 * carrying this run's random proxy credential, which Electron supplies to the
 * partition through the `login` event. HTTPS arrives as CONNECT, plain HTTP as
 * an absolute-form request; both become streams on the computer's route.
 */

const MAX_CONNECTIONS = 256;
const HEAD_LIMIT = 64 * 1024;

export interface RouteProxy {
  port: number;
  username: string;
  password: string;
  close(): Promise<void>;
}

function credentialMatches(header: string | undefined, expected: Buffer): boolean {
  if (!header?.startsWith("Basic ")) return false;
  const given = Buffer.from(header.slice(6).trim(), "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function parseTarget(authority: string, defaultPort: number): { host: string; port: number } | null {
  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]{1,253}):?(\d{1,5})?$/.exec(authority);
  if (!match) return null;
  const port = match[2] ? Number(match[2]) : defaultPort;
  if (port < 1 || port > 65_535) return null;
  return { host: match[1]!, port };
}

function pipe(stream: RouteStream, socket: Duplex): void {
  stream.onData = (data) => { if (!socket.destroyed) socket.write(data); };
  stream.onEnd = () => socket.end();
  stream.onClose = () => socket.destroy();
  socket.on("data", (chunk: Buffer) => stream.write(chunk));
  socket.on("end", () => stream.end());
  socket.on("close", () => stream.close());
  socket.on("error", (error: Error) => {
    console.warn("[browser-router] Proxy client socket failed:", error.name);
    stream.close();
  });
}

export async function startRouteProxy(open: (host: string, port: number) => Promise<RouteStream>): Promise<RouteProxy> {
  const username = "matrix";
  const password = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`${username}:${password}`);
  let connections = 0;

  const refuse = (socket: Duplex, status: string) => {
    if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  const askForCredential = (socket: Duplex) => {
    if (!socket.destroyed) socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"Matrix route\"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  };
  const admit = (request: IncomingMessage, socket: Duplex): boolean => {
    if (!credentialMatches(request.headers["proxy-authorization"], expected)) { askForCredential(socket); return false; }
    if (connections >= MAX_CONNECTIONS) { refuse(socket, "503 Service Unavailable"); return false; }
    connections += 1;
    socket.once("close", () => { connections -= 1; });
    return true;
  };

  const server: Server = createServer({ maxHeaderSize: HEAD_LIMIT }, (request, response) => {
    const socket = request.socket;
    if (!admit(request, socket)) return;
    let target: URL;
    try {
      target = new URL(request.url ?? "");
    } catch (error: unknown) {
      if (!(error instanceof TypeError)) throw error;
      refuse(socket, "400 Bad Request");
      return;
    }
    if (target.protocol !== "http:") { refuse(socket, "400 Bad Request"); return; }
    const parsed = parseTarget(target.host, 80);
    if (!parsed) { refuse(socket, "400 Bad Request"); return; }
    // The response is written raw from the route, so this handler never uses `response`.
    response.detachSocket?.(socket);
    void open(parsed.host, parsed.port).then((stream) => {
      const headers = Object.entries(request.headers)
        .filter(([name]) => !/^(proxy-authorization|proxy-connection|connection|keep-alive)$/i.test(name))
        .map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : value}`);
      stream.write(Buffer.from(`${request.method} ${target.pathname}${target.search} HTTP/1.1\r\n${headers.join("\r\n")}\r\nConnection: close\r\n\r\n`));
      stream.onData = (data) => { if (!socket.destroyed) socket.write(data); };
      stream.onEnd = () => socket.end();
      stream.onClose = () => socket.destroy();
      // Node hands us a chunked body already decoded; the forwarded header still says
      // chunked, so each piece is framed again (trailers are not forwarded).
      const chunked = /\bchunked\b/i.test(String(request.headers["transfer-encoding"] ?? ""));
      request.on("data", (chunk: Buffer) => {
        if (!chunked) { stream.write(chunk); return; }
        if (chunk.byteLength === 0) return;
        stream.write(Buffer.concat([Buffer.from(`${chunk.byteLength.toString(16)}\r\n`), chunk, Buffer.from("\r\n")]));
      });
      request.on("end", () => {
        if (chunked) stream.write(Buffer.from("0\r\n\r\n"));
        stream.end();
      });
      socket.on("close", () => stream.close());
    }, () => refuse(socket, "502 Bad Gateway"));
  });

  server.on("connect", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!admit(request, socket)) return;
    const parsed = parseTarget(request.url ?? "", 443);
    if (!parsed) { refuse(socket, "400 Bad Request"); return; }
    socket.pause();
    void open(parsed.host, parsed.port).then((stream) => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.byteLength > 0) stream.write(head);
      pipe(stream, socket);
      socket.resume();
    }, () => refuse(socket, "502 Bad Gateway"));
  });

  server.on("clientError", (error: Error, socket: Duplex) => {
    console.warn("[browser-router] Proxy client error:", error.name);
    socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Route proxy has no port");

  return {
    port: address.port,
    username,
    password,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
