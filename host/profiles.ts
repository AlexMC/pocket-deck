// Stream Deck+ profiles: the user's own, from the Stream Deck app's ProfilesV3 folder, and the ones plugins ship
// zipped. Both have the same layout: a `<id>.sdProfile/manifest.json` naming the profile and its pages, and a
// `Profiles/<PAGE>/manifest.json` per page placing its actions by "column,row", with the page's custom images
// beside it.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataUrl } from "./images.ts";
import { isObject, numberField, objectField, parseJson, stringField, type JsonObject } from "./guards.ts";

export const PROFILES_DIR = join(homedir(), "Library/Application Support/com.elgato.StreamDeck/ProfilesV3");
export const STREAM_DECK_PLUS_MODEL = "20GBD9901";
/** The source of the user's own profiles; plugin-shipped ones name their plugin. */
export const STREAM_DECK = "Stream Deck";

export type Controller = "Keypad" | "Encoder";
export type TitleAlignment = "top" | "middle" | "bottom";

/** How one state of an action looks: from a profile (per placed action) or a plugin manifest (per action). */
export type StateStyle = {
  /** A file path or a data URL. */
  image?: string;
  title?: string;
  showTitle?: boolean;
  align?: TitleAlignment;
  color?: string;
  family?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  outline?: number;
};

/** One action placed on a page. */
export type Slot = {
  controller: Controller;
  column: number;
  row: number;
  action: string;
  /** The plugin the profile says the action belongs to (some profiles name the action here instead). */
  plugin?: string;
  /** What the profile calls that plugin: the only name a plugin with an encrypted manifest has. */
  pluginName?: string;
  /** The version of that plugin the profile was saved with: all a plugin with an encrypted manifest tells. */
  pluginVersion?: string;
  name?: string;
  settings: JsonObject;
  state: number;
  states: StateStyle[];
  /** One title for every state. */
  linkedTitle: boolean;
};

export type Page = { id: string; slots: Slot[] };

/** The plugin-shipped profile a Stream Deck profile was made from, whose v4 settings it inherits. */
export type Legacy = { plugin: string; entry: string; actions: Map<string, string> };

export type Profile = {
  /** `sd:<UUID>` or `plugin:<pluginUUID>/<entry>`. */
  id: string;
  /** As Stream Deck names it, e.g. "Rex Deck+". */
  name: string;
  /** For the tab, e.g. "REX DECK". */
  title: string;
  /** "Stream Deck", or the name of the plugin that ships it. */
  source: string;
  /** The shipping plugin's UUID and its manifest's name for the profile (plugin-shipped profiles only). */
  plugin?: string;
  entry?: string;
  pages: Page[];
  /** The page Stream Deck last showed. */
  current: number;
  legacy?: Legacy;
};

/** Where a profile's files come from: a folder, or a zip. */
type Reader = {
  header: unknown;
  folders: string[];
  page: (folder: string) => unknown;
  image: (folder: string, name: string) => string | undefined;
};

/** The user's Stream Deck+ profiles. One that can't be read is left out rather than hiding the others. */
export function readStreamDeckProfiles(dir = PROFILES_DIR): Profile[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sdProfile"))
    .map((name) => {
      try {
        return readProfileFolder(join(dir, name));
      } catch {
        return undefined;
      }
    })
    .filter((profile): profile is Profile => profile !== undefined);
}

function readProfileFolder(dir: string): Profile | undefined {
  const header = readJson(join(dir, "manifest.json"));
  if (!isObject(header) || stringField(objectField(header, "Device") ?? {}, "Model") !== STREAM_DECK_PLUS_MODEL) return undefined;
  const pagesDir = join(dir, "Profiles");
  const folders = existsSync(pagesDir) ? readdirSync(pagesDir).filter((folder) => existsSync(join(pagesDir, folder, "manifest.json"))) : [];
  const uuid = dir.slice(dir.lastIndexOf("/") + 1, -".sdProfile".length);
  return parseProfile(
    {
      header,
      folders,
      page: (folder) => readJson(join(pagesDir, folder, "manifest.json")),
      image: (folder, name) => {
        const path = join(pagesDir, folder, name);
        return existsSync(path) ? path : undefined;
      }
    },
    { id: `sd:${uuid}`, source: STREAM_DECK, name: uuid }
  );
}

/**
 * A plugin's zipped profile. Profiles zipped on Windows name their entries with backslashes; they are matched
 * as paths, and extracted by their own names (unzip reads `\`, `*`, `?` and `[` in a name as a pattern, so
 * those are escaped).
 */
export function readZipProfile(file: string, plugin: { uuid: string; name: string }, entry: string): Profile | undefined {
  if (!existsSync(file)) return undefined;
  const entries = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((name) => ({ name, path: name.replaceAll("\\", "/") }));
  const extract = (path: string): Buffer | undefined => {
    const found = entries.find((candidate) => candidate.path === path);
    return found ? execFileSync("unzip", ["-p", file, found.name.replace(/[\\*?[]/g, "\\$&")], { maxBuffer: 64 * 1024 * 1024 }) : undefined;
  };
  const top = entries.find(({ path }) => /^[^/]+\.sdProfile\/manifest\.json$/.test(path));
  if (!top) return undefined;
  const root = top.path.slice(0, top.path.indexOf("/"));
  const pagePattern = new RegExp(`^${escapeRegExp(root)}/Profiles/([^/]+)/manifest\\.json$`);
  const folders = entries.flatMap(({ path }) => pagePattern.exec(path)?.[1] ?? []);
  const json = (path: string): unknown => {
    const bytes = extract(path);
    return bytes ? parseJson(bytes.toString("utf8")) : undefined;
  };
  return parseProfile(
    {
      header: json(top.path),
      folders,
      page: (folder) => json(`${root}/Profiles/${folder}/manifest.json`),
      image: (folder, name) => {
        const bytes = extract(`${root}/Profiles/${folder}/${name.replaceAll("\\", "/")}`);
        return bytes ? dataUrl(bytes, name) : undefined;
      }
    },
    { id: `plugin:${plugin.uuid}/${entry}`, source: plugin.name, plugin: plugin.uuid, entry, name: entry.split("/").pop() ?? entry }
  );
}

function parseProfile(reader: Reader, base: { id: string; source: string; plugin?: string; entry?: string; name: string }): Profile | undefined {
  const { header } = reader;
  if (!isObject(header) || !reader.folders.length) return undefined;
  const pagesInfo = objectField(header, "Pages") ?? {};
  const listed = Array.isArray(pagesInfo.Pages) ? pagesInfo.Pages.filter((id): id is string => typeof id === "string") : [];
  let pages = listed.flatMap((id) => {
    const folder = folderFor(id, reader.folders);
    return folder ? [{ id, folder }] : [];
  });
  // No page list it can follow (older profiles): every page but the empty template.
  if (!pages.length) {
    const template = folderFor(stringField(pagesInfo, "Default") ?? "", reader.folders);
    const folders = reader.folders.filter((folder) => folder !== template);
    pages = (folders.length ? folders : reader.folders).map((folder) => ({ id: folder, folder }));
  }
  const currentFolder = folderFor(stringField(pagesInfo, "Current") ?? "", reader.folders);
  const parsed = pages.map(({ id, folder }) => ({ id, slots: parseSlots(reader.page(folder), (name) => reader.image(folder, name)) }));
  const name = stringField(header, "Name") ?? base.name;
  const { name: _, ...rest } = base;
  return {
    ...rest,
    name,
    title: profileTitle(name),
    pages: parsed,
    current: Math.max(0, pages.findIndex(({ folder }) => folder === currentFolder))
  };
}

/** "Rex Deck+", "Volume Controller+ (Auto)": the "+" marks a Stream Deck+ profile, which every one here is. */
export function profileTitle(name: string): string {
  return name.replace(/\s*\+(?=\s|$)/g, "").trim().toUpperCase();
}

function parseSlots(page: unknown, image: (name: string) => string | undefined): Slot[] {
  if (!isObject(page) || !Array.isArray(page.Controllers)) return [];
  const slots: Slot[] = [];
  for (const controller of page.Controllers.filter(isObject)) {
    const type = controller.Type;
    if (type !== "Keypad" && type !== "Encoder") continue;
    for (const [position, action] of Object.entries(objectField(controller, "Actions") ?? {})) {
      const [column, row] = position.split(",").map(Number);
      if (!Number.isInteger(column) || !Number.isInteger(row)) continue;
      const slot = parseAction(action, type, column, row, image);
      if (slot) slots.push(slot);
    }
  }
  return slots;
}

/** One action as a profile stores it: placed on a page, or a step of a multi action. */
export function parseAction(value: unknown, controller: Controller, column: number, row: number, image: (name: string) => string | undefined = () => undefined): Slot | undefined {
  if (!isObject(value)) return undefined;
  const action = stringField(value, "UUID");
  if (!action) return undefined;
  const owner = objectField(value, "Plugin") ?? {};
  const plugin = stringField(owner, "UUID");
  const pluginName = stringField(owner, "Name");
  const pluginVersion = stringField(owner, "Version");
  // Stream Deck keeps names as typed ("World Clock "): trimmed, for the skins and the log.
  const name = stringField(value, "Name")?.trim();
  const states = Array.isArray(value.States) ? value.States.map((state) => parseStateStyle(isObject(state) ? state : {}, image)) : [];
  return {
    controller,
    column,
    row,
    action,
    ...(plugin ? { plugin } : {}),
    ...(pluginName ? { pluginName } : {}),
    ...(pluginVersion ? { pluginVersion } : {}),
    ...(name ? { name } : {}),
    settings: objectField(value, "Settings") ?? {},
    state: Math.max(0, Math.min(Math.trunc(numberField(value, "State") ?? 0), Math.max(states.length - 1, 0))),
    states,
    linkedTitle: value.LinkedTitle !== false
  };
}

export function parseStateStyle(state: JsonObject, image: (name: string) => string | undefined): StateStyle {
  const style: StateStyle = {};
  const file = stringField(state, "Image");
  const resolved = file ? image(file) : undefined;
  if (resolved) style.image = resolved;
  const title = stringField(state, "Title");
  if (title !== undefined) style.title = title;
  if (typeof state.ShowTitle === "boolean") style.showTitle = state.ShowTitle;
  const align = state.TitleAlignment;
  if (align === "top" || align === "middle" || align === "bottom") style.align = align;
  const color = stringField(state, "TitleColor");
  if (color && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) style.color = color;
  const family = stringField(state, "FontFamily");
  if (family) style.family = family;
  const size = numberField(state, "FontSize");
  if (size !== undefined && size > 0) style.size = size;
  const fontStyle = stringField(state, "FontStyle");
  if (fontStyle) {
    style.bold = fontStyle.includes("Bold");
    style.italic = fontStyle.includes("Italic");
  }
  if (typeof state.FontUnderline === "boolean") style.underline = state.FontUnderline;
  const outline = numberField(state, "OutlineThickness");
  if (outline !== undefined && outline >= 0) style.outline = outline;
  return style;
}

/**
 * A page id's folder: the id uppercased, or (in profiles plugins ship) the UUID's 16 bytes in base32hex
 * followed by one more letter.
 */
function folderFor(id: string, folders: string[]): string | undefined {
  if (!id) return undefined;
  const upper = id.toUpperCase();
  const encoded = base32hex(id);
  return folders.find((folder) => {
    const name = folder.toUpperCase();
    return name === upper || (encoded !== undefined && (name === encoded || (name.length === encoded.length + 1 && name.startsWith(encoded))));
  });
}

function base32hex(uuid: string): string | undefined {
  const hex = uuid.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) return undefined;
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of Buffer.from(hex, "hex")) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

// ---- Choosing which to show

/** What the app's Profiles menu lists. */
export type ProfileChoice = { id: string; name: string; source: string; shown: boolean };

/**
 * Every profile Pocket Deck offers, in menu order: the user's own by name, then those plugins ship (by plugin,
 * then name) unless the user has a Stream Deck profile of the same name. Such a Stream Deck profile was most
 * likely made from the plugin's, so it inherits the settings Pocket Deck kept for the plugin's (see Legacy).
 */
export function offeredProfiles(own: readonly Profile[], shipped: readonly Profile[]): Profile[] {
  const byName = (a: Profile, b: Profile) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const names = new Set(own.map((profile) => profile.name));
  const mine = [...own].sort(byName).map((profile) => {
    const from = shipped.find((candidate) => candidate.name === profile.name);
    const page = from?.pages[from.current];
    if (!from?.plugin || from.entry === undefined || !page) return profile;
    const actions = new Map(page.slots.map((slot) => [`${slot.controller}|${slot.column},${slot.row}`, slot.action]));
    return { ...profile, legacy: { plugin: from.plugin, entry: from.entry, actions } };
  });
  const theirs = shipped.filter((profile) => !names.has(profile.name)).sort((a, b) => a.source.localeCompare(b.source) || byName(a, b));
  return [...mine, ...theirs];
}

/** The profiles to show: the chosen ones, or before any choice every one of the user's own. */
export function shownProfiles(offered: readonly Profile[], chosen: readonly string[] | null): Profile[] {
  return offered.filter((profile) => (chosen === null ? profile.source === STREAM_DECK : chosen.includes(profile.id)));
}

export function profileChoices(offered: readonly Profile[], shown: readonly Profile[]): ProfileChoice[] {
  return offered.map((profile) => ({ id: profile.id, name: profile.name, source: profile.source, shown: shown.includes(profile) }));
}

function readJson(path: string): unknown {
  try {
    return parseJson(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
