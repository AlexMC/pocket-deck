// Pocket Deck keeps its own settings, separate from the Stream Deck app's: each action's settings, each
// plugin's global settings, the profile on show, and the Macs paired with this station. Written atomically,
// a moment after a change. (Each panel keeps its own size, on its own Mac.) The profiles to show are chosen in
// the app's menu and kept in config.json.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isObject, parseJson, stringField, type JsonObject } from "./guards.ts";

export function stateDir(): string {
  return process.env.POCKET_DECK_STATE_DIR ?? join(homedir(), "Library/Application Support/Pocket Deck");
}

/** The profile ids chosen to show (`config.json` `profiles`); null until a choice is made, which means every Stream Deck profile. */
export function chosenProfiles(dir = stateDir()): string[] | null {
  const config = readJson(join(dir, "config.json"));
  const profiles = isObject(config) ? config.profiles : undefined;
  return Array.isArray(profiles) && profiles.every((id) => typeof id === "string") ? profiles : null;
}

/** Saves the profiles to show, keeping anything else in `config.json` but the plugin choice it replaces. */
export function chooseProfiles(ids: readonly string[], dir = stateDir()): void {
  const config = readJson(join(dir, "config.json"));
  const { plugins: _, ...rest } = isObject(config) ? config : {};
  writeAtomically(dir, "config.json", { ...rest, profiles: [...new Set(ids)] });
}

export type PairedMac = { hash: string; name: string; paired: string };

/**
 * What Pocket Deck's own settings for an action were made from: the action in that place, and a fingerprint of the
 * profile's settings for it then. Either changing in the Stream Deck app makes the profile's settings win.
 */
export type ActionOrigin = { action: string; base: string };

type State = {
  global: Record<string, JsonObject>;
  /** For each plugin's own global settings, a fingerprint of the Stream Deck app's when Pocket Deck's were made. */
  globalBases: Record<string, string>;
  actions: Record<string, JsonObject>;
  origins: Record<string, ActionOrigin>;
  profile: string | null;
  paired: PairedMac[];
};

export class Store {
  private readonly dir: string;
  private readonly path: string;
  private readonly state: State;
  private timer: NodeJS.Timeout | undefined;

  constructor(dir = stateDir()) {
    this.dir = dir;
    this.path = join(dir, "state.json");
    this.state = parseState(readJson(this.path));
  }

  /** Pocket Deck's own global settings for a plugin, if it has any. */
  globalSettings(plugin: string): JsonObject | undefined {
    return this.state.global[plugin];
  }

  /** Absent for settings kept before Pocket Deck noted what they were made from. */
  globalBase(plugin: string): string | undefined {
    return this.state.globalBases[plugin];
  }

  setGlobalSettings(plugin: string, settings: JsonObject, base: string): void {
    this.state.global[plugin] = settings;
    this.state.globalBases[plugin] = base;
    this.save();
  }

  forgetGlobalSettings(plugin: string): void {
    delete this.state.global[plugin];
    delete this.state.globalBases[plugin];
    this.save();
  }

  actionSettings(context: string): JsonObject | undefined {
    return this.state.actions[context];
  }

  /** Absent for settings kept before Pocket Deck noted where they came from. */
  actionOrigin(context: string): ActionOrigin | undefined {
    return this.state.origins[context];
  }

  setActionSettings(context: string, settings: JsonObject, origin: ActionOrigin): void {
    this.state.actions[context] = settings;
    this.state.origins[context] = origin;
    this.save();
  }

  forgetActionSettings(context: string): void {
    delete this.state.actions[context];
    delete this.state.origins[context];
    this.save();
  }

  get profile(): string | null {
    return this.state.profile;
  }

  set profile(id: string | null) {
    this.state.profile = id;
    this.save();
  }

  get paired(): readonly PairedMac[] {
    return this.state.paired;
  }

  addPaired(mac: PairedMac): void {
    this.state.paired.push(mac);
    this.flush();
  }

  clearPaired(): void {
    this.state.paired = [];
    this.flush();
  }

  /** Writes now: for exit, and for pairing changes, which must not be lost. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    writeAtomically(this.dir, "state.json", this.state);
  }

  private save(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }
}

function parseState(value: unknown): State {
  const state = isObject(value) ? value : {};
  const paired = Array.isArray(state.paired) ? state.paired.filter(isObject) : [];
  return {
    global: objectMap(state.global),
    globalBases: Object.fromEntries(
      Object.entries(isObject(state.globalBases) ? state.globalBases : {}).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    ),
    actions: objectMap(state.actions),
    origins: Object.fromEntries(
      Object.entries(objectMap(state.origins)).flatMap(([context, origin]): [string, ActionOrigin][] => {
        const action = stringField(origin, "action");
        const base = stringField(origin, "base");
        return action && base ? [[context, { action, base }]] : [];
      })
    ),
    profile: typeof state.profile === "string" ? state.profile : null,
    paired: paired.flatMap((mac) => {
      const hash = stringField(mac, "hash");
      const name = stringField(mac, "name");
      const date = stringField(mac, "paired");
      return hash && name && date ? [{ hash, name, paired: date }] : [];
    })
  };
}

function objectMap(value: unknown): Record<string, JsonObject> {
  return Object.fromEntries(Object.entries(isObject(value) ? value : {}).filter((entry): entry is [string, JsonObject] => isObject(entry[1])));
}

function readJson(path: string): unknown {
  try {
    return parseJson(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Pretty JSON, readable only by this user, replacing the file in one step. */
function writeAtomically(dir: string, name: string, value: unknown): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}
