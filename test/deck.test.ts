import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Executor, SystemCommand } from "../host/builtins.ts";
import { contextOf, Deck, type Library, type WebPluginStart } from "../host/deck.ts";
import { isObject, parseJson, type JsonObject } from "../host/guards.ts";
import type { HostMessage, Snapshot } from "../host/messages.ts";
import { discoverPlugins } from "../host/plugins.ts";
import { offeredProfiles, profileChoices, readStreamDeckProfiles, readZipProfile, shownProfiles } from "../host/profiles.ts";
import { chooseProfiles, chosenProfiles, Store } from "../host/store.ts";
import { allowedOrigin, isTailscale, parseUiMessage } from "../host/server.ts";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixture-plugin.js");
const UUID = "test.plugin";
const NATIVE = "test.native";
const MINE = "11111111-1111-4111-8111-111111111111";
const THREE = "33333333-3333-4333-8333-333333333333";
const PAGE_ONE = "aaaaaaaa-0000-4000-8000-000000000001";
const PAGE_TWO = "aaaaaaaa-0000-4000-8000-000000000002";
const ONE = `plugin:${UUID}/profiles/One`;
const TWO = `plugin:${UUID}/profiles/Two`;
const OFF_PNG = Buffer.from("off picture");
const ON_PNG = Buffer.from("on picture");
const png = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
const root = mkdtempSync(join(tmpdir(), "pocket-deck-test-"));
const lines: string[] = [];
const flashes: Extract<HostMessage, { type: "flash" }>[] = [];
const opened: string[] = [];
const commands: SystemCommand[] = [];
/** Volume changes in points, and "mute" for each mute toggle. */
const volumeChanges: (number | "mute")[] = [];
/** The global settings the Stream Deck app keeps, by plugin: the keychain, faked. */
const streamDeckGlobals: Record<string, JsonObject> = {};
/** Each plugin whose global settings the deck asked the keychain for: each one may be a question to the user. */
const keychainReads: string[] = [];
/** What the deck asked the app's web views to do: the fake app below runs each page as the fixture plugin. */
const webStarts: WebPluginStart[] = [];
const webStops: string[] = [];
const pages = new Map<string, ChildProcess>();
let deck: Deck;
let store: Store;
let library: Library;

/** Keyed by "column,row", or by any name with the position in `at` (a key and a dial can share a position). */
type Placed = { controller: string; uuid: string; at?: string; settings?: object; states?: object[]; plugin?: { UUID: string; Name: string } };
const controllers = (actions: Record<string, Placed>) =>
  ["Keypad", "Encoder"].map((type) => ({
    Type: type,
    Actions: Object.fromEntries(
      Object.entries(actions)
        .filter(([, action]) => action.controller === type)
        .map(([position, action]) => [
          action.at ?? position,
          { UUID: action.uuid, Settings: action.settings ?? {}, States: action.states ?? [{}], State: 0, ...(action.plugin ? { Plugin: action.plugin } : {}) }
        ])
    )
  }));

/** Writes a .streamDeckProfile zip: a header naming its page, and that page's actions. */
function writeProfile(pluginDir: string, name: string, actions: Record<string, Placed>, page = { id: "abcd", folder: "ABCD" }): void {
  const staging = mkdtempSync(join(root, "profile-"));
  const folder = join(staging, `P.sdProfile/Profiles/${page.folder}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(staging, "P.sdProfile/manifest.json"), JSON.stringify({ Name: `${name}+`, Pages: { Current: page.id, Pages: [page.id] } }));
  writeFileSync(join(folder, "manifest.json"), JSON.stringify({ Controllers: controllers(actions) }));
  mkdirSync(join(pluginDir, "profiles"), { recursive: true });
  execFileSync("zip", ["-qr", join(pluginDir, `profiles/${name}.streamDeckProfile`), "P.sdProfile"], { cwd: staging });
}

/** Writes a Stream Deck app profile folder (ProfilesV3) with its pages, each a map of placed actions and images. */
function writeStreamDeckProfile(
  uuid: string,
  name: string,
  pages: { id: string; actions: Record<string, Placed>; images?: Record<string, Buffer> }[],
  model = "20GBD9901",
  base = join(root, "profiles")
): void {
  const dir = join(base, `${uuid}.sdProfile`);
  const template = "ffffffff-0000-4000-8000-00000000000f";
  for (const page of [...pages, { id: template, actions: {} }]) {
    const folder = join(dir, "Profiles", page.id.toUpperCase());
    mkdirSync(join(folder, "Images"), { recursive: true });
    writeFileSync(join(folder, "manifest.json"), JSON.stringify({ Controllers: controllers(page.actions) }));
    for (const [file, bytes] of Object.entries("images" in page ? (page.images ?? {}) : {})) writeFileSync(join(folder, "Images", file), bytes);
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ Name: name, Device: { Model: model }, Pages: { Current: pages[0].id, Default: template, Pages: pages.map((page) => page.id) } }));
}

function writePlugin(uuid: string, manifest: object): string {
  const dir = join(root, "plugins", `${uuid}.sdPlugin`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ UUID: uuid, Name: uuid, Version: "1.0.0.0", ...manifest }));
  return dir;
}

/** A built-in plugin as Stream Deck's bundle has it: no UUID in the manifest, no code. */
function writeBuiltin(uuid: string, actions: string[]): void {
  const dir = join(root, "builtins", `${uuid}.sdPlugin`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ Name: uuid, Actions: actions.map((action) => ({ UUID: action, Name: action, States: [{}] })) }));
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

/** The events a fake plugin received, oldest first. */
function messages(event: string, plugin = UUID): JsonObject[] {
  return lines
    .filter((line) => line.includes("EVENT "))
    .map((line) => parseJson(line.slice(line.indexOf("EVENT ") + 6)))
    .filter((message): message is JsonObject => isObject(message) && message.event === event && message.to === plugin);
}
/** Their payloads. */
function received(event: string, plugin = UUID): JsonObject[] {
  return messages(event, plugin).map((message) => (isObject(message.payload) ? message.payload : {}));
}

const executor: Executor = {
  open: (target) => {
    opened.push(target);
    changed();
  },
  system: (command) => {
    commands.push(command);
    changed();
  },
  volume: async () => ({ level: 40, muted: false }),
  changeVolume: async (by) => {
    volumeChanges.push(by);
    changed();
  },
  toggleMute: async () => {
    volumeChanges.push("mute");
    changed();
  },
  streamDeckGlobalSettings: async (plugin) => {
    keychainReads.push(plugin);
    return streamDeckGlobals[plugin];
  }
};

let snapshot: Snapshot;

before(async () => {
  const pluginDir = writePlugin(UUID, {
    Name: "Test",
    CodePath: FIXTURE,
    Actions: [
      { UUID: `${UUID}.key`, Name: "Key", Controllers: ["Keypad"] },
      { UUID: `${UUID}.toggle`, Name: "Toggle", Controllers: ["Keypad"], States: [{}, {}] },
      { UUID: `${UUID}.dial`, Name: "Dial", Controllers: ["Encoder"], Encoder: { TriggerDescription: { Rotate: "Turn", Push: "Press" } } }
    ],
    Profiles: ["One", "Two", "Three"].map((name) => ({ Name: `profiles/${name}`, DeviceType: 7 })).concat({ Name: "profiles/Mini", DeviceType: 0 })
  });
  writeProfile(pluginDir, "One", {
    "3,1": { controller: "Keypad", uuid: `${UUID}.key`, settings: { name: "seven" } },
    "2,0": { controller: "Encoder", uuid: `${UUID}.dial` }
  });
  // The dial's own layout (the fixture switches to it with setFeedbackLayout): text items in the 200 × 100 canvas.
  writeFileSync(join(pluginDir, "layout.json"), JSON.stringify({
    id: "Mine",
    items: [
      { key: "title", type: "text", rect: [16, 10, 176, 26], font: { size: 16, weight: 600 }, alignment: "left" },
      { key: "value", type: "text", rect: [76, 40, 108, 30], font: { size: 24, weight: 600 }, alignment: "right" },
      { key: "value2", type: "text", rect: [76, 71, 108, 26], alignment: "right", color: "#999999" },
      { key: "broken", type: "text", rect: [0, 0] }
    ]
  }));
  // Plugins name page folders by the page UUID in base32hex, plus a letter.
  writeProfile(pluginDir, "Two", { "0,0": { controller: "Keypad", uuid: `${UUID}.key`, settings: { name: "zero" } } }, { id: "9cb0b89b-2b37-43c2-9f08-7a31be82bd56", folder: "JIOBH6PB6T1S57O8F8ORT0LTAOZ" });
  writeProfile(pluginDir, "Three", {
    "0,0": { controller: "Keypad", uuid: `${UUID}.key`, settings: { name: "three" } },
    "1,0": { controller: "Keypad", uuid: `${UUID}.key` }
  });
  // A native plugin: an executable launched directly (here a script that runs the fixture).
  const nativeDir = writePlugin(NATIVE, { Name: "Native", CodePathMac: "run", CodePath: "run.exe", Actions: [{ UUID: `${NATIVE}.act`, Name: "Act" }] });
  writeFileSync(join(nativeDir, "run"), `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
  chmodSync(join(nativeDir, "run"), 0o755);
  writePlugin("html.plugin", { CodePath: "index.html", Actions: [{ UUID: "html.plugin.act", Name: "Web" }] });

  writeBuiltin("com.elgato.streamdeck.system.website", ["com.elgato.streamdeck.system.website"]);
  writeBuiltin("com.elgato.streamdeck.system.hotkey", ["com.elgato.streamdeck.system.hotkey"]);
  writeBuiltin("com.elgato.streamdeck.system.multimedia", ["com.elgato.streamdeck.system.multimedia"]);
  writeBuiltin("com.elgato.streamdeck.page", ["com.elgato.streamdeck.page.next", "com.elgato.streamdeck.page.previous", "com.elgato.streamdeck.page.indicator"]);

  writeStreamDeckProfile(MINE, "Mine+", [
    {
      id: PAGE_ONE,
      images: { "off.png": OFF_PNG, "on.png": ON_PNG },
      actions: {
        "0,0": { controller: "Keypad", uuid: `${NATIVE}.act`, settings: { name: "native" } },
        "1,0": { controller: "Keypad", uuid: "com.elgato.streamdeck.page.next" },
        "2,0": {
          controller: "Keypad",
          uuid: `${UUID}.toggle`,
          states: [
            { Image: "Images/off.png", Title: "Off", TitleAlignment: "top", TitleColor: "#ff0000", FontStyle: "Bold", FontSize: 16 },
            { Image: "Images/on.png", Title: "On" }
          ]
        },
        "3,0": { controller: "Keypad", uuid: "com.elgato.streamdeck.system.website", settings: { path: "example.com" } },
        "0,1": {
          controller: "Keypad",
          uuid: "com.elgato.streamdeck.system.hotkey",
          settings: {
            Hotkeys: [
              { KeyCmd: true, KeyCtrl: false, KeyOption: false, KeyShift: true, NativeCode: 0, QTKeyCode: 65 },
              { KeyCmd: false, KeyCtrl: false, KeyOption: false, KeyShift: false, NativeCode: 146, QTKeyCode: 33554431 }
            ]
          }
        },
        "1,1": { controller: "Keypad", uuid: "com.elgato.streamdeck.system.multimedia", settings: { actionIdx: 1 } },
        "2,1": { controller: "Keypad", uuid: "missing.plugin.act" },
        "3,1": { controller: "Keypad", uuid: "com.elgato.streamdeck.page.indicator" },
        volume: { controller: "Encoder", at: "0,0", uuid: "com.elgato.streamdeck.system.multimedia", settings: { actionIdx: 18 } }
      }
    },
    {
      id: PAGE_TWO,
      actions: {
        "0,0": { controller: "Keypad", uuid: "com.elgato.streamdeck.page.previous" },
        "1,0": { controller: "Keypad", uuid: `${NATIVE}.act`, settings: { name: "two" } },
        "2,0": { controller: "Keypad", uuid: "html.plugin.act", settings: { name: "web" } }
      }
    }
  ]);
  writeStreamDeckProfile(THREE, "Three+", [
    {
      id: "bbbbbbbb-0000-4000-8000-000000000001",
      actions: {
        "0,0": { controller: "Keypad", uuid: `${UUID}.key`, settings: { name: "sd" } },
        "1,0": { controller: "Keypad", uuid: `${NATIVE}.act`, settings: { name: "native" } }
      }
    }
  ]);
  // Not a Stream Deck+ profile: never offered.
  writeStreamDeckProfile("22222222-2222-4222-8222-222222222222", "Classic", [{ id: PAGE_ONE, actions: {} }], "20GAT9901");

  const plugins = discoverPlugins(join(root, "plugins"));
  const offered = offeredProfiles(readStreamDeckProfiles(join(root, "profiles")), plugins.flatMap((plugin) => plugin.profiles));
  library = { profiles: shownProfiles(offered, [`sd:${MINE}`, ONE, TWO]), plugins, builtins: discoverPlugins(join(root, "builtins")) };
  store = new Store(join(root, "state"));
  store.profile = ONE;
  // A secret in the host's environment (one a shell would have) that the plugins must not see.
  process.env.POCKET_DECK_TEST_TOKEN = "secret";
  deck = new Deck(library, store, {
    nodePath: process.execPath,
    executor,
    log: (line) => {
      lines.push(line);
      changed();
    },
    // The app's web view, faked: the page is the fixture plugin, given what connectElgatoStreamDeckSocket would get.
    web: {
      start: (plugin) => {
        webStarts.push(plugin);
        const page = spawn(process.execPath, [FIXTURE, "-port", String(plugin.port), "-pluginUUID", plugin.runtimeId, "-registerEvent", "registerPlugin", "-info", plugin.info], { stdio: ["ignore", "pipe", "inherit"] });
        page.stdout?.setEncoding("utf8").on("data", (text: string) => {
          lines.push(...text.split("\n").filter(Boolean));
          changed();
        });
        pages.set(plugin.uuid, page);
        changed();
      },
      stop: (uuid) => {
        webStops.push(uuid);
        pages.get(uuid)?.kill();
        pages.delete(uuid);
        changed();
      }
    }
  });
  deck.subscribe((message) => {
    if (message.type === "snapshot") snapshot = message.snapshot;
    else if (message.type === "key") snapshot.keys[message.index] = message.key;
    else if (message.type === "dial") snapshot.dials[message.index] = message.dial;
    else if (message.type === "flash") flashes.push(message);
    changed();
  });
  await deck.listen();
  deck.setActive(true);
});

after(async () => {
  for (const waiter of waiters) console.error(`Still waiting for ${waiter.what}\n${lines.join("\n")}`);
  await deck.close();
  rmSync(root, { recursive: true, force: true });
});

test("finds every plugin and how it runs, and offers the Stream Deck+ profiles", () => {
  assert.deepEqual(
    discoverPlugins(join(root, "plugins")).map((plugin) => [plugin.uuid, plugin.kind]),
    [["html.plugin", "html"], [NATIVE, "native"], [UUID, "node"]]
  );
  const plugins = discoverPlugins(join(root, "plugins"));
  const offered = offeredProfiles(readStreamDeckProfiles(join(root, "profiles")), plugins.flatMap((plugin) => plugin.profiles));
  // The user's own first, by name; then those plugins ship, without the one the user has a profile of.
  assert.deepEqual(profileChoices(offered, shownProfiles(offered, null)), [
    { id: `sd:${MINE}`, name: "Mine+", source: "Stream Deck", shown: true },
    { id: `sd:${THREE}`, name: "Three+", source: "Stream Deck", shown: true },
    { id: ONE, name: "One+", source: "Test", shown: false },
    { id: TWO, name: "Two+", source: "Test", shown: false }
  ]);
  assert.deepEqual(library.profiles.map((profile) => profile.id), [`sd:${MINE}`, ONE, TWO]);
  // The empty template page isn't one of the pages.
  assert.deepEqual(library.profiles[0].pages.map((page) => page.id), [PAGE_ONE, PAGE_TWO]);
});

test("keeps the choice of profiles to show", () => {
  const dir = join(root, "choice");
  // No choice yet: every Stream Deck profile.
  assert.equal(chosenProfiles(dir), null);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ kept: true, plugins: ["old.plugin"] }));
  chooseProfiles([TWO, `sd:${MINE}`, TWO], dir);
  assert.deepEqual(chosenProfiles(dir), [TWO, `sd:${MINE}`]);
  const config = parseJson(readFileSync(join(dir, "config.json"), "utf8"));
  assert.ok(isObject(config) && config.kept === true, "the rest of config.json is kept");
  assert.ok(isObject(config) && !("plugins" in config), "the plugin choice it replaces is gone");
  // Choosing none is a choice: no profiles, not all of them.
  chooseProfiles([], dir);
  assert.deepEqual(chosenProfiles(dir), []);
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
  const profile = readZipProfile(file, { uuid: "w.plugin", name: "W" }, "profiles/Windows");
  assert.equal(profile?.title, "WINDOWS");
  assert.equal(profile?.id, "plugin:w.plugin/profiles/Windows");
  assert.deepEqual(profile?.pages[0].slots, [{ controller: "Keypad", column: 1, row: 0, action: "w.key", settings: { name: "one" }, state: 0, states: [], linkedTitle: true }]);
});

test("places actions from the Stream Deck+ profile and shows what the plugin draws", TIMEOUT, async () => {
  assert.deepEqual(snapshot.profiles.map((profile) => profile.title), ["MINE", "ONE", "TWO"]);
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

test("restarts the plugins off the bus while Stream Deck's own copies are on it, without the host's secrets", TIMEOUT, async () => {
  const launches = () =>
    lines
      .filter((line) => line.includes("ENV "))
      .map((line) => parseJson(line.slice(line.indexOf("ENV ") + 4)))
      .filter((env) => isObject(env) && env.plugin === UUID);
  assert.deepEqual(launches(), [{ plugin: UUID, publish: "1", links: "pocketdeck://plugins/message", token: null }]);
  deck.setPublishing(false);
  await until(() => launches().length === 2 && received("deviceDidConnect").length === 2, "the restarted plugin");
  assert.deepEqual(launches()[1], { plugin: UUID, publish: "0", links: "pocketdeck://plugins/message", token: null });
  // Restarted once, not twice: one more willAppear per action on show.
  await until(() => snapshot.keys[7].image === "data:key/seven", "the redrawn key");
});

test("a key press can switch profile and save the action's settings", TIMEOUT, async () => {
  deck.key(7, true);
  await until(() => snapshot.current === TWO, "the profile switch");
  await until(() => snapshot.keys[0].image === "data:key/zero", "the new profile's key");
  // Its plugin describes its keys and left this one blank: the skins must not show its picture.
  await until(() => snapshot.keys[0].glance === null, "the blank key's glance");
  // The release reaches the key that was pressed, though another profile is on show now.
  deck.key(7, false);
  const keyUp = await until(() => messages("keyUp")[0], "the keyUp");
  assert.equal(keyUp.context, messages("keyDown")[0].context);
  assert.equal(received("willDisappear").length, 2);
  store.flush();
  const state = parseJson(readFileSync(join(root, "state/state.json"), "utf8"));
  assert.ok(isObject(state) && isObject(state.actions));
  assert.equal(state.profile, TWO);
  assert.ok(Object.values(state.actions).some((settings) => isObject(settings) && settings.name === "pressed"));
});

test("shows a Stream Deck profile's images and titles, and runs its native plugin", TIMEOUT, async () => {
  deck.selectProfile(`sd:${MINE}`);
  assert.deepEqual(snapshot.page, { index: 0, count: 2 });
  assert.equal(snapshot.keys[2].image, png(OFF_PNG));
  assert.deepEqual(snapshot.keys[2].title, { text: "Off", align: "top", size: 16, color: "#ff0000", bold: true, italic: false, underline: false, outline: 2 });
  assert.equal(snapshot.keys[7].title?.text, "1/2");
  // The native plugin was launched directly, with Stream Deck's arguments, and draws its key.
  const appear = await until(() => messages("willAppear", NATIVE)[0], "the native plugin's willAppear");
  assert.equal(appear.action, `${NATIVE}.act`);
  await until(() => snapshot.keys[0].image === "data:key/native", "the native plugin's key");
  assert.ok(lines.some((line) => line.includes("missing.plugin") && line.includes("isn't installed")), "says why an action can't run");
});

test("moves a two-state key to its next state on release, with the plugin's title for it", TIMEOUT, async () => {
  deck.key(2, true);
  deck.key(2, false);
  const keyUp = await until(() => messages("keyUp").find((message) => message.action === `${UUID}.toggle`), "the toggle's keyUp");
  assert.ok(isObject(keyUp.payload));
  assert.equal(keyUp.payload.state, 1);
  assert.equal(snapshot.keys[2].image, png(ON_PNG));
  // The plugin titled state 1 when the key appeared; the profile's "On" is underneath.
  await until(() => snapshot.keys[2].title?.text === "Lit", "the plugin's title for state 1");
  assert.equal(snapshot.keys[2].title?.align, "bottom");
});

test("does Stream Deck's built-in actions, and flashes an action it can't run", TIMEOUT, async () => {
  for (const index of [3, 4, 5, 6]) {
    deck.key(index, true);
    deck.key(index, false);
  }
  assert.deepEqual(opened, ["https://example.com"]);
  assert.deepEqual(commands, [
    { kind: "hotkey", keys: [{ keyCode: 0, command: true, control: false, option: false, shift: true }] },
    { kind: "media", key: "playPause" }
  ]);
  assert.deepEqual(flashes, [{ type: "flash", target: "key", index: 6, kind: "alert" }]);
  // The volume dial shows the volume; turning it changes the volume by a volume key's step per tick, and pressing
  // it mutes, all without key presses (which would need Accessibility).
  const feedback = await until(() => snapshot.dials[0].feedback?.value === "40%" && snapshot.dials[0].feedback, "the volume");
  assert.equal(feedback.title, "Volume");
  assert.equal(feedback.indicator, 40);
  deck.dialRotate(0, 2);
  deck.dialPress(0, true);
  deck.dialPress(0, false);
  await until(() => volumeChanges.length === 2, "the volume changes");
  assert.deepEqual(volumeChanges, [12.5, "mute"]);
  assert.equal(commands.length, 2);
});

test("draws a dial in its plugin's own layout, item by item, with what the plugin sets", TIMEOUT, async () => {
  deck.selectProfile(ONE);
  const items = await until(() => snapshot.dials[2].feedback?.items?.some((item) => item.value === "Lisbon") && snapshot.dials[2].feedback?.items, "the layout's items");
  // The malformed item is left out; the title item gets the action's title; the value keeps the file's weight
  // under the plugin's size.
  assert.deepEqual(items, [
    { key: "title", type: "text", rect: [16, 10, 176, 26], font: { size: 16, weight: 600 }, alignment: "left", value: "Dial" },
    { key: "value", type: "text", rect: [76, 40, 108, 30], font: { size: 22, weight: 600 }, alignment: "right", value: "7:40" },
    { key: "value2", type: "text", rect: [76, 71, 108, 26], alignment: "right", color: "#999999", value: "Lisbon" }
  ]);
  // The tests after this one use the built-ins profile.
  deck.selectProfile(`sd:${MINE}`);
});

test("changes page with Stream Deck's page actions and the panel's page dots", TIMEOUT, async () => {
  deck.key(1, true);
  deck.key(1, false);
  assert.deepEqual(snapshot.page, { index: 1, count: 2 });
  await until(() => snapshot.keys[1].image === "data:key/two", "the second page's native key");
  const page = parseUiMessage({ type: "page", index: 0 });
  assert.deepEqual(page, { type: "page", index: 0 });
  deck.selectPage(0);
  assert.deepEqual(snapshot.page, { index: 0, count: 2 });
  await until(() => snapshot.keys[0].image === "data:key/native", "the first page's native key again");
  // page.previous goes back from the second page.
  deck.selectPage(1);
  deck.key(0, true);
  deck.key(0, false);
  assert.equal(snapshot.page.index, 0);
  deck.selectPage(5);
  assert.equal(snapshot.page.index, 0);
});

test("a Stream Deck profile made from a plugin's keeps the settings Pocket Deck kept for it", async () => {
  const dir = join(root, "state-migration");
  mkdirSync(dir, { recursive: true });
  const old = (position: string) => contextOf(`${UUID}/profiles/Three|Keypad|${position}`);
  writeFileSync(join(dir, "state.json"), JSON.stringify({ actions: { [old("0,0")]: { name: "pinned" }, [old("1,0")]: { name: "other" } } }));
  const migrated = new Store(dir);
  const plugins = discoverPlugins(join(root, "plugins"));
  const offered = offeredProfiles(readStreamDeckProfiles(join(root, "profiles")), plugins.flatMap((plugin) => plugin.profiles));
  const three = new Deck({ profiles: shownProfiles(offered, [`sd:${THREE}`]), plugins, builtins: [] }, migrated, { nodePath: process.execPath, executor, log: () => {} });
  const context = (position: string) => contextOf(`sd:${THREE}|bbbbbbbb-0000-4000-8000-000000000001|Keypad|${position}`);
  assert.deepEqual(migrated.actionSettings(context("0,0")), { name: "pinned" });
  // A different action now sits where the old one was: it keeps the profile's settings.
  assert.equal(migrated.actionSettings(context("1,0")), undefined);
  await three.close();
  migrated.flush();
});

test("follows edits to a Stream Deck profile: unchanged actions carry on, edited ones take the profile's settings", TIMEOUT, async () => {
  const FOUR = "44444444-4444-4444-8444-444444444444";
  const PAGE = "cccccccc-0000-4000-8000-000000000001";
  const profilesDir = join(root, "profiles-four");
  const key = (name: string): Placed => ({ controller: "Keypad", uuid: `${UUID}.key`, settings: { name } });
  const write = (actions: Record<string, Placed>) => writeStreamDeckProfile(FOUR, "Four+", [{ id: PAGE, actions }], "20GBD9901", profilesDir);
  const read = () => shownProfiles(offeredProfiles(readStreamDeckProfiles(profilesDir), []), [`sd:${FOUR}`]);
  const at = (position: string) => contextOf(`sd:${FOUR}|${PAGE}|Keypad|${position}`);
  /** The settings the plugin was given each time the action at `position` appeared, and how often it went. */
  const appeared = (position: string) =>
    messages("willAppear")
      .filter((message) => message.context === at(position))
      .map((message) => (isObject(message.payload) ? message.payload.settings : undefined));
  const disappeared = (position: string) => messages("willDisappear").filter((message) => message.context === at(position)).length;

  write({ "0,0": key("kept"), "1,0": key("edited"), "2,0": key("swapped") });
  const fourStore = new Store(join(root, "state-four"));
  const four = new Deck({ profiles: read(), plugins: discoverPlugins(join(root, "plugins")), builtins: [] }, fourStore, {
    nodePath: process.execPath,
    executor,
    log: (line) => {
      lines.push(line);
      changed();
    }
  });
  await four.listen();
  four.setActive(true);
  await until(() => appeared("2,0").length === 1, "the actions appearing");
  // Pressed in Pocket Deck, each key's plugin saves settings of its own there.
  for (const index of [0, 1, 2]) {
    four.key(index, true);
    four.key(index, false);
  }
  await until(() => ["0,0", "1,0", "2,0"].every((position) => fourStore.actionSettings(at(position))), "Pocket Deck's own settings");

  // Then, in the Stream Deck app, one action's settings change and another action takes the third's place.
  write({ "0,0": key("kept"), "1,0": key("edited again"), "2,0": { controller: "Keypad", uuid: `${UUID}.toggle`, settings: { name: "toggle" } } });
  four.reload(read());
  await until(() => appeared("1,0").length === 2 && appeared("2,0").length === 2, "the edited actions appearing again");
  assert.deepEqual(appeared("1,0")[1], { name: "edited again" });
  assert.equal(disappeared("1,0"), 1);
  // The new action gets the profile's settings, not those Pocket Deck kept for the one before it.
  assert.deepEqual(appeared("2,0")[1], { name: "toggle" });
  assert.equal(fourStore.actionSettings(at("1,0")), undefined);
  assert.equal(fourStore.actionSettings(at("2,0")), undefined);
  // The unchanged action carried on, never told it went, with Pocket Deck's settings.
  assert.equal(appeared("0,0").length, 1);
  assert.equal(disappeared("0,0"), 0);
  assert.deepEqual(fourStore.actionSettings(at("0,0")), { name: "pressed" });
  await four.close();
  fourStore.flush();
});

test("gives a plugin the Stream Deck app's global settings once, then its own, asking the keychain once", TIMEOUT, async () => {
  const FIVE = "55555555-5555-4555-8555-555555555555";
  const PAGE = "dddddddd-0000-4000-8000-000000000001";
  const profilesDir = join(root, "profiles-five");
  const key = (name: string): Placed => ({ controller: "Keypad", uuid: `${UUID}.key`, settings: { name } });
  writeStreamDeckProfile(FIVE, "Five+", [{ id: PAGE, actions: { "0,0": key("global-get"), "1,0": key("global-set") } }], "20GBD9901", profilesDir);
  streamDeckGlobals[UUID] = { apiKey: "theirs" };
  const fiveStore = new Store(join(root, "state-five"));
  const profiles = shownProfiles(offeredProfiles(readStreamDeckProfiles(profilesDir), []), [`sd:${FIVE}`]);
  const five = new Deck({ profiles, plugins: discoverPlugins(join(root, "plugins")), builtins: [] }, fiveStore, {
    nodePath: process.execPath,
    executor,
    log: (line) => {
      lines.push(line);
      changed();
    }
  });
  await five.listen();
  five.setActive(true);
  const at = contextOf(`sd:${FIVE}|${PAGE}|Keypad|1,0`);
  await until(() => messages("willAppear").some((message) => message.context === at), "the plugin");
  const globals = () => received("didReceiveGlobalSettings").map((payload) => payload.settings);
  const press = (index: number) => {
    five.key(index, true);
    five.key(index, false);
  };

  const reads = () => keychainReads.filter((plugin) => plugin === UUID).length;
  const readsBefore = reads();

  // Nothing of its own in Pocket Deck: the Stream Deck app's (an API key entered there), kept as its own.
  press(0);
  await until(() => globals().length === 1, "the Stream Deck app's global settings");
  assert.deepEqual(globals()[0], { apiKey: "theirs" });
  assert.deepEqual(fiveStore.globalSettings(UUID), { apiKey: "theirs" });
  // Asked again: the kept copy, with no second question to the user.
  press(0);
  await until(() => globals().length === 2, "the kept global settings");
  assert.deepEqual(globals()[1], { apiKey: "theirs" });
  assert.equal(reads() - readsBefore, 1);
  // Saved in Pocket Deck: its own, and a later change in the Stream Deck app doesn't replace them.
  press(1);
  await until(() => globals().length === 3, "its own global settings");
  assert.deepEqual(globals()[2], { apiKey: "mine" });
  streamDeckGlobals[UUID] = { apiKey: "changed" };
  press(0);
  await until(() => globals().length === 4, "its own global settings again");
  assert.deepEqual(globals()[3], { apiKey: "mine" });
  assert.equal(reads() - readsBefore, 1);
  delete streamDeckGlobals[UUID];
  await five.close();
  fiveStore.flush();
});

test("runs a plugin whose manifest is encrypted, and starts it again when it's updated", TIMEOUT, async () => {
  const SIX = "66666666-6666-4666-8666-666666666666";
  const PAGE = "eeeeeeee-0000-4000-8000-000000000001";
  const pluginsDir = join(root, "plugins-six");
  const profilesDir = join(root, "profiles-six");
  const dir = join(pluginsDir, "sealed.plugin.sdPlugin");
  // As the Marketplace ships them: a manifest only the Stream Deck app can read, and plain code where the SDK puts it.
  mkdirSync(join(dir, "bin"), { recursive: true });
  const seal = (version: string) => writeFileSync(join(dir, "manifest.json"), Buffer.concat([Buffer.from("ELGATO\x01\x00"), Buffer.from(version)]));
  seal("one");
  writeFileSync(join(dir, "bin/package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(dir, "bin/plugin.js"), `import ${JSON.stringify(pathToFileURL(FIXTURE).href)};\n`);
  // The profile names the action's plugin: all Pocket Deck has to go on.
  const action: Placed = { controller: "Keypad", uuid: "sealed.plugin.show", settings: { name: "sealed" }, plugin: { UUID: "sealed.plugin", Name: "Sealed" } };
  writeStreamDeckProfile(SIX, "Six+", [{ id: PAGE, actions: { "0,0": action } }], "20GBD9901", profilesDir);
  const read = () => shownProfiles(offeredProfiles(readStreamDeckProfiles(profilesDir), []), [`sd:${SIX}`]);
  const sixStore = new Store(join(root, "state-six"));
  const six = new Deck({ profiles: read(), plugins: discoverPlugins(pluginsDir), builtins: [] }, sixStore, {
    nodePath: process.execPath,
    executor,
    log: (line) => {
      lines.push(line);
      changed();
    }
  });
  await six.listen();
  six.setActive(true);
  const at = contextOf(`sd:${SIX}|${PAGE}|Keypad|0,0`);
  const appeared = () => messages("willAppear", "sealed.plugin").filter((message) => message.context === at).length;
  const launched = () => lines.filter((line) => line === "Launched Sealed").length;
  await until(() => appeared() === 1, "the action reaching its plugin");
  assert.equal(launched(), 1, "the plugin is named as the profile names it");

  // Updated: another manifest. Its old code stops, and the new code starts and hears of its action.
  seal("two");
  six.reload(read(), discoverPlugins(pluginsDir));
  await until(() => launched() === 2 && appeared() === 2, "the updated plugin started again");
  await six.close();
  sixStore.flush();
});

test("runs an HTML plugin in the app's web view, and starts its page again when it drops", TIMEOUT, async () => {
  const start = await until(() => webStarts.find((plugin) => plugin.uuid === "html.plugin"), "the web plugin's start");
  assert.ok(start.html.endsWith("html.plugin.sdPlugin/index.html") && start.dir.endsWith("html.plugin.sdPlugin"));
  const info = parseJson(start.info);
  assert.ok(isObject(info) && isObject(info.plugin) && info.plugin.uuid === "html.plugin", "the page is told which plugin it is");
  deck.selectProfile(`sd:${MINE}`);
  deck.selectPage(1);
  await until(() => snapshot.keys[2].image === "data:key/web", "the web plugin's key");
  // The page dies (a crash, a reload): its socket closes, and the deck starts the page again.
  pages.get("html.plugin")?.kill();
  await until(() => webStarts.filter((plugin) => plugin.uuid === "html.plugin").length === 2, "the page started again");
  assert.ok(webStops.includes("html.plugin"), "the dead page is torn down first");
});

test("accepts only well-formed panel input", () => {
  assert.deepEqual(parseUiMessage({ type: "dialRotate", index: 3, ticks: -1 }), { type: "dialRotate", index: 3, ticks: -1 });
  assert.equal(parseUiMessage({ type: "dialRotate", index: 4, ticks: 1 }), undefined);
  assert.equal(parseUiMessage({ type: "dialRotate", index: 1, ticks: 0.5 }), undefined);
  assert.equal(parseUiMessage({ type: "key", index: 8, down: true }), undefined);
  assert.deepEqual(parseUiMessage({ type: "profile", id: "x/y" }), { type: "profile", id: "x/y" });
  assert.deepEqual(parseUiMessage({ type: "page", index: 9 }), { type: "page", index: 9 });
  assert.equal(parseUiMessage({ type: "page", index: -1 }), undefined);
  assert.equal(parseUiMessage({ type: "page", index: 1.5 }), undefined);
});

test("lets in only the app's panels and Tailscale addresses", () => {
  for (const origin of [undefined, "null", "file://", "http://127.0.0.1:47821", "http://localhost:5173"]) assert.equal(allowedOrigin(origin), true, String(origin));
  for (const origin of ["https://example.com", "http://192.168.1.5:47821", "garbage"]) assert.equal(allowedOrigin(origin), false, origin);
  assert.equal(isTailscale("100.79.6.137"), true);
  assert.equal(isTailscale("100.128.0.1"), false);
  assert.equal(isTailscale("192.168.1.115"), false);
});
