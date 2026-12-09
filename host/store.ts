// Pocket Deck keeps its own settings, separate from the Stream Deck app's: each action's settings, each
// plugin's global settings, the profile on show, and the Macs paired with this station. Written atomically,
// a moment after a change. (Each panel keeps its own size, on its own Mac.)

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isObject, parseJson, stringField, type JsonObject } from "./guards.ts";

export const DEFAULT_PLUGINS = ["me.alexcarvalho.rexdeck", "me.alexcarvalho.printdeck"];

export function stateDir(): string {
  return process.env.POCKET_DECK_STATE_DIR ?? join(homedir(), "Library/Application Support/Pocket Deck");
}

/** `config.json` may list the plugin UUIDs to host; by default, Rex Deck and Print Deck. */
export function configuredPlugins(dir = stateDir()): string[] {
  const config = readJson(join(dir, "config.json"));
  const plugins = isObject(config) ? config.plugins : undefined;
  return Array.isArray(plugins) && plugins.every((plugin) => typeof plugin === "string") ? plugins : DEFAULT_PLUGINS;
}

export type PairedMac = { hash: string; name: string; paired: string };

type State = {
  global: Record<string, JsonObject>;
  actions: Record<string, JsonObject>;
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

  globalSettings(plugin: string): JsonObject {
    return this.state.global[plugin] ?? {};
  }

  setGlobalSettings(plugin: string, settings: JsonObject): void {
    this.state.global[plugin] = settings;
    this.save();
  }

  actionSettings(context: string): JsonObject | undefined {
    return this.state.actions[context];
  }

  setActionSettings(context: string, settings: JsonObject): void {
    this.state.actions[context] = settings;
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
    mkdirSync(this.dir, { recursive: true });
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.path);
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
    actions: objectMap(state.actions),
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
