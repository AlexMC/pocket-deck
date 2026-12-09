// Installed Stream Deck plugins: their manifests (what each action is called, how it looks, how a dial
// describes itself), how their code runs, and the Stream Deck+ profiles they ship. Stream Deck's built-in
// actions come in the same shape, from the app's bundle, with no code.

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

/** How a plugin's code runs: on Node, as its own executable, or in a web view (which Pocket Deck can't do yet). */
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
};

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
  const manifest = parseJson(readFileSync(join(dir, "manifest.json"), "utf8"));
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
    profiles
  };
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
