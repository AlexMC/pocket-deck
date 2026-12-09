import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Deck } from "../host/deck.ts";
import { isObject, parseJson, type JsonObject } from "../host/guards.ts";
import type { Snapshot } from "../host/messages.ts";
import { discoverPlugins, readProfile } from "../host/plugins.ts";
import { choosePlugins, chosenPlugins, Store } from "../host/store.ts";
import { allowedOrigin, isTailscale, parseUiMessage } from "../host/server.ts";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixture-plugin.js");
const UUID = "test.plugin";
const root = mkdtempSync(join(tmpdir(), "pocket-deck-test-"));
const lines: string[] = [];
let deck: Deck;
let store: Store;

/** Writes a .streamDeckProfile zip: a header naming the current page, and that page's actions. */
function writeProfile(pluginDir: string, name: string, actions: Record<string, { controller: string; uuid: string; settings: object }>): void {
  const staging = mkdtempSync(join(root, "profile-"));
  const page = join(staging, "P.sdProfile/Profiles/ABCD");
  mkdirSync(page, { recursive: true });
  writeFileSync(join(staging, "P.sdProfile/manifest.json"), JSON.stringify({ Name: `${name}+`, Pages: { Current: "abcd" } }));
  const controllers = ["Keypad", "Encoder"].map((type) => ({
    Type: type,
    Actions: Object.fromEntries(Object.entries(actions).filter(([, action]) => action.controller === type).map(([position, action]) => [position, { UUID: action.uuid, Settings: action.settings }]))
  }));
  writeFileSync(join(page, "manifest.json"), JSON.stringify({ Controllers: controllers }));
  mkdirSync(join(pluginDir, "profiles"), { recursive: true });
  execFileSync("zip", ["-qr", join(pluginDir, `profiles/${name}.streamDeckProfile`), "P.sdProfile"], { cwd: staging });
}

/** Waits for a condition, rechecked whenever the plugin logs or the deck reports a change; node:test times the wait out. */
const waiters = new Set<{ what: string; check: () => boolean }>();
function until<T>(check: () => T | undefined | false, what: string): Promise<T> {
  return new Promise((resolve) => {
    const waiter = {
      what,
      check: () => {
        const value = check();
        if (!value) return false;
        waiters.delete(waiter);
        resolve(value);
        return true;
      }
    };
    if (!waiter.check()) waiters.add(waiter);
  });
}
function changed(): void {
  for (const waiter of [...waiters]) waiter.check();
}
const TIMEOUT = { timeout: 15_000 };

/** Payloads of the events the fake plugin received, oldest first. */
function received(event: string): JsonObject[] {
  return lines
    .filter((line) => line.includes("EVENT "))
    .map((line) => parseJson(line.slice(line.indexOf("EVENT ") + 6)))
    .filter((message): message is JsonObject => isObject(message) && message.event === event)
    .map((message) => (isObject(message.payload) ? message.payload : {}));
}

let snapshot: Snapshot;

before(async () => {
  const pluginDir = join(root, "plugins", `${UUID}.sdPlugin`);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "manifest.json"), JSON.stringify({
    UUID,
    Name: "Test",
    Version: "1.0.0.0",
    CodePath: FIXTURE,
    Actions: [
      { UUID: `${UUID}.key`, Name: "Key", Controllers: ["Keypad"] },
      { UUID: `${UUID}.dial`, Name: "Dial", Controllers: ["Encoder"], Encoder: { TriggerDescription: { Rotate: "Turn", Push: "Press" } } }
    ],
    Profiles: [{ Name: "profiles/One", DeviceType: 7 }, { Name: "profiles/Two", DeviceType: 7 }, { Name: "profiles/Mini", DeviceType: 0 }]
  }));
  writeProfile(pluginDir, "One", {
    "3,1": { controller: "Keypad", uuid: `${UUID}.key`, settings: { name: "seven" } },
    "2,0": { controller: "Encoder", uuid: `${UUID}.dial`, settings: {} }
  });
  writeProfile(pluginDir, "Two", { "0,0": { controller: "Keypad", uuid: `${UUID}.key`, settings: { name: "zero" } } });
  // Two plugins it can't run: an HTML plugin, and a Node plugin with no Stream Deck+ profile.
  for (const [uuid, codePath, profiles] of [["html.plugin", "index.html", [{ Name: "profiles/One", DeviceType: 7 }]], ["mini.plugin", "bin/plugin.js", [{ Name: "profiles/Mini", DeviceType: 0 }]]] as const) {
    mkdirSync(join(root, "plugins", `${uuid}.sdPlugin`), { recursive: true });
    writeFileSync(join(root, "plugins", `${uuid}.sdPlugin`, "manifest.json"), JSON.stringify({ UUID: uuid, Name: uuid, CodePath: codePath, Actions: [], Profiles: profiles }));
  }

  const plugins = discoverPlugins(join(root, "plugins"));
  store = new Store(join(root, "state"));
  deck = new Deck(plugins, store, {
    nodePath: process.execPath,
    log: (line) => {
      lines.push(line);
      changed();
    }
  });
  deck.subscribe((message) => {
    if (message.type === "snapshot") snapshot = message.snapshot;
    else if (message.type === "key") snapshot.keys[message.index] = message.key;
    else if (message.type === "dial") snapshot.dials[message.index] = message.dial;
    changed();
  });
  await deck.listen();
  deck.setActive(true);
});

test("finds the installed plugins it can run, and keeps the choice of which to host", () => {
  assert.deepEqual(discoverPlugins(join(root, "plugins")).map((plugin) => plugin.uuid), [UUID]);
  const dir = join(root, "choice");
  // No choice yet: it hosts every plugin it can run.
  assert.equal(chosenPlugins(dir), null);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ kept: true }));
  choosePlugins(["b.plugin", "a.plugin", "b.plugin"], dir);
  assert.deepEqual(chosenPlugins(dir), ["a.plugin", "b.plugin"]);
  const config = parseJson(readFileSync(join(dir, "config.json"), "utf8"));
  assert.ok(isObject(config) && config.kept === true, "the rest of config.json is kept");
  // Choosing none is a choice: no plugins, not all of them.
  choosePlugins([], dir);
  assert.deepEqual(chosenPlugins(dir), []);
});

test("reads a profile zipped on Windows, whose entries are named with backslashes", () => {
  const staging = mkdtempSync(join(root, "windows-"));
  // On a Mac a backslash is an ordinary character in a file name: these flat files zip to Windows-style entries.
  writeFileSync(join(staging, "W.sdProfile\\manifest.json"), JSON.stringify({ Name: "Windows+", Pages: { Current: "elsewhere" } }));
  writeFileSync(join(staging, "W.sdProfile\\Profiles\\PAGE\\manifest.json"), JSON.stringify({
    Controllers: [{ Type: "Keypad", Actions: { "1,0": { UUID: "w.key", Settings: { name: "one" } } } }]
  }));
  const file = join(root, "windows.streamDeckProfile");
  execFileSync("zip", ["-q", file, "W.sdProfile\\manifest.json", "W.sdProfile\\Profiles\\PAGE\\manifest.json"], { cwd: staging });
  const profile = readProfile(file, "w.plugin", "profiles/Windows");
  assert.equal(profile?.title, "WINDOWS");
  assert.deepEqual(profile?.slots, [{ controller: "Keypad", column: 1, row: 0, action: "w.key", settings: { name: "one" } }]);
});

after(async () => {
  for (const waiter of waiters) console.error(`Still waiting for ${waiter.what}\n${lines.join("\n")}`);
  await deck.close();
  rmSync(root, { recursive: true, force: true });
});

test("places actions from the Stream Deck+ profile and shows what the plugin draws", TIMEOUT, async () => {
  assert.deepEqual(snapshot.profiles.map((profile) => profile.title), ["ONE", "TWO"]);
  await until(() => snapshot.keys[7].image === "data:key/seven", "the key image");
  await until(() => snapshot.dials[2].canvas === "data:dial", "the dial canvas");
  // setTriggerDescription (sent after the canvas) overrides the manifest's rotate text and keeps its push text.
  await until(() => snapshot.dials[2].trigger.rotate === "Spin", "the trigger description");
  assert.deepEqual(snapshot.dials[2].trigger, { rotate: "Spin", push: "Press" });
  assert.equal(snapshot.dials[0].present, false);
  const appear = received("willAppear").find((payload) => payload.controller === "Keypad");
  assert.deepEqual(appear?.coordinates, { column: 3, row: 1 });
  assert.equal(received("deviceDidConnect").length, 1);
});

test("shows what a key and a dial mean, refusing a glance it can't trust", TIMEOUT, async () => {
  const glance = await until(() => snapshot.keys[7].glance, "the key's glance");
  assert.deepEqual(glance, { tag: "fx", title: "seven", state: "READY", tone: "done", glyph: "✓", icon: { kind: "spool", color: "#a6e3a1", level: null } });
  await until(() => snapshot.dials[2].glance?.line === "Spinning", "the dial's glance");
  // The bad glance before it was logged, once, and never shown.
  assert.equal(lines.filter((line) => line.includes("glance Pocket Deck can't read")).length, 1);
});

test("turns dial and strip input into the plugin's events", TIMEOUT, async () => {
  deck.dialRotate(2, -2);
  deck.touch(2, true, 150.4, 40);
  const rotate = await until(() => received("dialRotate")[0], "dialRotate");
  assert.equal(rotate.ticks, -2);
  assert.equal(rotate.pressed, false);
  const tap = await until(() => received("touchTap")[0], "touchTap");
  assert.deepEqual(tap.tapPos, [150, 40]);
  assert.equal(tap.hold, true);
});

test("delivers its pocketdeck:// links as Stream Deck deep links", TIMEOUT, async () => {
  deck.deliverLink(`pocketdeck://plugins/message/${UUID}/attention/open?ref=a%2Fb&streamdeck=hidden`);
  const link = await until(() => received("didReceiveDeepLink")[0], "the deep link");
  assert.deepEqual(link, { url: "/attention/open?ref=a%2Fb&streamdeck=hidden" });
});

test("restarts the plugins off the bus while Stream Deck's own copies are on it", TIMEOUT, async () => {
  const launches = () => lines.filter((line) => line.includes("ENV ")).map((line) => parseJson(line.slice(line.indexOf("ENV ") + 4)));
  assert.deepEqual(launches(), [{ publish: "1", links: "pocketdeck://plugins/message" }]);
  deck.setPublishing(false);
  await until(() => launches().length === 2 && received("deviceDidConnect").length === 2, "the restarted plugin");
  assert.deepEqual(launches()[1], { publish: "0", links: "pocketdeck://plugins/message" });
  // Restarted once, not twice: one more willAppear per action on show.
  await until(() => snapshot.keys[7].image === "data:key/seven", "the redrawn key");
});

test("a key press can switch profile and save the action's settings", TIMEOUT, async () => {
  deck.key(7, true);
  await until(() => snapshot.current === `${UUID}/profiles/Two`, "the profile switch");
  await until(() => snapshot.keys[0].image === "data:key/zero", "the new profile's key");
  // Its plugin describes its keys and left this one blank: the skins must not show its picture.
  await until(() => snapshot.keys[0].glance === null, "the blank key's glance");
  assert.equal(received("willDisappear").length, 2);
  await deck.close();
  store.flush();
  const state = parseJson(readFileSync(join(root, "state/state.json"), "utf8"));
  assert.ok(isObject(state) && isObject(state.actions));
  assert.equal(state.profile, `${UUID}/profiles/Two`);
  assert.ok(Object.values(state.actions).some((settings) => isObject(settings) && settings.name === "pressed"));
});

test("accepts only well-formed panel input", () => {
  assert.deepEqual(parseUiMessage({ type: "dialRotate", index: 3, ticks: -1 }), { type: "dialRotate", index: 3, ticks: -1 });
  assert.equal(parseUiMessage({ type: "dialRotate", index: 4, ticks: 1 }), undefined);
  assert.equal(parseUiMessage({ type: "dialRotate", index: 1, ticks: 0.5 }), undefined);
  assert.equal(parseUiMessage({ type: "key", index: 8, down: true }), undefined);
  assert.deepEqual(parseUiMessage({ type: "profile", id: "x/y" }), { type: "profile", id: "x/y" });
});

test("lets in only the app's panels and Tailscale addresses", () => {
  for (const origin of [undefined, "null", "file://", "http://127.0.0.1:47821", "http://localhost:5173"]) assert.equal(allowedOrigin(origin), true, String(origin));
  for (const origin of ["https://example.com", "http://192.168.1.5:47821", "garbage"]) assert.equal(allowedOrigin(origin), false, origin);
  assert.equal(isTailscale("100.79.6.137"), true);
  assert.equal(isTailscale("100.128.0.1"), false);
  assert.equal(isTailscale("192.168.1.115"), false);
});
