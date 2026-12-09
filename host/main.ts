// Pocket Deck's host, on the station (the Mac with the Stream Deck): shows the chosen Stream Deck+ profiles and
// runs their plugins for this Mac's panel and for paired Macs' panels. Launched by the app, which talks to it over
// stdio (one JSON object per line): `hardware`, `openURL`, `pair`, `forgetPaired` and `profiles` in; `ready`,
// `profiles`, `pairing`, `paired` and `system` out. Logs go to stderr.
// `--active` hosts at once, without waiting for the app's hardware state (for development).

import { AttentionBoard, boardItems, readSources } from "deck-attention";
import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Deck } from "./deck.ts";
import { canonicalJson, isObject, objectField, parseJson, stringField } from "./guards.ts";
import { Pairing } from "./pairing.ts";
import { macExecutor } from "./builtins.ts";
import { BUILTINS_DIR, discoverPlugins, PLUGINS_DIR } from "./plugins.ts";
import { offeredProfiles, profileChoices, PROFILES_DIR, readStreamDeckProfiles, shownProfiles } from "./profiles.ts";
import { DEFAULT_PORT, PanelServer, tailscaleAddresses } from "./server.ts";
import { chooseProfiles, chosenProfiles, Store } from "./store.ts";

/** After the deck is unplugged, Stream Deck's own plugin copies step off the bus; ours take over after this. */
const HANDOVER_MS = 2000;
/** Plugins keep running this long after the last paired Mac's panel leaves, so a network blip doesn't restart them. */
const LINGER_MS = 60_000;
/** The Stream Deck app saves a profile as several files: read them again once it has finished. */
const PROFILES_SETTLE_MS = 500;
const TAILSCALE_CLIS = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];

const log = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);
const say = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);

const store = new Store();
const plugins = discoverPlugins(process.env.POCKET_DECK_PLUGINS_DIR ?? PLUGINS_DIR);
const profilesDir = process.env.POCKET_DECK_PROFILES_DIR ?? PROFILES_DIR;
/** The profiles offered: the user's own, and those plugins ship that the user has no copy of. */
const offerProfiles = () => offeredProfiles(readStreamDeckProfiles(profilesDir), plugins.flatMap((plugin) => plugin.profiles));
const offered = offerProfiles();
const shown = shownProfiles(offered, chosenProfiles());
const deck = new Deck({ profiles: shown, plugins, builtins: discoverPlugins(process.env.POCKET_DECK_BUILTINS_DIR ?? BUILTINS_DIR) }, store, {
  nodePath: process.execPath,
  log,
  executor: macExecutor((command) => say({ type: "system", command }), log),
  // HTML plugins run in the app's hidden web views; the app connects each page back to this deck.
  web: {
    start: (plugin) => say({ type: "webPlugin", action: "start", ...plugin }),
    stop: (uuid) => say({ type: "webPlugin", action: "stop", uuid })
  }
});
log(`Showing ${shown.map((profile) => profile.name).join(", ") || "no profiles"}; running ${deck.hosted.map((plugin) => plugin.name).join(", ") || "no plugins"}`);
await deck.listen();
const pairing = new Pairing(store);
const server = new PanelServer({
  deck,
  pairing,
  root: process.env.POCKET_DECK_UI_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "ui"),
  port: process.env.POCKET_DECK_PORT ? Number(process.env.POCKET_DECK_PORT) : DEFAULT_PORT,
  log,
  onRemotePanels: remotePanelsChanged,
  onPaired: (name) => say({ type: "paired", name }),
  startPairing
});
await server.start();
say({ type: "ready", socket: `ws://127.0.0.1:${server.port}/ui`, port: server.port });
say({ type: "profiles", profiles: profileChoices(offered, shown) });

// ---- Profiles edited in the Stream Deck app: shown as they are now, a moment after it saves them

let profilesRead = canonicalJson(shown);
let profilesSettle: NodeJS.Timeout | undefined;
function readProfilesAgain(): void {
  try {
    const offeredNow = offerProfiles();
    const shownNow = shownProfiles(offeredNow, chosenProfiles());
    const read = canonicalJson(shownNow);
    if (read === profilesRead) return;
    profilesRead = read;
    deck.reload(shownNow);
    say({ type: "profiles", profiles: profileChoices(offeredNow, shownNow) });
  } catch (error) {
    // Most likely caught mid-save: the next change reads them again.
    log(`Couldn't read the changed profiles: ${error instanceof Error ? error.message : String(error)}`);
  }
}
try {
  watch(profilesDir, { recursive: true }, () => {
    clearTimeout(profilesSettle);
    profilesSettle = setTimeout(readProfilesAgain, PROFILES_SETTLE_MS);
  }).on("error", (error) => log(`Stopped watching the profiles for changes: ${error.message}`));
} catch (error) {
  log(`Can't watch ${profilesDir} for profile changes: ${error instanceof Error ? error.message : String(error)}`);
}

// ---- When the plugins run

const forced = process.argv.includes("--active");
let hardware: boolean | undefined;
let useAnyway = false;
let handingOver = false;
let handover: NodeJS.Timeout | undefined;
let remotePanels = 0;
let linger: NodeJS.Timeout | undefined;

/**
 * The plugins run while no Stream Deck+ is connected, while a paired Mac's panel is (and a minute after),
 * or when the user asked. While the deck is connected, Stream Deck's copies own the bus and ours stay off it.
 */
function update(): void {
  const deckGone = hardware === false && !handingOver;
  deck.setPublishing(hardware !== true && !handingOver);
  deck.setActive(forced || deckGone || useAnyway || remotePanels > 0 || linger !== undefined);
}

function hardwareChanged(connected: boolean, anyway: boolean): void {
  if (connected !== hardware) log(connected ? "Stream Deck+ connected" : "No Stream Deck+ connected");
  if (hardware === true && !connected) {
    handingOver = true;
    clearTimeout(handover);
    handover = setTimeout(() => {
      handingOver = false;
      update();
    }, HANDOVER_MS);
  } else if (connected) {
    handingOver = false;
    clearTimeout(handover);
  }
  hardware = connected;
  useAnyway = anyway;
  update();
}

function remotePanelsChanged(count: number): void {
  if (count === 0 && remotePanels > 0) {
    linger = setTimeout(() => {
      linger = undefined;
      update();
    }, LINGER_MS);
  } else if (count > 0) {
    clearTimeout(linger);
    linger = undefined;
  }
  remotePanels = count;
  update();
}

// ---- The bus: a count for the menu bar, and a dot on the tab of each plugin with something waiting

const board = new AttentionBoard();
board.subscribe(() => {
  const sources = readSources();
  const items = boardItems(sources);
  const owners = new Set<string>();
  for (const item of items) {
    for (const plugin of deck.hosted) {
      const handles = sources.find((source) => source.source === plugin.uuid)?.handles ?? {};
      if (item.source === plugin.uuid || item.source in handles) owners.add(plugin.uuid);
    }
  }
  deck.setAttention(owners, items.length, items.some((item) => item.level === "needs-you" || item.level === "failed"));
});
board.start();

// ---- Pairing

/** This Mac's Tailscale names (without the tailnet), for telling the other Mac what to connect to. */
function tailscaleNames(): Promise<string[]> {
  return new Promise((resolve) => {
    const attempt = (index: number) => {
      const cli = TAILSCALE_CLIS[index];
      if (!cli) return resolve([]);
      execFile(cli, ["status", "--json"], { timeout: 3000 }, (error, stdout) => {
        const status = error ? undefined : parseJson(stdout);
        const self = isObject(status) ? objectField(status, "Self") : undefined;
        const name = self ? stringField(self, "DNSName")?.split(".")[0] : undefined;
        if (name) resolve([name]);
        else attempt(index + 1);
      });
    };
    attempt(0);
  });
}

async function startPairing(): Promise<object> {
  const { code, expires } = pairing.start();
  const message = { type: "pairing", code, expires: expires.toISOString(), addresses: tailscaleAddresses(), names: await tailscaleNames() };
  say(message);
  return message;
}

// ---- The app

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message = parseJson(line);
    if (!isObject(message)) return;
    switch (message.type) {
      case "hardware":
        if (typeof message.connected === "boolean") hardwareChanged(message.connected, message.useAnyway === true);
        return;
      case "openURL": {
        const url = stringField(message, "url");
        if (url) deck.deliverLink(url);
        return;
      }
      case "pair":
        void startPairing();
        return;
      case "forgetPaired":
        pairing.forget();
        server.revokeRemote();
        log("Forgot every paired Mac");
        return;
      case "profiles": {
        // A new choice: saved, then the host stops and the app starts it again with those profiles.
        const ids = Array.isArray(message.ids) ? message.ids.filter((id): id is string => typeof id === "string") : undefined;
        if (!ids) return;
        chooseProfiles(ids);
        void shutdown(`showing ${ids.length} profile${ids.length === 1 ? "" : "s"} from now on`);
        return;
      }
      case "webPluginFailed": {
        const uuid = stringField(message, "uuid");
        if (uuid) log(`${uuid}'s page didn't start: ${stringField(message, "error") ?? "no reason given"}`);
        return;
      }
    }
  })
  // The app is gone (quit, crash or kill): don't outlive it.
  .on("close", () => void shutdown("stdin closed"));

update();

let stopping = false;
async function shutdown(reason: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`Stopping: ${reason}`);
  board.close();
  server.close();
  await deck.close();
  store.flush();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
