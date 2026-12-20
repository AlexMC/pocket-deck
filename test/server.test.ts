import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import WebSocket from "ws";
import type { Executor } from "../host/builtins.ts";
import { Deck } from "../host/deck.ts";
import { Pairing } from "../host/pairing.ts";
import { PanelServer } from "../host/server.ts";
import { Store } from "../host/store.ts";

const root = mkdtempSync(join(tmpdir(), "pocket-deck-server-"));
after(() => rmSync(root, { recursive: true, force: true }));

const executor: Executor = {
  open: () => {},
  system: () => {},
  volume: async () => undefined,
  changeVolume: async () => {},
  toggleMute: async () => {},
  streamDeckGlobalSettings: async () => undefined
};

// The beat runs on the real clock, shortened: what's tested is ping frames over real sockets, which fake timers
// would not drive. The test awaits the drop itself; the timeout only bounds a failure.
test("panels hear from the host every beat, and a panel that stops answering pings is dropped", { timeout: 5000 }, async () => {
  const store = new Store(root);
  const lines: string[] = [];
  // Not Promise.withResolvers: tsconfig's lib is ES2023, shared with the panel UI that targets Safari 17.
  let droppedByHost = () => {};
  const hostDropped = new Promise<void>((resolve) => (droppedByHost = resolve));
  const deck = new Deck({ profiles: [], plugins: [], builtins: [] }, store, { nodePath: process.execPath, executor, log: () => {} });
  const server = new PanelServer({
    deck,
    pairing: new Pairing(store),
    root,
    port: 0,
    log: (line) => {
      lines.push(line);
      if (line.startsWith("Panel disconnected")) droppedByHost();
    },
    onRemotePanels: () => {},
    onPaired: () => {},
    startPairing: async () => ({}),
    heartbeatMs: 40
  });
  await server.start();
  try {
    const url = `ws://127.0.0.1:${server.port}/ui`;
    // A live panel: its WebSocket answers pings, as a browser's does.
    const live = new WebSocket(url);
    const heard: string[] = [];
    live.on("message", (data) => heard.push(JSON.parse(String(data)).type));
    // A panel on a Mac that went to sleep: connected, but nothing answers.
    const asleep = new WebSocket(url, { autoPong: false });
    await Promise.all([once(live, "open"), once(asleep, "open")]);

    const [[code]] = await Promise.all([once(asleep, "close"), hostDropped]);

    assert.equal(code, 1006, "dropped without a closing handshake, as a dead link must be");
    assert.equal(live.readyState, WebSocket.OPEN, "the panel that answers stays connected");
    assert.equal(heard[0], "snapshot");
    assert.ok(heard.filter((type) => type === "alive").length >= 3, `alive messages heard: ${heard.join(", ")}`);
    assert.equal(lines.filter((line) => line.startsWith("Panel disconnected")).length, 1);
    live.close();
  } finally {
    server.close();
  }
});
