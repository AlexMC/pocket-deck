// A virtual Stream Deck+ that runs plugins the way the Stream Deck app does: it shows the chosen profiles page by
// page, launches the Node and native plugins their actions belong to, speaks the Stream Deck SDK WebSocket
// protocol to them, does Stream Deck's built-in actions itself, turns panel input into key, dial and touch
// events, and keeps what the plugins draw for the panel.

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { WebSocketServer, type WebSocket } from "ws";
import {
  DELAY,
  dialPush,
  dialTrigger,
  dialTurn,
  isBuiltin,
  isVolumeDial,
  keyPress,
  builtinSupported,
  mediaIcon,
  MULTIMEDIA,
  PAGE_INDICATOR,
  ROUTINE,
  ROUTINE_SWITCH,
  type Effect,
  type Executor
} from "./builtins.ts";
import { glanceOf, parseDialGlance, parseGlance } from "./glance.ts";
import { canonicalJson, isObject, numberField, parseJson, stringField, type JsonObject } from "./guards.ts";
import { drawable, findImage, imageData } from "./images.ts";
import { isBuiltinLayout, readLayout, restyle } from "./layouts.ts";
import {
  DIAL_COUNT,
  KEY_COUNT,
  type DialFeedback,
  type DialGlance,
  type DialView,
  type Glance,
  type HostMessage,
  type KeyTitle,
  type KeyView,
  type Snapshot,
  type Trigger
} from "./messages.ts";
import { sealedImage, sealedLayout, type ActionInfo, type Plugin } from "./plugins.ts";
import { parseAction, type Controller, type Profile, type Slot, type StateStyle } from "./profiles.ts";
import type { ActionOrigin, Store } from "./store.ts";

export const DEVICE_ID = "pocketdeck";
export const LINK_PREFIX = "pocketdeck://plugins/message";

/**
 * What a plugin sees of the host's environment: what macOS gives an app it opens. Pocket Deck may have been started
 * from a shell, whose environment holds tokens and keys that plugins have no business with, and some plugins print
 * their whole environment to the log (Weather does).
 */
const PLUGIN_ENV = ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "TMPDIR", "LANG", "__CF_USER_TEXT_ENCODING", "XPC_FLAGS", "XPC_SERVICE_NAME"];

function pluginEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => PLUGIN_ENV.includes(name) || name.startsWith("LC_")));
}

const DEVICE_INFO = { name: "Pocket Deck", size: { columns: 4, rows: 2 }, type: 7 };
const RESTART_MS = 2000;
const KILL_AFTER_MS = 3000;
const DEFAULT_LAYOUT = "$X1";
const VOLUME_LAYOUT = "$B1";

/** One action placed on one page of one profile (or a step of a multi action placed there): its "context". */
type Instance = {
  context: string;
  profile: Profile;
  page: number;
  slot: Slot;
  /** Key index (row × 4 + column) or dial index (column). */
  index: number;
  /** The plugin the action belongs to, installed or built in, when known. */
  plugin?: Plugin;
  action?: ActionInfo;
  /** Its plugin is one Pocket Deck runs. */
  runs: boolean;
  /** A built-in action Pocket Deck does itself. */
  builtin: boolean;
  settings: JsonObject;
  state: number;
  /** What the plugin set with setImage / setTitle, per state. */
  images: (string | undefined)[];
  titles: (string | undefined)[];
  canvas?: string;
  feedback: Omit<DialFeedback, "layout">;
  /** Everything setFeedback set, by item key, for a plugin's own layout: each key's properties merged as they come. */
  items: Record<string, JsonObject>;
  layout?: string;
  trigger: Trigger;
  /** What the plugin says the key or dial means (sent under Pocket Deck only); null: a key it left blank. */
  glance?: Glance | null;
  dialGlance?: DialGlance;
  /** The multi action this is a step of. */
  parent?: Instance;
  /** A multi action's steps, and its alternate steps (state 1). */
  routine: Instance[];
  routineAlt: Instance[];
};

type Running = {
  plugin: Plugin;
  runtimeId: string;
  child?: ChildProcess;
  socket?: WebSocket;
  restart?: NodeJS.Timeout;
  stopping: boolean;
  /** Deep links that arrived before the plugin connected. */
  pending: string[];
  /** A launch is waiting for the previous process to exit. */
  waiting?: boolean;
  /** Runs in the app's web view (an HTML plugin), not as a process. */
  web?: boolean;
};

/** A web plugin to start: what the app's web view needs to load it and connect it to this deck, as Stream Deck does. */
export type WebPluginStart = { uuid: string; runtimeId: string; html: string; dir: string; port: number; info: string };

/** Where HTML plugins run: the app's hidden web views. Without it (tests of other things, a bare host) they can't. */
export type WebPlugins = { start(plugin: WebPluginStart): void; stop(uuid: string): void };

type Options = { nodePath: string; log: (line: string) => void; executor: Executor; web?: WebPlugins; version?: string };

export type Library = {
  /** The profiles to show, in tab order. */
  profiles: Profile[];
  /** Every installed plugin. */
  plugins: Plugin[];
  /** Stream Deck's built-in actions, for their names and icons. */
  builtins: Plugin[];
};

export class Deck {
  private shown: Profile[] = [];
  private hostedPlugins: Plugin[] = [];
  private readonly instances: Instance[] = [];
  private readonly byContext = new Map<string, Instance>();
  /** Each profile's page instances, by `profile.id` then page index. */
  private readonly pageInstances = new Map<string, Instance[][]>();
  private readonly pages = new Map<string, number>();
  private readonly running = new Map<string, Running>();
  private readonly listeners = new Set<(message: HostMessage) => void>();
  /** What each held key and dial was pressed on, so its release reaches the same action after a page change. */
  private readonly keysDown = new Map<number, Instance>();
  private readonly dialsDown = new Map<number, Instance>();
  private readonly profilePlugins = new Map<string, Set<string>>();
  /** Each action's plugin and manifest entry, installed or built in, by action UUID. */
  private readonly owners = new Map<string, { plugin: Plugin; action: ActionInfo }>();
  private readonly installed = new Map<string, Plugin>();
  private readonly builtins: Plugin[];
  /** What Pocket Deck can't run, as logged: once each, however often the profiles are read again. */
  private readonly cannotLogged = new Set<string>();
  private server: WebSocketServer | undefined;
  private port = 0;
  private active = false;
  /** Whether our plugin copies publish to the deck-attention bus; Stream Deck's copies do while the deck is connected. */
  private publishing = true;
  private current: Profile | null;
  private previous: Profile | null = null;
  private attention = new Set<string>();
  private attentionSummary = { count: 0, urgent: false };
  /** Plugins already logged for sending a glance Pocket Deck can't read: once each. */
  private readonly badGlances = new Set<string>();
  private readonly store: Store;
  private readonly options: Options;

  constructor(library: Library, store: Store, options: Options) {
    this.store = store;
    this.options = options;
    this.builtins = library.builtins;
    this.usePlugins(library.plugins);
    this.arrange(library.profiles, new Map());
    this.current = this.shown.find((profile) => profile.id === store.profile) ?? this.shown[0] ?? null;
    // Known from the start, so a deep link that launched the app waits for its plugin.
    for (const plugin of this.hostedPlugins) this.running.set(plugin.uuid, { plugin, runtimeId: "", stopping: true, pending: [] });
  }

  /** The profiles shown, in tab order. */
  get profiles(): readonly Profile[] {
    return this.shown;
  }

  /** The plugins Pocket Deck runs: the Node, native and (with the app) HTML ones the shown profiles use. */
  get hosted(): readonly Plugin[] {
    return this.hostedPlugins;
  }

  /**
   * Shows `profiles` as they are now, after the user edited them in the Stream Deck app, with `plugins` as they're
   * installed now when they changed too. An action left as it was carries on untouched; an edited, added or removed
   * one disappears and appears for its plugin, as on the deck; plugins no shown profile uses any more stop, newly
   * used ones start, and updated ones start again with their new code.
   */
  reload(profiles: Profile[], plugins?: Plugin[]): void {
    const viewBefore = new Set(this.onView());
    const before = new Map(this.instances.filter((instance) => !instance.parent).map((instance) => [instance.context, instance]));
    const hostedBefore = new Map(this.hostedPlugins.map((plugin) => [plugin.uuid, plugin]));
    // A plugin that didn't change stays the same object, so its actions are seen not to have changed.
    if (plugins) {
      this.usePlugins(
        plugins.map((plugin) => {
          const old = this.installed.get(plugin.uuid);
          return old && old.stamp === plugin.stamp && old.dir === plugin.dir ? old : plugin;
        })
      );
    }
    this.arrange(profiles, before);
    const byId = (profile: Profile | null) => (profile ? profiles.find((candidate) => candidate.id === profile.id) : undefined);
    this.current = byId(this.current) ?? profiles[0] ?? null;
    this.previous = byId(this.previous) ?? null;
    const viewNow = new Set(this.onView());
    // An updated plugin is about to start again: its new code hears of its actions when it connects, not the old.
    const updated = new Set(this.hostedPlugins.filter((plugin) => hostedBefore.has(plugin.uuid) && hostedBefore.get(plugin.uuid) !== plugin).map((plugin) => plugin.uuid));
    const told = (instance: Instance) => instance.runs && !(instance.plugin && updated.has(instance.plugin.uuid));
    if (this.active) {
      for (const instance of viewBefore) if (!viewNow.has(instance) && told(instance)) this.sendAction(instance, "willDisappear", this.payload(instance));
      for (const instance of viewNow) if (!viewBefore.has(instance) && told(instance)) this.sendAction(instance, "willAppear", this.payload(instance));
    }
    const hostedNow = new Set(this.hostedPlugins.map((plugin) => plugin.uuid));
    for (const uuid of hostedBefore.keys()) if (!hostedNow.has(uuid)) void this.halt(uuid);
    for (const plugin of this.hostedPlugins) {
      const was = hostedBefore.get(plugin.uuid);
      if (was === plugin) continue;
      if (!this.running.has(plugin.uuid)) this.running.set(plugin.uuid, { plugin, runtimeId: "", stopping: true, pending: [] });
      if (!this.active) continue;
      if (!was) this.launch(plugin);
      // Updated: the old code stops before the new starts, never both at once.
      else void this.halt(plugin.uuid).then(() => this.active && this.hostedPlugins.includes(plugin) && this.launch(plugin));
    }
    this.options.log(`Profiles changed: showing ${profiles.map((profile) => profile.name).join(", ") || "no profiles"}`);
    this.readVolumes();
    this.emitSnapshot();
  }

  /** The installed plugins, and so who owns which action. */
  private usePlugins(plugins: Plugin[]): void {
    this.installed.clear();
    this.owners.clear();
    for (const plugin of plugins) this.installed.set(plugin.uuid, plugin);
    for (const plugin of [...this.builtins, ...plugins]) {
      for (const action of plugin.actions.values()) this.owners.set(action.uuid, { plugin, action });
    }
  }

  /**
   * Whose action a slot holds and what it is: its plugin's manifest says, else, for a plugin whose manifest is
   * encrypted, the profile does (it names the plugin, the action and their names). Such an action changes its own
   * states, as Pocket Deck can't know whether its manifest leaves them to the deck.
   */
  private ownerOf(slot: Slot): { plugin: Plugin; action: ActionInfo } | undefined {
    const known = this.owners.get(slot.action);
    if (known) return known;
    const plugin = slot.plugin ? this.installed.get(slot.plugin) : undefined;
    if (!plugin?.sealed) return undefined;
    if (plugin.name === plugin.uuid && slot.pluginName) plugin.name = slot.pluginName;
    if (plugin.version === "0.0.0.0" && slot.pluginVersion) plugin.version = slot.pluginVersion;
    const layout = slot.controller === "Encoder" ? sealedLayout(plugin, slot.action) : undefined;
    return {
      plugin,
      action: { uuid: slot.action, name: slot.name ?? slot.action, trigger: {}, states: [], disableAutomaticStates: true, ...(layout ? { layout } : {}) }
    };
  }

  /**
   * Places every action of `profiles`, replacing what was placed before. An action placed before exactly as it is
   * now keeps its instance, with what its plugin drew, its state and its settings; `before` has them by context.
   */
  private arrange(profiles: Profile[], before: Map<string, Instance>): void {
    this.shown = profiles;
    this.instances.length = 0;
    this.byContext.clear();
    this.pageInstances.clear();
    this.profilePlugins.clear();
    const used = new Set<Plugin>();
    const cannot = new Map<string, { reason: string; names: Set<string> }>();

    const register = (instance: Instance): void => {
      const { slot, plugin, action } = instance;
      this.instances.push(instance);
      this.byContext.set(instance.context, instance);
      if (instance.runs && plugin) used.add(plugin);
      else if (!instance.builtin && slot.action !== DELAY) {
        const why = isBuiltin(slot.action)
          ? { id: slot.action, reason: "Pocket Deck doesn't do this built-in action" }
          : !plugin
            ? { id: slot.plugin ?? slot.action, reason: "its plugin isn't installed" }
            : plugin.kind === "html"
              ? { id: plugin.uuid, reason: `${plugin.name} is an HTML plugin, which needs the Pocket Deck app to run` }
              : !action
                ? { id: plugin.uuid, reason: `${plugin.name}'s manifest doesn't list it` }
                : { id: plugin.uuid, reason: `${plugin.name} has no code Pocket Deck can run` };
        const entry = cannot.get(why.id) ?? { reason: why.reason, names: new Set<string>() };
        entry.names.add((action?.name ?? slot.name ?? slot.action).trim());
        cannot.set(why.id, entry);
      }
      if (plugin) {
        const set = this.profilePlugins.get(instance.profile.id) ?? new Set<string>();
        set.add(plugin.uuid);
        this.profilePlugins.set(instance.profile.id, set);
      }
    };
    // An unchanged action, with its multi action steps: the same instance, in the profile as now read.
    const keep = (instance: Instance, profile: Profile, page: number): void => {
      instance.profile = profile;
      instance.page = page;
      register(instance);
      for (const step of [...instance.routine, ...instance.routineAlt]) keep(step, profile, page);
    };

    const place = (profile: Profile, page: number, slot: Slot, key: string, parent?: Instance): Instance => {
      const context = contextOf(key);
      const owner = this.ownerOf(slot);
      const plugin = owner?.plugin ?? (slot.plugin ? this.installed.get(slot.plugin) : undefined);
      const old = parent ? undefined : before.get(context);
      if (old && old.plugin === plugin && canonicalJson(old.slot) === canonicalJson(slot)) {
        keep(old, profile, page);
        return old;
      }
      const builtin = isBuiltin(slot.action);
      const runs =
        !builtin && owner !== undefined && (plugin?.kind === "node" || plugin?.kind === "native" || (plugin?.kind === "html" && this.options.web !== undefined));
      const instance: Instance = {
        context,
        profile,
        page,
        slot,
        index: slot.controller === "Keypad" ? slot.row * 4 + slot.column : slot.column,
        ...(plugin ? { plugin } : {}),
        ...(owner ? { action: owner.action } : {}),
        runs,
        builtin: builtin && builtinSupported(slot.action, slot.controller, slot.settings),
        settings: this.settingsFor(profile, page, slot, context),
        state: slot.state,
        images: [],
        titles: [],
        feedback: {},
        items: {},
        trigger: { ...owner?.action.trigger, ...(builtin && slot.controller === "Encoder" ? dialTrigger(slot.action, slot.settings) : {}) },
        ...(parent ? { parent } : {}),
        routine: [],
        routineAlt: []
      };
      register(instance);
      if (slot.action === ROUTINE || slot.action === ROUTINE_SWITCH) {
        for (const [field, list] of [["Routine", instance.routine], ["RoutineAlt", instance.routineAlt]] as const) {
          const steps = slot.settings[field];
          if (!Array.isArray(steps)) continue;
          steps.forEach((step, i) => {
            const child = parseAction(step, slot.controller, slot.column, slot.row);
            if (child) list.push(place(profile, page, child, `${key}|${field === "Routine" ? "routine" : "routineAlt"}|${i}`, instance));
          });
        }
      }
      return instance;
    };

    for (const profile of profiles) {
      this.pageInstances.set(
        profile.id,
        profile.pages.map((page, pageIndex) =>
          page.slots.map((slot) => place(profile, pageIndex, slot, `${profile.id}|${page.id}|${slot.controller}|${slot.column},${slot.row}`))
        )
      );
      // A page that's gone shows the profile's last.
      const page = this.pages.get(profile.id) ?? profile.current;
      this.pages.set(profile.id, Math.max(0, Math.min(page, profile.pages.length - 1)));
    }
    for (const [id, { reason, names }] of cannot) {
      const line = `Can't run ${[...names].join(", ")} (${id}): ${reason}`;
      if (this.cannotLogged.has(line)) continue;
      this.cannotLogged.add(line);
      this.options.log(line);
    }
    this.hostedPlugins = [...used].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Pocket Deck's own settings for an action, while they are newer than the profile's: once the action changes in
   * the Stream Deck app (its settings there are no longer those Pocket Deck's were made from, or another action
   * sits in its place), the profile's win and Pocket Deck's are dropped. Settings kept before Pocket Deck noted
   * where they came from are taken as made from the profile as it is now. A Stream Deck profile made from a
   * plugin's inherits, on the page that plugin profile had, the settings Pocket Deck v4 kept for that profile's
   * actions.
   */
  private settingsFor(profile: Profile, page: number, slot: Slot, context: string): JsonObject {
    const origin = originOf(slot);
    const own = this.store.actionSettings(context);
    if (own) {
      const from = this.store.actionOrigin(context);
      if (!from) this.store.setActionSettings(context, own, origin);
      else if (from.action !== origin.action || from.base !== origin.base) {
        this.store.forgetActionSettings(context);
        return slot.settings;
      }
      return own;
    }
    const legacy = profile.legacy;
    const position = `${slot.controller}|${slot.column},${slot.row}`;
    if (legacy && page === 0 && legacy.actions.get(position) === slot.action) {
      const old = this.store.actionSettings(contextOf(`${legacy.plugin}/${legacy.entry}|${position}`));
      if (old) {
        this.store.setActionSettings(context, old, origin);
        return old;
      }
    }
    return slot.settings;
  }

  /**
   * A plugin's global settings: Pocket Deck's own while they're newer than the Stream Deck app's (where an API key
   * entered in the Stream Deck app lives), else the Stream Deck app's. Once the Stream Deck app's change, they win
   * and Pocket Deck's are dropped, as for an action's settings. Pocket Deck's kept before it noted what they were
   * made from are taken as made from the Stream Deck app's as they are now.
   */
  private async globalSettingsFor(plugin: string): Promise<JsonObject> {
    const theirs = await this.options.executor.streamDeckGlobalSettings(plugin);
    const own = this.store.globalSettings(plugin);
    if (!own) return theirs ?? {};
    const base = this.store.globalBase(plugin);
    const now = fingerprint(theirs ?? null);
    if (base === undefined) this.store.setGlobalSettings(plugin, own, now);
    else if (base !== now) {
      this.store.forgetGlobalSettings(plugin);
      return theirs ?? {};
    }
    return own;
  }

  private async globalSettingsSent(plugin: string, settings: JsonObject): Promise<void> {
    const theirs = await this.options.executor.streamDeckGlobalSettings(plugin);
    this.store.setGlobalSettings(plugin, settings, fingerprint(theirs ?? null));
  }

  /** Opens the WebSocket the plugins connect to. */
  async listen(): Promise<void> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    this.server = server;
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address();
    this.port = typeof address === "object" && address ? address.port : 0;
    server.on("connection", (socket) => this.accept(socket));
  }

  subscribe(listener: (message: HostMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs the plugins, or stops them (while a Stream Deck+ is connected). */
  setActive(active: boolean): void {
    // Links that waited for a deck that is now resting would arrive out of context later.
    if (!active) for (const run of this.running.values()) run.pending = [];
    if (active === this.active) return;
    this.active = active;
    this.options.log(active ? "Hosting plugins" : "Resting: plugins stopped");
    for (const plugin of this.hosted) {
      if (active) this.launch(plugin);
      else void this.halt(plugin.uuid);
    }
    if (active) this.readVolumes();
    this.emitSnapshot();
  }

  /** Restarts running plugins when it changes: they read it once, at launch. */
  setPublishing(publishing: boolean): void {
    if (publishing === this.publishing) return;
    this.publishing = publishing;
    if (!this.active) return;
    this.options.log(publishing ? "Plugins publish to the bus: restarting them" : "Stream Deck's plugins publish to the bus: restarting ours");
    for (const plugin of this.hosted) {
      void this.halt(plugin.uuid).then(() => {
        if (this.active) this.launch(plugin);
      });
    }
    this.emitSnapshot();
  }

  async close(): Promise<void> {
    this.active = false;
    await Promise.all(this.hosted.map((plugin) => this.halt(plugin.uuid)));
    this.server?.close();
  }

  // ---- Panel input

  selectProfile(id: string): void {
    const profile = this.profiles.find((candidate) => candidate.id === id);
    if (profile) this.show(profile, this.pages.get(profile.id) ?? 0);
  }

  /** Shows a page of the current profile; an index it doesn't have is ignored. */
  selectPage(index: number): void {
    if (this.current && index >= 0 && index < this.current.pages.length) this.show(this.current, index);
  }

  key(index: number, down: boolean): void {
    if (down) {
      const instance = this.visible("Keypad", index);
      if (!instance) return;
      this.keysDown.set(index, instance);
      if (instance.runs) this.sendAction(instance, "keyDown", this.payload(instance));
      else if (instance.builtin) this.perform(instance, keyPress(instance.slot.action, instance.settings, instance.state));
      else this.flash(instance, "alert");
      return;
    }
    const instance = this.keysDown.get(index) ?? this.visible("Keypad", index);
    this.keysDown.delete(index);
    if (!instance || (!instance.runs && !instance.builtin)) return;
    // Stream Deck moves an action with two or more states to the next one on release, and says so in keyUp.
    if (stateCount(instance) > 1 && !instance.action?.disableAutomaticStates) {
      instance.state = (instance.state + 1) % stateCount(instance);
      this.updated(instance);
    }
    if (instance.runs) this.sendAction(instance, "keyUp", this.payload(instance));
  }

  dialRotate(index: number, ticks: number): void {
    const instance = this.visible("Encoder", index);
    if (!instance) return;
    if (instance.runs) this.sendAction(instance, "dialRotate", { ...this.payload(instance), ticks, pressed: this.dialsDown.has(index) });
    else this.perform(instance, instance.builtin ? dialTurn(instance.slot.action, instance.settings, ticks) : undefined);
  }

  dialPress(index: number, down: boolean): void {
    const instance = down ? this.visible("Encoder", index) : (this.dialsDown.get(index) ?? this.visible("Encoder", index));
    if (down && instance) this.dialsDown.set(index, instance);
    else this.dialsDown.delete(index);
    if (!instance) return;
    if (instance.runs) this.sendAction(instance, down ? "dialDown" : "dialUp", this.payload(instance));
    else if (down) this.perform(instance, instance.builtin ? dialPush(instance.slot.action, instance.settings) : undefined);
  }

  /** A tap on a dial's part of the strip; x and y are in that dial's 200 × 100 canvas. */
  touch(index: number, hold: boolean, x: number, y: number): void {
    const instance = this.visible("Encoder", index);
    if (!instance) return;
    if (instance.runs) this.sendAction(instance, "touchTap", { ...this.payload(instance), hold, tapPos: [Math.round(x), Math.round(y)] });
    else if (!instance.builtin) this.flash(instance, "alert");
  }

  /** A `pocketdeck://plugins/message/<uuid>/<path>?<query>` link, delivered as Stream Deck delivers its own. */
  deliverLink(url: string): void {
    if (!url.startsWith(`${LINK_PREFIX}/`)) return;
    const rest = url.slice(LINK_PREFIX.length + 1);
    const slash = rest.search(/[/?#]/);
    const uuid = slash < 0 ? rest : rest.slice(0, slash);
    const path = slash < 0 ? "/" : rest.slice(slash).replace(/^(?=[?#])/, "/");
    const run = this.running.get(uuid);
    if (!run) {
      this.options.log(`Deep link for ${uuid}, which Pocket Deck doesn't host: ${path}`);
      return;
    }
    if (run.socket) this.send(run, { event: "didReceiveDeepLink", payload: { url: path } });
    else run.pending.push(path);
  }

  /** What waits on the deck-attention bus: a dot on the tab of each profile using a plugin it belongs to, and a count. */
  setAttention(plugins: Set<string>, count: number, urgent: boolean): void {
    const same = [...plugins].sort().join() === [...this.attention].sort().join();
    if (same && count === this.attentionSummary.count && urgent === this.attentionSummary.urgent) return;
    this.attention = plugins;
    this.attentionSummary = { count, urgent };
    this.emitSnapshot();
  }

  snapshot(): Snapshot {
    return {
      active: this.active,
      profiles: this.profiles.map((profile) => ({
        id: profile.id,
        title: profile.title,
        attention: [...(this.profilePlugins.get(profile.id) ?? [])].some((uuid) => this.attention.has(uuid))
      })),
      current: this.current?.id ?? null,
      keys: Array.from({ length: KEY_COUNT }, (_, index) => this.keyView(this.visible("Keypad", index))),
      dials: Array.from({ length: DIAL_COUNT }, (_, index) => this.dialView(this.visible("Encoder", index))),
      attention: this.attentionSummary,
      page: { index: this.currentPage(), count: this.current?.pages.length ?? 0 }
    };
  }

  emitSnapshot(): void {
    this.emit({ type: "snapshot", snapshot: this.snapshot() });
  }

  // ---- Plugin processes

  private launch(plugin: Plugin): void {
    const run = this.running.get(plugin.uuid) ?? { plugin, runtimeId: "", stopping: false, pending: [] };
    // An updated plugin keeps its place, with its new code and manifest.
    run.plugin = plugin;
    this.running.set(plugin.uuid, run);
    clearTimeout(run.restart);
    // Still stopping from before: start again once it's gone, never two at once.
    const previous = run.child;
    if (previous && previous.exitCode === null && previous.signalCode === null) {
      if (!run.waiting) {
        run.waiting = true;
        previous.once("exit", () => {
          run.waiting = false;
          if (this.active) this.launch(plugin);
        });
      }
      return;
    }
    if (!plugin.code) return;
    run.stopping = false;
    run.runtimeId = randomUUID().toUpperCase();
    const info = JSON.stringify({
      application: { font: ".AppleSystemUIFont", language: "en", platform: "mac", platformVersion: process.platform, version: this.options.version ?? "7.6.1.0" },
      colors: {
        buttonMouseOverBackgroundColor: "#464646FF",
        buttonPressedBackgroundColor: "#303030FF",
        buttonPressedBorderColor: "#646464FF",
        buttonPressedTextColor: "#969696FF",
        highlightColor: "#0078FFFF"
      },
      devicePixelRatio: 2,
      devices: [{ id: DEVICE_ID, ...DEVICE_INFO }],
      plugin: { uuid: plugin.uuid, version: plugin.version }
    });
    // An HTML plugin is a page: the app loads it in a hidden web view and connects it here, as Stream Deck does.
    if (plugin.kind === "html") {
      this.options.web?.start({ uuid: plugin.uuid, runtimeId: run.runtimeId, html: plugin.code, dir: plugin.dir, port: this.port, info });
      run.web = true;
      this.options.log(`Launched ${plugin.name} (web view)`);
      return;
    }
    const args = ["-port", String(this.port), "-pluginUUID", run.runtimeId, "-registerEvent", "registerPlugin", "-info", info];
    // A native plugin is its own executable; a Node plugin runs on the Node that runs the host.
    const [command, argv] = plugin.kind === "native" ? [plugin.code, args] : [this.options.nodePath, [plugin.code, ...args]];
    const child = spawn(command, argv, {
      cwd: plugin.dir,
      env: { ...pluginEnvironment(), POCKET_DECK_LINKS: LINK_PREFIX, POCKET_DECK_PUBLISH: this.publishing ? "1" : "0" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    run.child = child;
    const tag = plugin.uuid.split(".").pop() ?? plugin.uuid;
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => this.options.log(`[${tag}] ${line}`));
    }
    child.on("error", (error) => this.options.log(`${plugin.name} couldn't start: ${error.message}`));
    child.on("exit", (code, signal) => {
      if (run.child !== child) return;
      run.child = undefined;
      run.socket?.close();
      run.socket = undefined;
      if (run.stopping || !this.active) return;
      this.options.log(`${plugin.name} exited (${signal ?? code}); restarting`);
      run.restart = setTimeout(() => this.launch(plugin), RESTART_MS);
    });
    this.options.log(`Launched ${plugin.name}`);
  }

  private async halt(uuid: string): Promise<void> {
    const run = this.running.get(uuid);
    if (!run) return;
    run.stopping = true;
    clearTimeout(run.restart);
    run.socket?.close();
    run.socket = undefined;
    run.pending = [];
    for (const instance of this.instances) {
      if (instance.plugin?.uuid !== uuid) continue;
      instance.images = [];
      instance.titles = [];
      instance.feedback = {};
      instance.items = {};
      delete instance.canvas;
      delete instance.layout;
      instance.trigger = { ...instance.action?.trigger };
    }
    if (run.web) {
      run.web = false;
      this.options.web?.stop(uuid);
      return;
    }
    const child = run.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
      child.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }

  private accept(socket: WebSocket): void {
    let run: Running | undefined;
    socket.on("message", (data) => {
      const message = parseJson(String(data));
      if (!isObject(message)) return;
      if (!run) {
        run = [...this.running.values()].find((candidate) => message.event === "registerPlugin" && candidate.runtimeId === message.uuid);
        if (!run) {
          socket.close();
          return;
        }
        run.socket = socket;
        this.registered(run);
        return;
      }
      this.command(run, message);
    });
    socket.on("close", () => {
      if (!run || run.socket !== socket) return;
      run.socket = undefined;
      // A page has no exit to watch: its socket closing is how a web plugin is seen to stop (a crash, a reload).
      const current = run;
      if (current.web && !current.stopping && this.active) {
        this.options.log(`${current.plugin.name} disconnected; restarting its page`);
        current.web = false;
        this.options.web?.stop(current.plugin.uuid);
        clearTimeout(current.restart);
        current.restart = setTimeout(() => this.launch(current.plugin), RESTART_MS);
      }
    });
  }

  private registered(run: Running): void {
    this.options.log(`${run.plugin.name} connected`);
    this.send(run, { event: "deviceDidConnect", device: DEVICE_ID, deviceInfo: DEVICE_INFO });
    for (const instance of this.onView()) {
      if (instance.plugin === run.plugin && instance.runs) this.sendAction(instance, "willAppear", this.payload(instance));
    }
    for (const url of run.pending.splice(0)) this.send(run, { event: "didReceiveDeepLink", payload: { url } });
  }

  // ---- Plugin commands

  private command(run: Running, message: JsonObject): void {
    const event = stringField(message, "event");
    const context = stringField(message, "context") ?? "";
    const payload = isObject(message.payload) ? message.payload : undefined;
    const id = stringField(message, "id");
    const found = this.byContext.get(context);
    // A plugin speaks only for its own actions.
    const instance = found?.plugin === run.plugin ? found : undefined;
    switch (event) {
      case "setImage":
      case "setTitle": {
        if (!instance || !payload) return;
        const list = event === "setImage" ? instance.images : instance.titles;
        const value = stringField(payload, event === "setImage" ? "image" : "title");
        const state = numberField(payload, "state");
        const target = event === "setImage" ? (value ? drawable(value) : undefined) : value;
        if (state !== undefined && Number.isInteger(state) && state >= 0) list[state] = target;
        else list.splice(0, list.length, ...Array.from({ length: stateCount(instance) }, () => target));
        this.updated(instance);
        return;
      }
      case "setFeedback": {
        if (!instance || !payload) return;
        this.feedbackSent(instance, payload);
        this.updated(instance);
        return;
      }
      case "setFeedbackLayout": {
        const layout = payload ? stringField(payload, "layout") : undefined;
        if (!instance || !layout) return;
        instance.layout = layout;
        this.updated(instance);
        return;
      }
      case "setTriggerDescription":
        if (!instance || !payload) return;
        instance.trigger = { ...instance.action?.trigger, ...definedStrings(payload) };
        this.updated(instance);
        return;
      case "setSettings":
        if (!instance || !payload) return;
        instance.settings = payload;
        this.store.setActionSettings(instance.context, payload, originOf(instance.slot));
        return;
      case "getSettings":
        if (instance) this.sendAction(instance, "didReceiveSettings", this.payload(instance), id);
        return;
      case "getResources":
        if (instance) this.sendAction(instance, "didReceiveResources", this.payload(instance), id);
        return;
      case "setGlobalSettings":
        if (payload) void this.globalSettingsSent(run.plugin.uuid, payload);
        return;
      case "getGlobalSettings":
        void this.globalSettingsFor(run.plugin.uuid).then((settings) =>
          this.send(run, { event: "didReceiveGlobalSettings", payload: { settings }, ...(id ? { id } : {}) })
        );
        return;
      case "getSecrets":
        this.send(run, { event: "didReceiveSecrets", payload: { secrets: {} } });
        return;
      case "setState": {
        const state = payload ? numberField(payload, "state") : undefined;
        if (!instance || state === undefined || !Number.isInteger(state) || state < 0 || state >= stateCount(instance)) return;
        instance.state = state;
        this.updated(instance);
        return;
      }
      case "showAlert":
      case "showOk":
        if (instance) this.flash(instance, event === "showOk" ? "ok" : "alert");
        return;
      case "openUrl": {
        const url = payload ? stringField(payload, "url") : undefined;
        if (url) this.options.executor.open(url);
        return;
      }
      case "switchToProfile": {
        const page = payload ? numberField(payload, "page") : undefined;
        this.switchFromPlugin(run.plugin, payload ? stringField(payload, "profile") : undefined, page);
        return;
      }
      case "logMessage": {
        const text = payload ? stringField(payload, "message") : undefined;
        if (text) this.options.log(`[${run.plugin.name}] ${text}`);
        return;
      }
      case "sendToPropertyInspector":
        // Pocket Deck has no property inspector; a plugin that knows it runs here describes its keys this way.
        if (instance) this.glanceSent(run, instance, glanceOf(payload));
        return;
      case "setResources":
        return;
      default:
        this.options.log(`${run.plugin.name} sent ${event ?? "a message without an event"}, which Pocket Deck ignores`);
    }
  }

  /**
   * setFeedback: a full canvas, or layout items (each a value, or an object with one) merged into what the dial
   * shows: the items a built-in layout draws, and every item by key for a plugin's own layout.
   */
  private feedbackSent(instance: Instance, payload: JsonObject): void {
    for (const [key, sent] of Object.entries(payload)) {
      if (key !== "full-canvas") instance.items[key] = { ...instance.items[key], ...(isObject(sent) ? sent : { value: sent }) };
    }
    const item = (key: string): unknown => (isObject(payload[key]) ? payload[key].value : payload[key]);
    const canvas = item("full-canvas");
    if (typeof canvas === "string") instance.canvas = canvas;
    const title = item("title");
    if (typeof title === "string") instance.feedback.title = title;
    const value = item("value");
    if (typeof value === "string" || typeof value === "number") instance.feedback.value = String(value);
    const indicator = item("indicator");
    if (typeof indicator === "number" && Number.isFinite(indicator)) instance.feedback.indicator = Math.max(0, Math.min(100, indicator));
    const icon = item("icon");
    if (typeof icon === "string" && instance.plugin) {
      const image = icon.startsWith("data:") ? drawable(icon) : imageData(findImage(instance.plugin.dir, icon));
      if (image) instance.feedback.icon = image;
    }
  }

  /** A plugin may switch to its own profiles (or the Stream Deck profile made from one); with no profile, back to where the deck was before. */
  private switchFromPlugin(plugin: Plugin, name: string | undefined, page: number | undefined): void {
    const target = name
      ? this.profiles.find(
          (profile) => (profile.plugin === plugin.uuid && profile.entry === name) || (profile.legacy?.plugin === plugin.uuid && profile.legacy.entry === name)
        )
      : this.previous;
    if (!target) {
      this.options.log(`${plugin.name} asked for profile ${name ?? "(previous)"}, which isn't there`);
      return;
    }
    const index = page !== undefined && Number.isInteger(page) && page >= 0 && page < target.pages.length ? page : (this.pages.get(target.id) ?? 0);
    this.show(target, index);
  }

  private show(profile: Profile, page: number): void {
    if (profile === this.current && page === this.currentPage()) return;
    for (const instance of this.onView()) if (instance.runs) this.sendAction(instance, "willDisappear", this.payload(instance));
    if (profile !== this.current) this.previous = this.current;
    this.current = profile;
    this.pages.set(profile.id, page);
    this.store.profile = profile.id;
    for (const instance of this.onView()) if (instance.runs) this.sendAction(instance, "willAppear", this.payload(instance));
    this.readVolumes();
    this.emitSnapshot();
  }

  // ---- Built-in actions

  /** The volume dials on view show the volume as it is now. */
  private readVolumes(): void {
    const dials = this.onView().filter((instance) => !instance.parent && instance.slot.controller === "Encoder" && isVolumeDial(instance.slot.action, instance.settings));
    if (!dials.length) return;
    void this.options.executor.volume().then((volume) => {
      if (!volume) return;
      const level = Math.max(0, Math.min(100, volume.level));
      for (const instance of dials) {
        instance.feedback = { title: "Volume", value: volume.muted ? "Muted" : `${Math.round(level)}%`, indicator: volume.muted ? 0 : level };
        instance.layout = VOLUME_LAYOUT;
        this.updated(instance);
      }
    });
  }

  /** Does what a built-in action does; undefined effects mean Pocket Deck can't, which the key or dial shows. */
  private perform(instance: Instance, effects: Effect[] | undefined): void {
    if (!effects) {
      this.flash(instance, "alert");
      return;
    }
    for (const effect of effects) {
      switch (effect.kind) {
        case "open":
          this.options.executor.open(effect.target);
          break;
        case "system":
          this.options.executor.system(effect.command);
          break;
        case "page": {
          const count = this.current?.pages.length ?? 0;
          if (!this.current || !count) break;
          const page = this.currentPage();
          const next = effect.to === "next" ? (page + 1) % count : effect.to === "previous" ? (page - 1 + count) % count : effect.to;
          this.selectPage(next);
          break;
        }
        case "profile":
          this.rotateProfile(effect.uuid, effect.page);
          break;
        case "routine":
          void this.runRoutine(instance);
          break;
        case "volume":
          void this.options.executor.changeVolume(effect.by).then(() => this.readVolumes());
          break;
        case "mute":
          void this.options.executor.toggleMute().then(() => this.readVolumes());
          break;
      }
    }
  }

  /** Switch Profile: the next shown profile, or the Stream Deck profile it names when that one is shown. */
  private rotateProfile(uuid: string, page: number | undefined): void {
    const target = uuid
      ? this.profiles.find((profile) => profile.id.toUpperCase() === `SD:${uuid.toUpperCase()}`)
      : this.profiles[(this.profiles.indexOf(this.current ?? this.profiles[0]) + 1) % this.profiles.length];
    if (!target) {
      this.options.log(`Switch Profile names a profile that isn't shown: ${uuid}`);
      return;
    }
    this.show(target, page !== undefined && page < target.pages.length ? page : (this.pages.get(target.id) ?? 0));
  }

  /** A multi action's steps in order: built-ins as on a key, plugin actions pressed and released, delays waited. */
  private async runRoutine(instance: Instance): Promise<void> {
    const steps = instance.state === 1 && instance.routineAlt.length ? instance.routineAlt : instance.routine;
    for (const step of steps) {
      if (step.slot.action === DELAY) {
        const delay = numberField(step.settings, "Delay") ?? 0;
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, delay)));
      } else if (step.runs) {
        this.sendAction(step, "keyDown", this.payload(step));
        this.sendAction(step, "keyUp", this.payload(step));
      } else if (step.builtin) {
        this.perform(step, keyPress(step.slot.action, step.settings, step.state));
      } else {
        this.flash(step, "alert");
      }
    }
  }

  // ---- Helpers

  private currentPage(): number {
    return this.current ? (this.pages.get(this.current.id) ?? 0) : 0;
  }

  private pageView(): Instance[] {
    return this.current ? (this.pageInstances.get(this.current.id)?.[this.currentPage()] ?? []) : [];
  }

  /** The actions on show and the steps of the multi actions among them. */
  private onView(): Instance[] {
    return this.pageView().flatMap((instance) => [instance, ...instance.routine, ...instance.routineAlt]);
  }

  private visible(controller: Controller, index: number): Instance | undefined {
    return this.pageView().find((instance) => instance.slot.controller === controller && instance.index === index);
  }

  private payload(instance: Instance): JsonObject {
    return {
      settings: instance.settings,
      coordinates: { column: instance.slot.column, row: instance.slot.row },
      controller: instance.slot.controller,
      isInMultiAction: instance.parent !== undefined,
      state: instance.state,
      resources: {}
    };
  }

  /**
   * The image for the current state: the plugin's, the profile's, the action's state image, then its icon; for an
   * action of a plugin whose manifest is encrypted, a picture of it found where plugins keep them.
   */
  private image(instance: Instance): string | undefined {
    const state = instance.state;
    const builtinIcon =
      instance.slot.action === MULTIMEDIA && instance.plugin ? findImage(instance.plugin.dir, mediaIcon(instance.settings, instance.slot.controller)) : undefined;
    return (
      instance.images[state] ??
      imageData(instance.slot.states[state]?.image) ??
      imageData(builtinIcon) ??
      imageData(instance.action?.states[state]?.image) ??
      imageData(instance.action?.icon) ??
      (instance.plugin?.sealed ? imageData(sealedImage(instance.plugin, instance.slot.action, state)) : undefined)
    );
  }

  /** The title for the current state, styled by the profile, else the manifest; absent when hidden or empty. */
  private title(instance: Instance): KeyTitle | undefined {
    const state = instance.state;
    const own = instance.slot.states[state] ?? {};
    const linked = instance.slot.linkedTitle ? instance.slot.states[0] : undefined;
    const manifest: StateStyle = instance.action?.states[state] ?? {};
    if ((own.showTitle ?? manifest.showTitle) === false) return undefined;
    const text =
      instance.slot.action === PAGE_INDICATOR && this.current
        ? `${this.currentPage() + 1}/${this.current.pages.length}`
        : (instance.titles[state] ?? own.title ?? linked?.title ?? manifest.title);
    if (!text) return undefined;
    const family = own.family ?? manifest.family;
    return {
      text,
      align: own.align ?? manifest.align ?? "bottom",
      size: own.size ?? manifest.size ?? 12,
      color: own.color ?? manifest.color ?? "#ffffff",
      bold: own.bold ?? manifest.bold ?? false,
      italic: own.italic ?? manifest.italic ?? false,
      underline: own.underline ?? manifest.underline ?? false,
      outline: own.outline ?? manifest.outline ?? 2,
      ...(family ? { family } : {})
    };
  }

  private keyView(instance: Instance | undefined): KeyView {
    if (!instance) return {};
    const image = this.image(instance);
    const title = this.title(instance);
    const name = instance.slot.name ?? instance.action?.name;
    return {
      ...(image ? { image } : {}),
      ...(instance.glance !== undefined ? { glance: instance.glance } : {}),
      ...(title ? { title } : {}),
      ...(name ? { name } : {})
    };
  }

  private dialView(instance: Instance | undefined): DialView {
    if (!instance) return { trigger: {}, present: false };
    // Until its plugin says otherwise, a dial shows its action's icon and title, as Stream Deck's layouts do; a
    // built-in dial is named by what it does ("Volume"), not by its action ("Multimedia").
    const title = this.title(instance)?.text ?? (instance.builtin ? instance.trigger.rotate : undefined) ?? instance.action?.name ?? instance.slot.name;
    const icon = this.image(instance);
    const layout = instance.layout ?? instance.action?.layout ?? DEFAULT_LAYOUT;
    const feedback: DialFeedback = {
      layout,
      ...(title ? { title } : {}),
      ...(icon ? { icon } : {}),
      ...instance.feedback
    };
    // A plugin's own layout: each item as the file has it, with the action's title and icon in the items keyed so
    // (as Stream Deck fills them), and what the plugin set on top.
    const dir = instance.plugin?.dir;
    const items = dir && !isBuiltinLayout(layout) ? readLayout(dir, layout) : undefined;
    if (dir && items) {
      const defaults: Record<string, string | undefined> = { title, icon };
      feedback.items = items.map((item) => {
        const filled = item.value === undefined && defaults[item.key] !== undefined ? { ...item, value: defaults[item.key] } : item;
        return instance.items[item.key] ? restyle(filled, instance.items[item.key], dir) : filled;
      });
    }
    const name = instance.action?.name ?? instance.slot.name;
    return {
      trigger: instance.trigger,
      present: true,
      ...(instance.canvas ? { canvas: instance.canvas } : {}),
      ...(instance.dialGlance ? { glance: instance.dialGlance } : {}),
      feedback,
      ...(name ? { name } : {})
    };
  }

  /** A key's or dial's glance: kept and shown when well formed, null clears it, anything else is logged once. */
  private glanceSent(run: Running, instance: Instance, value: unknown): void {
    if (value === undefined) return;
    const key = instance.slot.controller === "Keypad";
    if (value === null) {
      if (key) instance.glance = null;
      else delete instance.dialGlance;
      this.updated(instance);
      return;
    }
    if (key) {
      const glance = parseGlance(value);
      if (!glance) return this.unreadableGlance(run, "key");
      instance.glance = glance;
    } else {
      const glance = parseDialGlance(value);
      if (!glance) return this.unreadableGlance(run, "dial");
      instance.dialGlance = glance;
    }
    this.updated(instance);
  }

  private unreadableGlance(run: Running, what: "key" | "dial"): void {
    if (!this.badGlances.has(run.plugin.uuid)) this.options.log(`${run.plugin.name} sent a ${what} glance Pocket Deck can't read; ignoring it`);
    this.badGlances.add(run.plugin.uuid);
  }

  /** Flashes the key or dial on show that an action (or the multi action it is a step of) is on. */
  private flash(instance: Instance, kind: "alert" | "ok"): void {
    const shown = instance.parent ?? instance;
    if (!this.pageView().includes(shown)) return;
    this.emit({ type: "flash", target: shown.slot.controller === "Keypad" ? "key" : "dial", index: shown.index, kind });
  }

  private updated(instance: Instance): void {
    if (!this.pageView().includes(instance)) return;
    if (instance.slot.controller === "Keypad") this.emit({ type: "key", index: instance.index, key: this.keyView(instance) });
    else this.emit({ type: "dial", index: instance.index, dial: this.dialView(instance) });
  }

  private sendAction(instance: Instance, event: string, payload: JsonObject, id?: string): void {
    const run = instance.plugin ? this.running.get(instance.plugin.uuid) : undefined;
    if (!run || !instance.runs) return;
    this.send(run, { event, action: instance.slot.action, context: instance.context, device: DEVICE_ID, payload, ...(id ? { id } : {}) });
  }

  private send(run: Running, message: JsonObject): void {
    if (run.socket?.readyState === 1) run.socket.send(JSON.stringify(message));
  }

  private emit(message: HostMessage): void {
    for (const listener of this.listeners) listener(message);
  }
}

/** An action's context: the first 32 hex digits of the SHA-256 of where it is placed. */
export function contextOf(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

/** What Pocket Deck's own settings for an action placed as `slot` are made from: the action, and its settings there. */
function originOf(slot: Slot): ActionOrigin {
  return { action: slot.action, base: fingerprint(slot.settings) };
}

/** A short fingerprint of some settings, whatever order their writer put their keys in. */
function fingerprint(settings: unknown): string {
  return createHash("sha256").update(canonicalJson(settings)).digest("hex").slice(0, 16);
}

/** How many states an action has: the profile's, the manifest's, and a multi action switch's two. */
function stateCount(instance: Instance): number {
  const routineSwitch = instance.routineAlt.length > 0 ? 2 : 1;
  return Math.max(instance.slot.states.length, instance.action?.states.length ?? 0, routineSwitch);
}

function definedStrings(value: JsonObject): Trigger {
  const trigger: Trigger = {};
  for (const key of ["rotate", "push", "touch", "longTouch"] as const) {
    const text = stringField(value, key);
    if (text !== undefined) trigger[key] = text;
  }
  return trigger;
}
