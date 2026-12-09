// The plugins Pocket Deck can host: their manifests and the Stream Deck+ profiles they ship.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isObject, objectField, parseJson, stringField, type JsonObject } from "./guards.ts";
import type { Trigger } from "./messages.ts";

export const STREAM_DECK_PLUS = 7;
export const PLUGINS_DIR = join(homedir(), "Library/Application Support/com.elgato.StreamDeck/Plugins");

export type Controller = "Keypad" | "Encoder";
export type ActionInfo = { uuid: string; name: string; trigger: Trigger };
/** One action placed on a profile, where the profile puts it. */
export type Slot = { controller: Controller; column: number; row: number; action: string; settings: JsonObject };
export type Profile = { id: string; plugin: string; name: string; title: string; slots: Slot[] };
export type Plugin = {
  uuid: string;
  name: string;
  version: string;
  dir: string;
  codePath: string;
  actions: Map<string, ActionInfo>;
  profiles: Profile[];
};

/**
 * Every installed plugin Pocket Deck can run, by name: one that runs on Node and ships a Stream Deck+ profile.
 * A plugin whose manifest or profile can't be read is left out rather than stopping the others.
 */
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
    .filter((plugin): plugin is Plugin => plugin !== undefined && plugin.profiles.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function readPlugin(dir: string): Plugin | undefined {
  const manifest = parseJson(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (!isObject(manifest)) return undefined;
  const uuid = stringField(manifest, "UUID");
  const codePath = stringField(manifest, "CodePath");
  if (!uuid || !codePath?.endsWith(".js")) return undefined;
  const actions = new Map<string, ActionInfo>();
  for (const action of arrayField(manifest, "Actions")) {
    const actionUuid = stringField(action, "UUID");
    if (actionUuid) actions.set(actionUuid, { uuid: actionUuid, name: stringField(action, "Name") ?? actionUuid, trigger: readTrigger(action) });
  }
  const profiles = arrayField(manifest, "Profiles")
    .filter((profile) => profile.DeviceType === STREAM_DECK_PLUS)
    .map((profile) => stringField(profile, "Name"))
    .filter((name): name is string => name !== undefined)
    .map((name) => readProfile(join(dir, `${name}.streamDeckProfile`), uuid, name))
    .filter((profile): profile is Profile => profile !== undefined);
  return {
    uuid,
    name: stringField(manifest, "Name") ?? uuid,
    version: stringField(manifest, "Version") ?? "0.0.0.0",
    dir,
    codePath,
    actions,
    profiles
  };
}

function readTrigger(action: JsonObject): Trigger {
  const description = objectField(objectField(action, "Encoder") ?? {}, "TriggerDescription") ?? {};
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

/**
 * A .streamDeckProfile is a zip: `<id>.sdProfile/manifest.json` names the profile and its current page,
 * and `<id>.sdProfile/Profiles/<PAGE>/manifest.json` places the page's actions by "column,row". Profiles
 * zipped on Windows name their entries with backslashes; they are matched as paths, and extracted by their
 * own names (unzip reads `\`, `*`, `?` and `[` in a name as a pattern, so those are escaped).
 */
export function readProfile(file: string, plugin: string, name: string): Profile | undefined {
  if (!existsSync(file)) return undefined;
  const entries = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((entry) => ({ entry, path: entry.replaceAll("\\", "/") }));
  const read = (entry: string): unknown => parseJson(execFileSync("unzip", ["-p", file, entry.replace(/[\\*?[]/g, "\\$&")], { encoding: "utf8" }));
  const top = entries.find(({ path }) => /^[^/]+\.sdProfile\/manifest\.json$/.test(path));
  const pages = entries.filter(({ path }) => /\.sdProfile\/Profiles\/[^/]+\/manifest\.json$/.test(path));
  if (!top || !pages.length) return undefined;
  const header = read(top.entry);
  if (!isObject(header)) return undefined;
  const current = stringField(objectField(header, "Pages") ?? {}, "Current")?.toLowerCase();
  const page = read((pages.find(({ path }) => current && path.toLowerCase().includes(`/profiles/${current}/`)) ?? pages[0]).entry);
  if (!isObject(page)) return undefined;
  const slots: Slot[] = [];
  for (const controller of arrayField(page, "Controllers")) {
    const type = controller.Type;
    if (type !== "Keypad" && type !== "Encoder") continue;
    for (const [position, action] of Object.entries(objectField(controller, "Actions") ?? {})) {
      const [column, row] = position.split(",").map(Number);
      const uuid = isObject(action) ? stringField(action, "UUID") : undefined;
      if (!uuid || !Number.isInteger(column) || !Number.isInteger(row) || !isObject(action)) continue;
      slots.push({ controller: type, column, row, action: uuid, settings: objectField(action, "Settings") ?? {} });
    }
  }
  // "Rex Deck+", "Volume Controller+ (Auto)": the "+" marks a Stream Deck+ profile, which every one here is.
  const profileName = stringField(header, "Name") ?? name;
  return { id: `${plugin}/${name}`, plugin, name, title: profileName.replace(/\s*\+(?=\s|$)/g, "").trim().toUpperCase(), slots };
}

function arrayField(value: JsonObject, key: string): JsonObject[] {
  const field = value[key];
  return Array.isArray(field) ? field.filter(isObject) : [];
}
