// A virtual Stream Deck+ that runs plugins the way the Stream Deck app does: it launches each plugin's
// Node process, speaks the Stream Deck SDK WebSocket protocol to it, places its actions from its bundled
// Stream Deck+ profiles, turns panel input into key, dial and touch events, and keeps what the plugins
// draw for the panel.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { WebSocketServer, type WebSocket } from "ws";
import { glanceOf, parseDialGlance, parseGlance } from "./glance.ts";
import { isObject, numberField, parseJson, stringField, type JsonObject } from "./guards.ts";
import { DIAL_COUNT, KEY_COUNT, type DialGlance, type DialView, type Glance, type HostMessage, type KeyView, type Snapshot, type Trigger } from "./messages.ts";
import type { Plugin, Profile, Slot } from "./plugins.ts";
import type { Store } from "./store.ts";

export const DEVICE_ID = "pocketdeck";
export const LINK_PREFIX = "pocketdeck://plugins/message";
const DEVICE_INFO = { name: "Pocket Deck", size: { columns: 4, rows: 2 }, type: 7 };
const RESTART_MS = 2000;
const KILL_AFTER_MS = 3000;

/** One action on one profile: the plugin's "context". */
type Instance = {
  context: string;
  plugin: Plugin;
  profile: Profile;
  slot: Slot;
  /** Key index (row × 4 + column) or dial index (column). */
  index: number;
  settings: JsonObject;
  state: number;
  image?: string;
  canvas?: string;
  trigger: Trigger;
  /** What the plugin says the key or dial means (sent under Pocket Deck only); null: a key it left blank. */
  glance?: Glance | null;
  dialGlance?: DialGlance;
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
};

type Options = { nodePath: string; log: (line: string) => void; version?: string };

export class Deck {
  readonly profiles: Profile[];
  private readonly instances: Instance[] = [];
  private readonly byContext = new Map<string, Instance>();
  private readonly running = new Map<string, Running>();
  private readonly listeners = new Set<(message: HostMessage) => void>();
  private readonly dialsDown = new Set<number>();
  private server: WebSocketServer | undefined;
  private port = 0;
  private active = false;
  /** Whether our plugin copies publish to the deck-attention bus; Stream Deck's copies do while the deck is connected. */
  private publishing = true;
  private current: Profile | null;
  private previous: Profile | null = null;
  private attention = new Set<string>();
  private attentionSummary = { count: 0, urgent: false };
  private readonly plugins: Plugin[];
  /** Plugins already logged for sending a glance Pocket Deck can't read: once each. */
  private readonly badGlances = new Set<string>();
  private readonly store: Store;
  private readonly options: Options;

  constructor(plugins: Plugin[], store: Store, options: Options) {
    this.plugins = plugins;
    this.store = store;
    this.options = options;
    this.profiles = plugins.flatMap((plugin) => plugin.profiles);
    for (const plugin of plugins) {
      for (const profile of plugin.profiles) {
        for (const slot of profile.slots) {
          const action = plugin.actions.get(slot.action);
          if (!action) continue;
          const context = createHash("sha256").update(`${profile.id}|${slot.controller}|${slot.column},${slot.row}`).digest("hex").slice(0, 32);
          const instance: Instance = {
            context,
            plugin,
            profile,
            slot,
            index: slot.controller === "Keypad" ? slot.row * 4 + slot.column : slot.column,
            settings: store.actionSettings(context) ?? slot.settings,
            state: 0,
            trigger: { ...action.trigger }
          };
          this.instances.push(instance);
          this.byContext.set(context, instance);
        }
      }
    }
    this.current = this.profiles.find((profile) => profile.id === store.profile) ?? this.profiles[0] ?? null;
    // Known from the start, so a deep link that launched the app waits for its plugin.
    for (const plugin of plugins) this.running.set(plugin.uuid, { plugin, runtimeId: "", stopping: true, pending: [] });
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
    for (const plugin of this.plugins) {
      if (active) this.launch(plugin);
      else this.halt(plugin.uuid);
    }
    this.emitSnapshot();
  }

  /** Restarts running plugins when it changes: they read it once, at launch. */
  setPublishing(publishing: boolean): void {
    if (publishing === this.publishing) return;
    this.publishing = publishing;
    if (!this.active) return;
    this.options.log(publishing ? "Plugins publish to the bus: restarting them" : "Stream Deck's plugins publish to the bus: restarting ours");
    for (const plugin of this.plugins) {
      void this.halt(plugin.uuid).then(() => {
        if (this.active) this.launch(plugin);
      });
    }
    this.emitSnapshot();
  }

  async close(): Promise<void> {
    this.active = false;
    await Promise.all(this.plugins.map((plugin) => this.halt(plugin.uuid)));
    this.server?.close();
  }

  // ---- Panel input

  selectProfile(id: string): void {
    const profile = this.profiles.find((candidate) => candidate.id === id);
    if (profile) this.show(profile);
  }

  key(index: number, down: boolean): void {
    const instance = this.visible("Keypad", index);
    if (instance) this.sendAction(instance, down ? "keyDown" : "keyUp", this.payload(instance));
  }

  dialRotate(index: number, ticks: number): void {
    const instance = this.visible("Encoder", index);
    if (instance) this.sendAction(instance, "dialRotate", { ...this.payload(instance), ticks, pressed: this.dialsDown.has(index) });
  }

  dialPress(index: number, down: boolean): void {
    const instance = this.visible("Encoder", index);
    if (!instance) return;
    if (down) this.dialsDown.add(index);
    else this.dialsDown.delete(index);
    this.sendAction(instance, down ? "dialDown" : "dialUp", this.payload(instance));
  }

  /** A tap on a dial's part of the strip; x and y are in that dial's 200 × 100 canvas. */
  touch(index: number, hold: boolean, x: number, y: number): void {
    const instance = this.visible("Encoder", index);
    if (instance) this.sendAction(instance, "touchTap", { ...this.payload(instance), hold, tapPos: [Math.round(x), Math.round(y)] });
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

  /** What waits on the deck-attention bus: a dot on the tab of each plugin it belongs to, and a count. */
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
      profiles: this.profiles.map((profile) => ({ id: profile.id, title: profile.title, attention: this.attention.has(profile.plugin) })),
      current: this.current?.id ?? null,
      keys: Array.from({ length: KEY_COUNT }, (_, index) => this.keyView(this.visible("Keypad", index))),
      dials: Array.from({ length: DIAL_COUNT }, (_, index) => this.dialView(this.visible("Encoder", index))),
      attention: this.attentionSummary
    };
  }

  emitSnapshot(): void {
    this.emit({ type: "snapshot", snapshot: this.snapshot() });
  }

  // ---- Plugin processes

  private launch(plugin: Plugin): void {
    const run = this.running.get(plugin.uuid) ?? { plugin, runtimeId: "", stopping: false, pending: [] };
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
    run.stopping = false;
    run.runtimeId = randomUUID().toUpperCase();
    const info = {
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
    };
    const child = spawn(
      this.options.nodePath,
      [plugin.codePath, "-port", String(this.port), "-pluginUUID", run.runtimeId, "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)],
      {
        cwd: plugin.dir,
        env: { ...process.env, POCKET_DECK_LINKS: LINK_PREFIX, POCKET_DECK_PUBLISH: this.publishing ? "1" : "0" },
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    run.child = child;
    const tag = plugin.uuid.split(".").pop() ?? plugin.uuid;
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => this.options.log(`[${tag}] ${line}`));
    }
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
      if (instance.plugin.uuid !== uuid) continue;
      delete instance.image;
      delete instance.canvas;
      instance.trigger = { ...instance.plugin.actions.get(instance.slot.action)?.trigger };
    }
    const child = run.child;
    if (!child || child.exitCode !== null) return;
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
      if (run?.socket === socket) run.socket = undefined;
    });
  }

  private registered(run: Running): void {
    this.options.log(`${run.plugin.name} connected`);
    this.send(run, { event: "deviceDidConnect", device: DEVICE_ID, deviceInfo: DEVICE_INFO });
    for (const instance of this.instances) {
      if (instance.plugin === run.plugin && instance.profile === this.current) this.sendAction(instance, "willAppear", this.payload(instance));
    }
    for (const url of run.pending.splice(0)) this.send(run, { event: "didReceiveDeepLink", payload: { url } });
  }

  // ---- Plugin commands

  private command(run: Running, message: JsonObject): void {
    const event = stringField(message, "event");
    const context = stringField(message, "context") ?? "";
    const payload = message.payload;
    const id = stringField(message, "id");
    const instance = this.byContext.get(context);
    switch (event) {
      case "setImage":
        if (!instance || !isObject(payload)) return;
        instance.image = stringField(payload, "image");
        this.updated(instance);
        return;
      case "setFeedback": {
        if (!instance || !isObject(payload)) return;
        const canvas = payload["full-canvas"];
        const value = typeof canvas === "string" ? canvas : isObject(canvas) ? stringField(canvas, "value") : undefined;
        if (value !== undefined) instance.canvas = value;
        this.updated(instance);
        return;
      }
      case "setTriggerDescription":
        if (!instance || !isObject(payload)) return;
        instance.trigger = { ...instance.plugin.actions.get(instance.slot.action)?.trigger, ...definedStrings(payload) };
        this.updated(instance);
        return;
      case "setSettings":
        if (!instance || !isObject(payload)) return;
        instance.settings = payload;
        this.store.setActionSettings(instance.context, payload);
        return;
      case "getSettings":
        if (instance) this.sendAction(instance, "didReceiveSettings", this.payload(instance), id);
        return;
      case "getResources":
        if (instance) this.sendAction(instance, "didReceiveResources", this.payload(instance), id);
        return;
      case "setGlobalSettings":
        if (isObject(payload)) this.store.setGlobalSettings(run.plugin.uuid, payload);
        return;
      case "getGlobalSettings":
        this.send(run, { event: "didReceiveGlobalSettings", payload: { settings: this.store.globalSettings(run.plugin.uuid) }, ...(id ? { id } : {}) });
        return;
      case "getSecrets":
        this.send(run, { event: "didReceiveSecrets", payload: { secrets: {} } });
        return;
      case "setState": {
        const state = isObject(payload) ? numberField(payload, "state") : undefined;
        if (instance && state !== undefined) instance.state = state;
        return;
      }
      case "showAlert":
      case "showOk":
        if (instance?.profile === this.current) {
          this.emit({ type: "flash", target: instance.slot.controller === "Keypad" ? "key" : "dial", index: instance.index, kind: event === "showOk" ? "ok" : "alert" });
        }
        return;
      case "openUrl": {
        const url = isObject(payload) ? stringField(payload, "url") : undefined;
        if (url) execFile("open", [url], (error) => error && this.options.log(`openUrl failed: ${error.message}`));
        return;
      }
      case "switchToProfile":
        this.switchFromPlugin(run.plugin, isObject(payload) ? stringField(payload, "profile") : undefined);
        return;
      case "logMessage": {
        const text = isObject(payload) ? stringField(payload, "message") : undefined;
        if (text) this.options.log(`[${run.plugin.name}] ${text}`);
        return;
      }
      case "sendToPropertyInspector":
        // Pocket Deck has no property inspector; a plugin that knows it runs here describes its keys this way.
        if (instance) this.glanceSent(run, instance, glanceOf(payload));
        return;
      case "setTitle":
      case "setFeedbackLayout":
      case "setResources":
        // Pocket Deck draws only images and canvases.
        return;
      default:
        this.options.log(`${run.plugin.name} sent ${event ?? "a message without an event"}, which Pocket Deck ignores`);
    }
  }

  /** A plugin may switch to its own profiles; with no profile, back to where the deck was before. */
  private switchFromPlugin(plugin: Plugin, name: string | undefined): void {
    const target = name ? this.profiles.find((profile) => profile.plugin === plugin.uuid && profile.name === name) : this.previous;
    if (target) this.show(target);
    else this.options.log(`${plugin.name} asked for profile ${name ?? "(previous)"}, which isn't there`);
  }

  private show(profile: Profile): void {
    if (profile === this.current) return;
    for (const instance of this.instances) {
      if (instance.profile === this.current) this.sendAction(instance, "willDisappear", this.payload(instance));
    }
    this.previous = this.current;
    this.current = profile;
    this.store.profile = profile.id;
    this.dialsDown.clear();
    for (const instance of this.instances) {
      if (instance.profile === profile) this.sendAction(instance, "willAppear", this.payload(instance));
    }
    this.emitSnapshot();
  }

  // ---- Helpers

  private visible(controller: Slot["controller"], index: number): Instance | undefined {
    return this.instances.find((instance) => instance.profile === this.current && instance.slot.controller === controller && instance.index === index);
  }

  private payload(instance: Instance): JsonObject {
    return {
      settings: instance.settings,
      coordinates: { column: instance.slot.column, row: instance.slot.row },
      controller: instance.slot.controller,
      isInMultiAction: false,
      state: instance.state,
      resources: {}
    };
  }

  private keyView(instance: Instance | undefined): KeyView {
    return { ...(instance?.image ? { image: instance.image } : {}), ...(instance && instance.glance !== undefined ? { glance: instance.glance } : {}) };
  }

  private dialView(instance: Instance | undefined): DialView {
    if (!instance) return { trigger: {}, present: false };
    return {
      trigger: instance.trigger,
      present: true,
      ...(instance.canvas ? { canvas: instance.canvas } : {}),
      ...(instance.dialGlance ? { glance: instance.dialGlance } : {})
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

  private updated(instance: Instance): void {
    if (instance.profile !== this.current) return;
    if (instance.slot.controller === "Keypad") this.emit({ type: "key", index: instance.index, key: this.keyView(instance) });
    else this.emit({ type: "dial", index: instance.index, dial: this.dialView(instance) });
  }

  private sendAction(instance: Instance, event: string, payload: JsonObject, id?: string): void {
    const run = this.running.get(instance.plugin.uuid);
    if (!run) return;
    this.send(run, { event, action: instance.slot.action, context: instance.context, device: DEVICE_ID, payload, ...(id ? { id } : {}) });
  }

  private send(run: Running, message: JsonObject): void {
    if (run.socket?.readyState === 1) run.socket.send(JSON.stringify(message));
  }

  private emit(message: HostMessage): void {
    for (const listener of this.listeners) listener(message);
  }
}

function definedStrings(value: JsonObject): Trigger {
  const trigger: Trigger = {};
  for (const key of ["rotate", "push", "touch", "longTouch"] as const) {
    const text = stringField(value, key);
    if (text !== undefined) trigger[key] = text;
  }
  return trigger;
}
