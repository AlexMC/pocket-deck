// Panels connect here: this Mac's own panel over loopback, and paired Macs over Tailscale. One port,
// listening on 127.0.0.1 and on each of the Mac's Tailscale addresses, and nowhere else.

import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, normalize } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { Deck } from "./deck.ts";
import { isObject, numberField, parseJson, stringField } from "./guards.ts";
import { DIAL_COUNT, KEY_COUNT, UNAUTHORIZED, type HostMessage, type UiMessage } from "./messages.ts";
import type { Pairing } from "./pairing.ts";

export const DEFAULT_PORT = 47821;
const RESCAN_MS = 30_000;
const HEARTBEAT_MS = 10_000;
/** Pings a panel may leave unanswered before its connection counts as dead and is dropped. */
const MISSED_PONGS = 3;
const ALIVE = JSON.stringify({ type: "alive" } satisfies HostMessage);
const MAX_BODY = 4096;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};

type Options = {
  deck: Deck;
  pairing: Pairing;
  /** The UI files, served to loopback only (the app ships its own copy; this is for development). */
  root: string;
  port: number;
  log: (line: string) => void;
  onRemotePanels: (count: number) => void;
  onPaired: (name: string) => void;
  /** Starts pairing, as the menu's Pair a Mac… does, and returns what to type on the other Mac. */
  startPairing: () => Promise<object>;
  /** How often panels hear from the host and get pinged; tests shorten it. */
  heartbeatMs?: number;
};

export class PanelServer {
  port = 0;
  private readonly servers = new Map<string, Server>();
  private readonly sockets = new WebSocketServer({ noServer: true });
  private readonly remote = new Set<WebSocket>();
  /** Every attached panel, with how many pings in a row it has left unanswered. */
  private readonly panels = new Map<WebSocket, number>();
  private readonly options: Options;
  private rescan: NodeJS.Timeout | undefined;
  private heartbeat: NodeJS.Timeout | undefined;

  constructor(options: Options) {
    this.options = options;
  }

  async start(): Promise<void> {
    this.port = await this.listen("127.0.0.1", this.options.port);
    await this.scan();
    this.rescan = setInterval(() => void this.scan(), RESCAN_MS);
    this.rescan.unref();
    this.heartbeat = setInterval(() => this.beat(), this.options.heartbeatMs ?? HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  /** Disconnects every paired Mac's panel, after their tokens were revoked. */
  revokeRemote(): void {
    for (const ws of this.remote) ws.close(UNAUTHORIZED, "This Mac is no longer paired");
  }

  close(): void {
    clearInterval(this.rescan);
    clearInterval(this.heartbeat);
    for (const socket of this.sockets.clients) socket.close();
    for (const server of this.servers.values()) server.close();
  }

  /**
   * Tells every panel the host is alive, and drops a panel that stopped answering pings. A connection to a Mac
   * that slept or left the network can stay open on both ends with nothing flowing: the panel watches for the
   * "alive" message to notice, and the ping lets this side close it too, so the paired-Mac count stays true.
   */
  private beat(): void {
    for (const [ws, missed] of this.panels) {
      if (missed >= MISSED_PONGS) {
        ws.terminate();
        continue;
      }
      this.panels.set(ws, missed + 1);
      ws.ping();
      ws.send(ALIVE);
    }
  }

  /** Follows Tailscale coming up, going down, or changing address. */
  private async scan(): Promise<void> {
    const wanted = new Set(tailscaleAddresses());
    for (const [address, server] of this.servers) {
      if (address === "127.0.0.1" || wanted.has(address)) continue;
      server.close();
      this.servers.delete(address);
      this.options.log(`Stopped listening on ${address}`);
    }
    for (const address of wanted) {
      if (this.servers.has(address)) continue;
      try {
        await this.listen(address, this.port);
        this.options.log(`Listening for paired Macs on ${address}:${this.port}`);
      } catch (error) {
        this.options.log(`Can't listen on ${address}:${this.port}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private listen(address: string, port: number): Promise<number> {
    const server = createServer((request, response) => void this.request(request, response));
    server.on("upgrade", (request, socket, head) => this.upgrade(request, socket, head));
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, address, () => {
        server.off("error", reject);
        server.on("error", (error) => this.options.log(`Server on ${address}: ${error.message}`));
        this.servers.set(address, server);
        const bound = server.address();
        resolve(typeof bound === "object" && bound ? bound.port : port);
      });
    });
  }

  private async request(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "POST" && url.pathname === "/pair") return this.pair(request, response);
    // From this Mac only (a shell, or SSH when you're away): no CORS headers, so web pages can't read the code.
    if (request.method === "POST" && url.pathname === "/pair/start" && isLoopback(request.socket.remoteAddress)) {
      response.writeHead(200, { "content-type": "application/json" }).end(`${JSON.stringify(await this.options.startPairing())}\n`);
      return;
    }
    if (!isLoopback(request.socket.remoteAddress) || request.method !== "GET") {
      response.writeHead(404).end();
      return;
    }
    const root = this.options.root;
    const path = normalize(decodeURIComponent(url.pathname));
    const file = join(root, path === "/" ? "index.html" : path);
    if (!file.startsWith(root)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  }

  private async pair(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = parseJson(await readBody(request));
    const code = isObject(body) ? stringField(body, "code") : undefined;
    const name = (isObject(body) ? stringField(body, "name") : undefined) ?? "A Mac";
    const token = code ? this.options.pairing.redeem(code, name) : undefined;
    if (!token) {
      this.options.log(`Pairing refused for ${request.socket.remoteAddress}`);
      response.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "Wrong or expired code" }));
      return;
    }
    this.options.log(`Paired ${name}`);
    this.options.onPaired(name);
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ token }));
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/ui" || !allowedOrigin(request.headers.origin)) {
      socket.destroy();
      return;
    }
    const local = isLoopback(request.socket.remoteAddress);
    const name = local ? "this Mac" : this.options.pairing.verify(url.searchParams.get("token"));
    this.sockets.handleUpgrade(request, socket, head, (ws) => {
      if (!name) {
        this.options.log(`Refused a panel from ${request.socket.remoteAddress}: not paired`);
        ws.close(UNAUTHORIZED, "This Mac isn't paired");
        return;
      }
      this.attach(ws, name, !local);
    });
  }

  private attach(ws: WebSocket, name: string, remote: boolean): void {
    const { deck, log } = this.options;
    log(`Panel connected: ${name}`);
    this.panels.set(ws, 0);
    ws.on("pong", () => this.panels.set(ws, 0));
    ws.send(JSON.stringify({ type: "snapshot", snapshot: deck.snapshot() }));
    const unsubscribe = deck.subscribe((message) => ws.send(JSON.stringify(message)));
    ws.on("message", (data) => {
      const message = parseUiMessage(parseJson(String(data)));
      if (message) handle(deck, message);
    });
    if (remote) {
      this.remote.add(ws);
      this.options.onRemotePanels(this.remote.size);
    }
    ws.on("close", () => {
      this.panels.delete(ws);
      unsubscribe();
      log(`Panel disconnected: ${name}`);
      if (this.remote.delete(ws)) this.options.onRemotePanels(this.remote.size);
    });
  }
}

function handle(deck: Deck, message: UiMessage): void {
  switch (message.type) {
    case "key":
      return deck.key(message.index, message.down);
    case "dialRotate":
      return deck.dialRotate(message.index, message.ticks);
    case "dialPress":
      return deck.dialPress(message.index, message.down);
    case "touch":
      return deck.touch(message.index, message.hold, message.x, message.y);
    case "profile":
      return deck.selectProfile(message.id);
    case "page":
      return deck.selectPage(message.index);
  }
}

/** The Mac's Tailscale IPv4 addresses (100.64.0.0/10). */
export function tailscaleAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry !== undefined && entry.family === "IPv4" && isTailscale(entry.address))
    .map((entry) => entry?.address ?? "");
}

export function isTailscale(address: string): boolean {
  const [first, second] = address.split(".").map(Number);
  return first === 100 && second >= 64 && second <= 127;
}

function isLoopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/**
 * Panels are the app's own pages (file:// or no origin) or, in development, pages served here. Any other web
 * page a browser on this Mac happens to show must not reach the deck.
 */
export function allowedOrigin(origin: string | undefined): boolean {
  if (origin === undefined || origin === "null" || origin.startsWith("file://")) return true;
  try {
    const { hostname } = new URL(origin);
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > MAX_BODY) request.destroy();
    });
    request.on("end", () => resolve(body));
    request.on("close", () => resolve(body));
  });
}

export function parseUiMessage(value: unknown): UiMessage | undefined {
  if (!isObject(value)) return undefined;
  const index = numberField(value, "index");
  const keyIndex = index !== undefined && Number.isInteger(index) && index >= 0 && index < KEY_COUNT ? index : undefined;
  const dialIndex = keyIndex !== undefined && keyIndex < DIAL_COUNT ? keyIndex : undefined;
  switch (value.type) {
    case "key":
      return keyIndex !== undefined && typeof value.down === "boolean" ? { type: "key", index: keyIndex, down: value.down } : undefined;
    case "dialRotate": {
      const ticks = numberField(value, "ticks");
      return dialIndex !== undefined && ticks !== undefined && Number.isInteger(ticks) && ticks !== 0 ? { type: "dialRotate", index: dialIndex, ticks } : undefined;
    }
    case "dialPress":
      return dialIndex !== undefined && typeof value.down === "boolean" ? { type: "dialPress", index: dialIndex, down: value.down } : undefined;
    case "touch": {
      const x = numberField(value, "x");
      const y = numberField(value, "y");
      return dialIndex !== undefined && typeof value.hold === "boolean" && x !== undefined && y !== undefined
        ? { type: "touch", index: dialIndex, hold: value.hold, x, y }
        : undefined;
    }
    case "profile": {
      const id = stringField(value, "id");
      return id ? { type: "profile", id } : undefined;
    }
    case "page":
      // Any page index; the deck ignores one the current profile doesn't have.
      return index !== undefined && Number.isInteger(index) && index >= 0 ? { type: "page", index } : undefined;
    default:
      return undefined;
  }
}
