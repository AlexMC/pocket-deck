// Installed Stream Deck plugins: their manifests (what each action is called, how it looks, how a dial
// describes itself), how their code runs, and the Stream Deck+ profiles they ship. Stream Deck's built-in
// actions come in the same shape, from the app's bundle, with no code.

import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { findImage } from "./images.ts";
import { isObject, objectField, parseJson, stringField, type JsonObject } from "./guards.ts";
import type { Trigger } from "./messages.ts";
import { parseStateStyle, readZipProfile, type Profile, type StateStyle } from "./profiles.ts";

export const STREAM_DECK_PLUS = 7;
export const PLUGINS_DIR = join(homedir(), "Library/Application Support/com.elgato.StreamDeck/Plugins");
export const BUILTINS_DIR = "/Applications/Elgato Stream Deck.app/Contents/Resources/Plugins";

/** How a plugin's code runs: on Node, as its own executable, or as a page in one of the app's web views. */
export type PluginKind = "node" | "native" | "html";

export type ActionInfo = {
  uuid: string;
  name: string;
  trigger: Trigger;
  /** Image paths are resolved files. */
  states: StateStyle[];
  icon?: string;
  disableAutomaticStates: boolean;
  /** The dial layout the manifest asks for. */
  layout?: string;
};

export type Plugin = {
  uuid: string;
  name: string;
  version: string;
  dir: string;
  /** Undefined: no code Pocket Deck can find (built-ins, or a missing executable). */
  kind?: PluginKind;
  /** The absolute path of its code. */
  code?: string;
  actions: Map<string, ActionInfo>;
  /** The Stream Deck+ profiles it ships. */
  profiles: Profile[];
  /**
   * Its manifest is encrypted, as the Marketplace now ships them, and only the Stream Deck app can read it. Its code
   * is plain, so Pocket Deck runs it, and takes its actions from the profiles, which name the plugin each belongs to.
   */
  sealed?: boolean;
  /** A sealed plugin's dial layout files (relative paths), for its actions to find their own among. */
  layouts?: string[];
  /** A fingerprint of its manifest file: another one means the plugin was updated. */
  stamp: string;
};

/** The start of an encrypted manifest. */
const SEALED = Buffer.from("ELGATO");
/**
 * Where plugins keep their code, which an encrypted manifest no longer says: Elgato's SDK puts Node code in `bin/`,
 * and HTML plugins have their page at the top. Failing those, an executable at the top is a native plugin.
 */
const SEALED_CODE = ["bin/plugin.js", "plugin.js", "index.html", "plugin.html", "plugin/index.html", "plugin/main.html", "main.html"];
/** Folders of code and libraries, never of layouts. */
const NOT_LAYOUTS = new Set(["node_modules", "libs", "lib", "bin", "js", "ui", "pi", "propertyinspector", "inspector"]);

/** Every plugin in a Plugins folder, by name. One whose manifest can't be read is left out rather than stopping the others. */
export function discoverPlugins(dir = PLUGINS_DIR): Plugin[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sdPlugin") && existsSync(join(dir, name, "manifest.json")))
    .map((name) => {
      try {
        return readPlugin(join(dir, name));
      } catch {
        return undefined;
      }
    })
    .filter((plugin): plugin is Plugin => plugin !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function readPlugin(dir: string): Plugin | undefined {
  const bytes = readFileSync(join(dir, "manifest.json"));
  const manifestHash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  if (bytes.subarray(0, SEALED.length).equals(SEALED)) return sealedPlugin(dir, manifestHash);
  const manifest = parseJson(bytes.toString("utf8"));
  if (!isObject(manifest)) return undefined;
  // Many manifests leave their UUID out: the folder names it.
  const uuid = stringField(manifest, "UUID") ?? basename(dir).replace(/\.sdPlugin$/, "");
  const name = stringField(manifest, "Name") ?? uuid;
  const codePath = stringField(manifest, "CodePathMac") ?? stringField(manifest, "CodePath");
  const code = codePath ? resolve(dir, codePath) : undefined;
  const actions = new Map<string, ActionInfo>();
  for (const action of arrayField(manifest, "Actions")) {
    const actionUuid = stringField(action, "UUID");
    if (!actionUuid) continue;
    const encoder = objectField(action, "Encoder") ?? {};
    const layout = stringField(encoder, "layout");
    const icon = findImage(dir, stringField(action, "Icon"));
    actions.set(actionUuid, {
      uuid: actionUuid,
      name: stringField(action, "Name") ?? actionUuid,
      trigger: readTrigger(encoder),
      states: arrayField(action, "States").map((state) => parseStateStyle(state, (image) => findImage(dir, image))),
      ...(icon ? { icon } : {}),
      disableAutomaticStates: action.DisableAutomaticStates === true,
      ...(layout ? { layout } : {})
    });
  }
  const profiles = arrayField(manifest, "Profiles")
    .filter((profile) => profile.DeviceType === STREAM_DECK_PLUS)
    .map((profile) => stringField(profile, "Name"))
    .filter((entry): entry is string => entry !== undefined)
    .map((entry) => {
      try {
        return readZipProfile(join(dir, `${entry}.streamDeckProfile`), { uuid, name }, entry);
      } catch {
        return undefined;
      }
    })
    .filter((profile): profile is Profile => profile !== undefined);
  const kind = codeKind(code);
  return {
    uuid,
    name,
    version: stringField(manifest, "Version") ?? "0.0.0.0",
    dir,
    ...(kind ? { kind } : {}),
    ...(code ? { code } : {}),
    actions,
    profiles,
    stamp: stampOf(manifestHash, code)
  };
}

/** A plugin whose manifest is encrypted: the folder names it, and its code and layouts are found where they're kept. */
function sealedPlugin(dir: string, manifestHash: string): Plugin {
  const uuid = basename(dir).replace(/\.sdPlugin$/, "");
  const code = SEALED_CODE.map((path) => resolve(dir, path)).find((path) => existsSync(path)) ?? topExecutable(dir);
  const kind = codeKind(code);
  const layouts = findLayouts(dir, "");
  const stamp = stampOf(manifestHash, code);
  return { uuid, name: uuid, version: "0.0.0.0", dir, ...(kind ? { kind } : {}), ...(code ? { code } : {}), actions: new Map(), profiles: [], sealed: true, layouts, stamp };
}

/** A plugin as installed: its manifest, and when its code last changed (a plugin rebuilt in place keeps its manifest). */
function stampOf(manifestHash: string, code: string | undefined): string {
  let changed = 0;
  try {
    if (code) changed = statSync(code).mtimeMs;
  } catch {
    changed = 0;
  }
  return `${manifestHash}:${changed}`;
}

function topExecutable(dir: string): string | undefined {
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile() && !/\.(json|png|svg|html?|js|md|txt)$/i.test(path);
      } catch {
        return false;
      }
    });
}

/** The dial layout files under `dir` (JSON with an `items` list), three folders deep at most. */
function findLayouts(root: string, at: string, depth = 0): string[] {
  if (depth > 3) return [];
  return readdirSync(join(root, at), { withFileTypes: true }).flatMap((entry) => {
    const path = at ? `${at}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return NOT_LAYOUTS.has(entry.name) ? [] : findLayouts(root, path, depth + 1);
    if (!entry.name.endsWith(".json")) return [];
    try {
      const json = parseJson(readFileSync(join(root, path), "utf8"));
      return isObject(json) && Array.isArray(json.items) ? [path] : [];
    } catch {
      return [];
    }
  });
}

/** The parts of an action's UUID that are its own, not its plugin's (`com.elgato.spotify.like`: `like`). */
function ownParts(plugin: Plugin, action: string): string[] {
  const shared = new Set([...plugin.uuid.toLowerCase().split("."), "action", "actions"]);
  return action.toLowerCase().split(".").filter((part) => part.length > 2 && !shared.has(part));
}

/**
 * The layout file of a sealed plugin's action: the one whose path names the action, by the part of its UUID that is
 * its own (`com.elgato.worldclock.action`, of `com.elgato.clocks`: `worldclock`, in `action/worldclock/…`); else a
 * plugin's only layout file, which its dials use.
 */
export function sealedLayout(plugin: Plugin, action: string): string | undefined {
  const own = ownParts(plugin, action);
  const layouts = plugin.layouts ?? [];
  const found = layouts.filter((path) => own.some((part) => path.toLowerCase().split(/[/._-]/).includes(part)));
  if (found.length === 1) return found[0];
  return !found.length && layouts.length === 1 ? layouts[0] : undefined;
}

/** Pictures found for sealed actions, by plugin folder, action and state: looked for once. */
const sealedImages = new Map<string, string | undefined>();
/** Where plugins conventionally keep each action's pictures, as folders named after it. */
const IMAGE_FOLDERS = ["imgs", "imgs/actions", "images", "images/actions", "actions"];

/**
 * A picture for a sealed action that draws none itself, where plugins conventionally keep them, in a folder named
 * after it (`imgs/like/`): a two-state action's `off` and `on`, else its `icon`. A guess: only the encrypted manifest
 * says which picture goes with which state.
 */
export function sealedImage(plugin: Plugin, action: string, state: number): string | undefined {
  const key = `${plugin.dir}|${action}|${state}`;
  if (sealedImages.has(key)) return sealedImages.get(key);
  const names = [...(state === 0 ? ["off"] : state === 1 ? ["on"] : []), "icon", "key"];
  let found: string | undefined;
  for (const part of ownParts(plugin, action)) {
    for (const folder of IMAGE_FOLDERS) {
      for (const name of names) found ??= findImage(plugin.dir, `${folder}/${part}/${name}`);
    }
  }
  sealedImages.set(key, found);
  return found;
}

function codeKind(code: string | undefined): PluginKind | undefined {
  if (!code) return undefined;
  if (code.endsWith(".js")) return "node";
  if (/\.html?$/i.test(code)) return "html";
  try {
    accessSync(code, constants.X_OK);
    return statSync(code).isFile() ? "native" : undefined;
  } catch {
    return undefined;
  }
}

function readTrigger(encoder: JsonObject): Trigger {
  const description = objectField(encoder, "TriggerDescription") ?? {};
  const trigger: Trigger = {};
  const rotate = stringField(description, "Rotate");
  const push = stringField(description, "Push");
  const touch = stringField(description, "Touch");
  const longTouch = stringField(description, "LongTouch");
  if (rotate) trigger.rotate = rotate;
  if (push) trigger.push = push;
  if (touch) trigger.touch = touch;
  if (longTouch) trigger.longTouch = longTouch;
  return trigger;
}

function arrayField(value: JsonObject, key: string): JsonObject[] {
  const field = value[key];
  return Array.isArray(field) ? field.filter(isObject) : [];
}
