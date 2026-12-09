// Serves the skin prototypes and relays a Pocket Deck host's panel feed, one way, so another device (a phone,
// through `peek`) can watch the live decks without reaching the host itself. Nothing the page sends goes upstream.
//
//   PORT=4180 TARGET=ws://127.0.0.1:47821/ui node prototypes/skins/serve.mjs

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

const port = Number(process.env.PORT ?? 4180);
const target = process.env.TARGET ?? "ws://127.0.0.1:47821/ui";

const pages = { "/": "index.html", "/index.html": "index.html", "/v2": "v2.html", "/v2.html": "v2.html" };

const server = createServer(async (request, response) => {
  const page = pages[new URL(request.url ?? "/", "http://localhost").pathname];
  if (!page) {
    response.writeHead(404).end();
    return;
  }
  const body = await readFile(new URL(`./${page}`, import.meta.url));
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(body);
});

new WebSocketServer({ server, path: "/ui" }).on("connection", (client) => {
  const upstream = new WebSocket(target);
  upstream.on("message", (data) => {
    if (client.readyState === WebSocket.OPEN) client.send(String(data));
  });
  upstream.on("close", () => client.close());
  upstream.on("error", () => client.close());
  client.on("close", () => upstream.close());
});

server.listen(port, "127.0.0.1", () => console.log(`Skins on http://127.0.0.1:${port}/, relaying ${target}`));
