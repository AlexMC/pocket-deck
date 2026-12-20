// The panel: draws what the plugins send and turns clicks, holds, scrolling and keys into Stream Deck+ input.
// It connects to the station's host: on this Mac, or over Tailscale on the Mac with the Stream Deck.

import { isObject, stringField } from "../host/guards.ts";
import { DIAL_COUNT, KEY_COUNT, SIZES, UNAUTHORIZED, type DialView, type HostMessage, type Size, type Snapshot, type UiMessage } from "../host/messages.ts";
import { canRotate, createSkins, drawTitle, DRAG_START_PX, DRAG_TICK_PX, REPEAT_DELAY_MS, REPEAT_MS, SKIN_NAMES, SKINS, type Align, type Note, type Rect, type Skin, type SkinLayout, type Valign } from "./skins.ts";
import { feedbackParts, renderFeedback } from "./strip.ts";

declare global {
  interface Window {
    webkit?: { messageHandlers?: { pocket?: { postMessage(message: unknown): void } } };
    /** Injected by the app before the page loads. */
    pocketDeck?: unknown;
    /** Called by the app: its Skin menus and the skins' right-click menu. */
    pocketDeckNative?: { setSkin(skin: string): void; setProfile(id: string): void; setAlign(side: string): void; setValign(end: string): void; pointer(x: number | null, y?: number): void };
  }
}

/** Messages to the native panel (WKWebView); nothing happens in a plain browser. */
type NativeMessage =
  | { type: "resize"; width: number; height: number; radius: number }
  | { type: "preferences"; preferences: Preferences }
  | { type: "dragRegions"; rects: Rect[] }
  | { type: "haptic" }
  | { type: "hide" }
  | { type: "useAnyway"; value: boolean }
  | { type: "attention"; count: number; urgent: boolean }
  | { type: "unauthorized" }
  | ({ type: "skinLayout" } & (SkinLayout | { skin: "deck" }))
  | { type: "menu"; skin: Skin; profiles: { id: string; title: string; current: boolean }[] };

/** Where the panel's host is. Without the app (a browser, in development), the page's own server. */
type Config = { socket: string; token?: string; remote: boolean; station: string; preferences?: unknown };

function readConfig(): Config {
  const injected = isObject(window.pocketDeck) ? window.pocketDeck : {};
  const token = stringField(injected, "token");
  return {
    socket: stringField(injected, "socket") ?? `ws://${location.host}/ui`,
    remote: injected.remote === true,
    station: stringField(injected, "station") ?? "this Mac",
    ...(token ? { token } : {}),
    ...(isObject(injected.preferences) ? { preferences: injected.preferences } : {})
  };
}

/**
 * Each Mac's panel keeps its own skin, size, puck keys, scale (`zoom`, 0.5–1, applied by the app), `glass`
 * (0 a solid case, 1 clear glass), and `align` and `valign` (the side and end each skin the app has turned round is
 * pinned to). The app stores them; a plain browser keeps them in localStorage.
 */
type Preferences = {
  skin: Skin; size: Size; last: Exclude<Size, "puck">; puck: Record<string, number>; zoom: number; glass: number;
  align: Partial<Record<Skin, Align>>; valign: Partial<Record<Skin, Valign>>;
};
const PREFERENCES_KEY = "pocketDeck.panel";
const ZOOM = { min: 0.5, max: 1, step: 0.05, initial: 0.75 };
const GLASS = 0.4;

function readPreferences(injected: unknown): Preferences {
  let saved = injected;
  if (saved === undefined) {
    try {
      saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "null");
    } catch {
      saved = undefined;
    }
  }
  const value = isObject(saved) ? saved : {};
  const puck = isObject(value.puck) ? value.puck : {};
  const align = isObject(value.align) ? value.align : {};
  const valign = isObject(value.valign) ? value.valign : {};
  return {
    skin: SKINS.find((skin) => skin === value.skin) ?? "deck",
    size: SIZES.find((size) => size === value.size) ?? "full",
    last: value.last === "dash" || value.last === "keys" ? value.last : "full",
    puck: Object.fromEntries(Object.entries(puck).filter((entry): entry is [string, number] => typeof entry[1] === "number")),
    zoom: clamp(typeof value.zoom === "number" ? value.zoom : ZOOM.initial, ZOOM.min, ZOOM.max),
    glass: clamp(typeof value.glass === "number" ? value.glass : GLASS, 0, 1),
    align: Object.fromEntries(SKINS.flatMap((skin) => (align[skin] === "left" || align[skin] === "right" ? [[skin, align[skin]]] : []))),
    valign: Object.fromEntries(SKINS.flatMap((skin) => (valign[skin] === "top" || valign[skin] === "bottom" ? [[skin, valign[skin]]] : [])))
  };
}

function savePreferences(): void {
  if (window.webkit?.messageHandlers?.pocket) {
    native({ type: "preferences", preferences });
    return;
  }
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // No storage (private browsing): the panel just forgets its size.
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const config = readConfig();
const preferences = readPreferences(config.preferences);

const HOLD_MS = 500;
/** Scrolling this far turns a dial one tick. */
const TICK_PX = 36;
const DEFAULT_PUCK = 3;
const SIZE_ICONS: Record<Size, string> = {
  full: '<svg width="16" height="12" viewBox="0 0 16 12"><rect x=".5" y=".5" width="15" height="11" rx="2" fill="none" stroke="#9aa"/><rect x="3" y="2.5" width="10" height="4" fill="#9aa"/><circle cx="4" cy="9" r="1.2" fill="#9aa"/><circle cx="8" cy="9" r="1.2" fill="#9aa"/><circle cx="12" cy="9" r="1.2" fill="#9aa"/></svg>',
  dash: '<svg width="16" height="12" viewBox="0 0 16 12"><rect x=".5" y="2.5" width="15" height="7" rx="2" fill="none" stroke="#9aa"/><rect x="3" y="4.5" width="10" height="1.6" fill="#9aa"/><circle cx="5" cy="7.6" r=".9" fill="#9aa"/><circle cx="11" cy="7.6" r=".9" fill="#9aa"/></svg>',
  keys: '<svg width="16" height="12" viewBox="0 0 16 12"><g fill="#9aa"><rect x="1" y="2" width="3" height="3"/><rect x="5" y="2" width="3" height="3"/><rect x="9" y="2" width="3" height="3"/><rect x="13" y="2" width="2" height="3"/><rect x="1" y="7" width="3" height="3"/><rect x="5" y="7" width="3" height="3"/><rect x="9" y="7" width="3" height="3"/><rect x="13" y="7" width="2" height="3"/></g></svg>',
  puck: '<svg width="16" height="12" viewBox="0 0 16 12"><rect x="4.5" y="1.5" width="7" height="9" rx="2" fill="none" stroke="#9aa"/><rect x="6.5" y="4" width="3" height="4" fill="#9aa"/></svg>'
};
const SIZE_NAMES: Record<Size, string> = { full: "Full", dash: "Dash: strip and dials", keys: "Keys", puck: "Puck: one key" };

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} is missing`);
  return found;
}

function imageElement(id: string): HTMLImageElement {
  const found = element(id);
  if (!(found instanceof HTMLImageElement)) throw new Error(`#${id} isn't an image`);
  return found;
}

const panel = element("panel");
const tabs = element("tabs");
const pages = element("pages");
const sizes = element("sizes");
const toast = element("toast");
const puckImage = imageElement("puckImage");
const puckKey = element("puckKey");
const restingTitle = element("restingTitle");
const restingDetail = element("restingDetail");
const useAnyway = element("useAnyway");
const offlineTitle = element("offlineTitle");
const offlineDetail = element("offlineDetail");
const settings = element("settings");
const zoomInput = inputElement("zoom");
const glassInput = inputElement("glass");
const skinSelect = selectElement("skinSelect");

function selectElement(id: string): HTMLSelectElement {
  const found = element(id);
  if (!(found instanceof HTMLSelectElement)) throw new Error(`#${id} isn't a select`);
  return found;
}

function inputElement(id: string): HTMLInputElement {
  const found = element(id);
  if (!(found instanceof HTMLInputElement)) throw new Error(`#${id} isn't an input`);
  return found;
}

function native(message: NativeMessage): void {
  window.webkit?.messageHandlers?.pocket?.postMessage(message);
}

// ---- Skins: the deck's keys drawn from what they mean, in other shapes. Input takes the deck's own paths.

/** The skin the app last heard about; the deck's own messages follow a `skinLayout { skin: "deck" }`. */
let nativeSkin: Skin | null = null;
const skins = createSkins(element("skins"), {
  keyDown,
  keyUp,
  wheel: onWheel,
  dialDown,
  turn,
  dialUp,
  hoverDial: (index) => {
    hovered = index;
  },
  layout: (layout) => {
    nativeSkin = layout.skin;
    native({ type: "skinLayout", ...layout });
  },
  dragRegions: (rects) => native({ type: "dragRegions", rects }),
  menu: () => native({
    type: "menu",
    skin: preferences.skin,
    profiles: (snapshot?.profiles ?? []).map((profile) => ({ id: profile.id, title: profile.title, current: profile.id === snapshot?.current }))
  }),
  useAnyway: () => native({ type: "useAnyway", value: true }),
  align: () => preferences.align[preferences.skin],
  valign: () => preferences.valign[preferences.skin]
});

function setSkin(skin: Skin): void {
  if (skin === preferences.skin) return;
  releaseEverything();
  preferences.skin = skin;
  savePreferences();
  render();
}

window.pocketDeckNative = {
  setSkin: (name) => {
    const skin = SKINS.find((candidate) => candidate === name);
    if (skin) setSkin(skin);
  },
  setProfile: (id) => send({ type: "profile", id }),
  setAlign: (side) => {
    if (preferences.skin === "deck" || (side !== "left" && side !== "right")) return;
    preferences.align[preferences.skin] = side;
    savePreferences();
    skins.realign();
  },
  setValign: (end) => {
    if (preferences.skin === "deck" || (end !== "top" && end !== "bottom")) return;
    preferences.valign[preferences.skin] = end;
    savePreferences();
    skins.realign();
  },
  // Where the app sees the pointer while a skin shows: the skins hover from it (see skins.ts).
  pointer: (x, y) => skins.pointer(typeof x === "number" ? x : null, typeof y === "number" ? y : 0)
};

/** The next (step 1) or previous (−1) deck. */
function cycleProfile(step: 1 | -1): void {
  const profiles = snapshot?.profiles ?? [];
  const at = profiles.findIndex((profile) => profile.id === snapshot?.current);
  const next = profiles[(at + step + profiles.length) % profiles.length];
  if (next) send({ type: "profile", id: next.id });
}

/** The current deck's next (step 1) or previous (−1) page, wrapping like Stream Deck's own page actions. */
function turnPage(step: 1 | -1): void {
  const page = snapshot?.page;
  if (page && page.count > 1) send({ type: "page", index: (page.index + step + page.count) % page.count });
}

/** What a skin shows instead of the deck: connecting, unreachable, not paired, or resting. */
function skinNote(): Note | null {
  if (offline !== null) return { text: offlineMessage()[0], action: false };
  if (snapshot?.active !== false) return null;
  return config.remote ? { text: `Waking the plugins on ${config.station}…`, action: false } : { text: "Resting while your Stream Deck+ is connected: use anyway", action: true };
}

// ---- Connection to the host

let snapshot: Snapshot | null = null;
let socket: WebSocket | null = null;
/** null while connected; else why not, for the overlay. */
let offline: "connecting" | "unreachable" | "unauthorized" | null = "connecting";
let failures = 0;
let lastAttention = "";
/** When the host was last heard from: it sends at least every 10 s, so a longer silence is a dead connection. */
let lastHeard = 0;
/** Whether this connection's host sends "alive": an older station doesn't, and its quiet is no sign of a dead link. */
let beating = false;
const SILENCE_MS = 30_000;

function connect(): void {
  const url = new URL(config.socket);
  if (config.token) url.searchParams.set("token", config.token);
  const current = new WebSocket(url);
  socket = current;
  current.onopen = () => {
    failures = 0;
    offline = null;
    lastHeard = Date.now();
    beating = false;
    render();
  };
  current.onmessage = (event) => {
    lastHeard = Date.now();
    const message: unknown = JSON.parse(String(event.data));
    if (isHostMessage(message)) receive(message);
  };
  current.onclose = (event) => disconnected(current, event.code);
}

/** Shows why the panel is offline and, unless the station refused this Mac, connects again. */
function disconnected(current: WebSocket, code: number): void {
  if (socket !== current) return;
  socket = null;
  releaseEverything();
  if (code === UNAUTHORIZED) {
    offline = "unauthorized";
    native({ type: "unauthorized" });
    render();
    return;
  }
  failures += 1;
  offline = failures > 1 ? "unreachable" : "connecting";
  render();
  setTimeout(connect, Math.min(1000 * failures, 5000));
}

// A connection whose other end vanished (this Mac or the station slept, or changed network) can stay open with
// nothing arriving, and showed stale keys until a press failed on it. Date.now() also counts time asleep, so this
// catches it within seconds of waking. close() alone may wait for a reply that never comes: reconnect now.
setInterval(() => {
  if (!beating || socket?.readyState !== WebSocket.OPEN || Date.now() - lastHeard <= SILENCE_MS) return;
  const dead = socket;
  dead.close();
  disconnected(dead, 1006);
}, 5000);

function isHostMessage(value: unknown): value is HostMessage {
  return (
    isObject(value) &&
    (value.type === "snapshot" || value.type === "key" || value.type === "dial" || value.type === "flash" || value.type === "alive")
  );
}

function send(message: UiMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function receive(message: HostMessage): void {
  if (message.type === "alive") {
    beating = true;
    return;
  }
  if (message.type === "snapshot") {
    snapshot = message.snapshot;
    const attention = JSON.stringify(snapshot.attention);
    if (attention !== lastAttention) native({ type: "attention", ...snapshot.attention });
    lastAttention = attention;
    render();
    return;
  }
  if (!snapshot) return;
  if (message.type === "key") {
    snapshot.keys[message.index] = message.key;
    renderKey(message.index);
    if (message.index === puckIndex()) renderPuck();
    skins.keyChanged(message.index);
  } else if (message.type === "dial") {
    snapshot.dials[message.index] = message.dial;
    renderDial(message.index);
    skins.dialChanged();
  } else {
    flash(message.target, message.index, message.kind);
    if (message.target === "key") skins.flash(message.index, message.kind);
  }
}

// ---- Building the panel

const keys = Array.from({ length: KEY_COUNT }, (_, index) => {
  const key = document.createElement("div");
  key.className = "key";
  const image = document.createElement("img");
  image.alt = "";
  key.append(image);
  element("keys").append(key);
  return { key, image, index };
});

const dials = Array.from({ length: DIAL_COUNT }, (_, index) => {
  const zone = document.createElement("div");
  zone.className = "zone";
  const image = document.createElement("img");
  image.alt = "";
  const feedback = feedbackParts();
  zone.append(image, feedback.box);
  element("strip").append(zone);
  const cap = document.createElement("div");
  cap.className = "cap";
  const left = document.createElement("button");
  left.className = "step";
  left.textContent = "‹";
  const push = document.createElement("button");
  push.className = "push";
  const right = document.createElement("button");
  right.className = "step";
  right.textContent = "›";
  cap.append(left, push, right);
  element("caps").append(cap);
  return { zone, image, feedback, cap, left, push, right, index };
});

// ---- Rendering

function render(): void {
  const skin = preferences.skin;
  skinSelect.value = skin;
  panel.style.display = skin === "deck" ? "" : "none";
  skins.show(skin, snapshot, skin === "deck" ? null : skinNote());
  if (skin !== "deck") {
    applyAppearance();
    return;
  }
  panel.dataset.size = preferences.size;
  panel.classList.toggle("rest", offline === null && snapshot?.active === false);
  panel.classList.toggle("offline", offline !== null);
  renderOverlays();
  tabs.replaceChildren(...(snapshot?.profiles ?? []).map((profile) => {
    const button = document.createElement("button");
    button.textContent = profile.title;
    button.classList.toggle("on", profile.id === snapshot?.current);
    if (profile.attention && profile.id !== snapshot?.current) {
      const dot = document.createElement("span");
      dot.className = "dot";
      button.append(dot);
    }
    button.addEventListener("click", () => send({ type: "profile", id: profile.id }));
    return button;
  }));
  renderPages();
  sizes.replaceChildren(...SIZES.map((size) => {
    const button = document.createElement("button");
    button.innerHTML = SIZE_ICONS[size];
    button.title = SIZE_NAMES[size];
    button.classList.toggle("on", size === preferences.size);
    button.addEventListener("click", () => setSize(size));
    return button;
  }));
  applyAppearance();
  for (const { index } of keys) renderKey(index);
  for (const { index } of dials) renderDial(index);
  renderPuck();
  layoutChanged();
}

/** One dot per page of the current deck, after the tabs; only when it has more than one page. */
function renderPages(): void {
  const page = snapshot?.page;
  pages.hidden = !page || page.count < 2;
  if (!page || pages.hidden) {
    pages.replaceChildren();
    return;
  }
  pages.replaceChildren(...Array.from({ length: page.count }, (_, index) => {
    const button = document.createElement("button");
    button.title = `Page ${index + 1} of ${page.count}`;
    button.classList.toggle("on", index === page.index);
    button.addEventListener("click", () => send({ type: "page", index }));
    return button;
  }));
}

function renderKey(index: number): void {
  const key = snapshot?.keys[index];
  const source = key?.image ?? "";
  const { image } = keys[index];
  if (image.getAttribute("src") !== source) image.src = source;
  image.style.visibility = source ? "visible" : "hidden";
  // The panel's transform scales the title with the zoom, like the rest of the key.
  drawTitle(image, key?.title);
}

function renderDial(index: number): void {
  const dial = snapshot?.dials[index];
  const parts = dials[index];
  const source = dial?.canvas ?? "";
  if (parts.image.getAttribute("src") !== source) parts.image.src = source;
  parts.image.style.visibility = source ? "visible" : "hidden";
  renderFeedback(parts.feedback, dial?.canvas ? undefined : dial?.feedback);
  parts.cap.classList.toggle("absent", !dial?.present);
  parts.cap.classList.toggle("norotate", dial ? !canRotate(dial) : true);
  parts.push.textContent = dial ? dialName(dial, index) : "";
  parts.push.title = dial ? describe(dial) : "";
}

function puckIndex(): number {
  const current = snapshot?.current;
  return (current ? preferences.puck[current] : undefined) ?? DEFAULT_PUCK;
}

function renderPuck(): void {
  const key = snapshot?.keys[puckIndex()];
  const source = key?.image ?? "";
  if (puckImage.getAttribute("src") !== source) puckImage.src = source;
  drawTitle(puckImage, key?.title);
}

/** A dial's name on its control: what turning it does, else what pressing it does, else its action's name. */
function dialName(dial: DialView, index: number): string {
  return dial.trigger.rotate ?? dial.trigger.push ?? dial.name ?? `Dial ${index + 1}`;
}

/** What a dial does, for its control's tooltip: turn, press, tap. */
function describe(dial: DialView): string {
  const { rotate, push, touch, longTouch } = dial.trigger;
  return [rotate && `Turn: ${rotate}`, push && `Press: ${push}`, touch && `Tap the strip: ${touch}`, longTouch && `Hold the strip: ${longTouch}`]
    .filter(Boolean)
    .join("\n");
}

let hovered: number | null = null;

/** Corner radius at full scale, the case's and the puck's (style.css --radius). */
const RADIUS = 16;
let lastSize = "";
/**
 * Tells the native panel its size and corner radius, in points (the panel is scaled with a transform, so its
 * box already is), and where it can be dragged. Measured at once, not in an animation frame: the panel appears
 * on its first size, and a web view that isn't on screen yet gets no frames.
 */
function layoutChanged(): void {
  // Coming back from a skin: the app restores the deck's window first, then takes its size.
  if (nativeSkin !== "deck") {
    native({ type: "skinLayout", skin: "deck" });
    nativeSkin = "deck";
    lastSize = "";
  }
  const box = panel.getBoundingClientRect();
  const size = `${Math.ceil(box.width)}x${Math.ceil(box.height)}`;
  if (size !== lastSize) native({ type: "resize", width: Math.ceil(box.width), height: Math.ceil(box.height), radius: RADIUS * preferences.zoom });
  lastSize = size;
  sendDragRegions();
}

/** The title bar's empty space and the puck's grip drag the panel; the title bar only while it shows. */
function sendDragRegions(): void {
  const rects = [...document.querySelectorAll(".drag")]
    .filter((region) => !(region.closest(".chrome") && !panel.classList.contains("chrome-shown")))
    .map((region) => region.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }));
  native({ type: "dragRegions", rects });
}

// ---- The title bar (tabs, sizes, settings) shows only while the pointer is at the top edge, or on the bar.

/** How near the top edge, at full scale, the pointer brings the title bar out. */
const REVEAL_PX = 18;
const BAR_PX = 30;
let chromeTimer: number | undefined;

function showChrome(shown: boolean): void {
  clearTimeout(chromeTimer);
  if (panel.classList.contains("chrome-shown") === shown) return;
  panel.classList.toggle("chrome-shown", shown);
  sendDragRegions();
}

function hideChromeSoon(): void {
  clearTimeout(chromeTimer);
  if (!settings.hidden) return;
  chromeTimer = window.setTimeout(() => showChrome(false), 300);
}

panel.addEventListener("pointermove", (event) => {
  if (preferences.size === "puck") return;
  const y = (event.clientY - panel.getBoundingClientRect().top) / preferences.zoom;
  if (y <= (panel.classList.contains("chrome-shown") ? BAR_PX : REVEAL_PX)) showChrome(true);
  else hideChromeSoon();
});
panel.addEventListener("pointerleave", hideChromeSoon);

function setSize(size: Size): void {
  preferences.size = size;
  if (size !== "puck") preferences.last = size;
  savePreferences();
  render();
}

/** The panel's scale, and the case's tint over the native glass: from nearly solid (glass 0) to clear (glass 1). */
function applyAppearance(): void {
  panel.style.setProperty("--scale", String(preferences.zoom));
  const tint = String(0.96 - preferences.glass * 0.96);
  panel.style.setProperty("--tint", tint);
  element("skins").style.setProperty("--tint", tint);
  zoomInput.value = String(Math.round(preferences.zoom * 100));
  glassInput.value = String(Math.round(preferences.glass * 100));
  element("zoomValue").textContent = `${Math.round(preferences.zoom * 100)}%`;
  element("glassValue").textContent = `${Math.round(preferences.glass * 100)}%`;
}

function setZoom(zoom: number): void {
  preferences.zoom = clamp(Math.round(Math.round(zoom / ZOOM.step) * ZOOM.step * 100) / 100, ZOOM.min, ZOOM.max);
  applyAppearance();
  savePreferences();
  layoutChanged();
}

function toggleSettings(open = settings.hidden): void {
  settings.hidden = !open;
  element("gear").classList.toggle("on", open);
  if (open) showChrome(true);
  else hideChromeSoon();
}

element("gear").addEventListener("click", () => toggleSettings());
zoomInput.addEventListener("input", () => setZoom(Number(zoomInput.value) / 100));
glassInput.addEventListener("input", () => {
  preferences.glass = Number(glassInput.value) / 100;
  applyAppearance();
  savePreferences();
});
skinSelect.replaceChildren(...SKINS.map((skin) => Object.assign(document.createElement("option"), { value: skin, textContent: SKIN_NAMES[skin] })));
skinSelect.addEventListener("change", () => {
  const skin = SKINS.find((candidate) => candidate === skinSelect.value);
  if (skin) setSkin(skin);
});

/** Why the panel can't show the deck, when it's offline: a title and a detail. */
function offlineMessage(): [string, string] {
  const station = config.remote ? config.station : "this Mac";
  if (offline === "unauthorized") return [`${station} doesn't know this Mac`, "Pair again: Change Setup… in the menu bar menu."];
  if (offline === "unreachable") return [`Can't reach ${station}`, config.remote ? "Is it awake and on Tailscale? Trying again…" : "Pocket Deck's host isn't answering. Trying again…"];
  return [`Connecting to ${station}…`, ""];
}

/** What the panel says while it can't show the deck: resting, connecting, unreachable or not paired. */
function renderOverlays(): void {
  const station = config.remote ? config.station : "this Mac";
  restingTitle.textContent = config.remote ? `Waking the plugins on ${station}…` : "Your Stream Deck+ is connected";
  restingDetail.textContent = config.remote ? "" : "Pocket Deck rests while it is, so your plugins don't run twice.";
  useAnyway.hidden = config.remote;
  const [title, detail] = offlineMessage();
  offlineTitle.textContent = title;
  offlineDetail.textContent = detail;
}

let toastTimer: number | undefined;
function say(text: string): void {
  toast.textContent = text;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 1600);
}

function flash(target: "key" | "dial", index: number, kind: "alert" | "ok"): void {
  const host = target === "key" ? keys[index]?.key : dials[index]?.zone;
  if (!host) return;
  const mark = document.createElement("div");
  mark.className = `${target === "key" ? "flash" : "flash-icon"} ${kind}`;
  mark.textContent = kind === "ok" ? "✓" : "⚠";
  host.append(mark);
  setTimeout(() => mark.remove(), 1100);
}

// ---- Keys: press, hold (the plugin times holds, as on the deck), right-click for the puck

const keysDown = new Set<number>();

function keyDown(index: number): void {
  if (keysDown.has(index) || !snapshot?.active) return;
  keysDown.add(index);
  keys[index].key.classList.add("down");
  send({ type: "key", index, down: true });
}

function keyUp(index: number): void {
  if (!keysDown.delete(index)) return;
  keys[index].key.classList.remove("down");
  send({ type: "key", index, down: false });
}

for (const { key, index } of keys) {
  key.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    key.setPointerCapture(event.pointerId);
    keyDown(index);
  });
  key.addEventListener("pointerup", () => keyUp(index));
  key.addEventListener("pointercancel", () => keyUp(index));
  key.addEventListener("contextmenu", () => {
    if (!snapshot?.current) return;
    preferences.puck[snapshot.current] = index;
    savePreferences();
    renderPuck();
    say(`The puck now shows key ${index + 1}`);
  });
}

// ---- Dials: each quarter of the strip and its ‹ name › control

const scrolled = new Array<number>(DIAL_COUNT).fill(0);
let scrollSettle: number | undefined;

function turn(index: number, ticks: number): void {
  const dial = snapshot?.dials[index];
  if (!dial || !canRotate(dial) || !snapshot?.active) return;
  send({ type: "dialRotate", index, ticks });
  native({ type: "haptic" });
  const chip = document.createElement("span");
  chip.className = "tick";
  chip.style[ticks > 0 ? "right" : "left"] = "8px";
  chip.textContent = ticks > 0 ? `+${ticks} ›` : `‹ −${-ticks}`;
  dials[index].zone.append(chip);
  setTimeout(() => chip.remove(), 700);
}

function onWheel(index: number, event: WheelEvent): void {
  event.preventDefault();
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  scrolled[index] += event.deltaMode === WheelEvent.DOM_DELTA_LINE ? delta * TICK_PX : delta;
  const ticks = Math.trunc(scrolled[index] / TICK_PX);
  if (ticks) {
    scrolled[index] -= ticks * TICK_PX;
    turn(index, ticks);
  }
  clearTimeout(scrollSettle);
  scrollSettle = window.setTimeout(() => scrolled.fill(0), 250);
}

const pressing = new Map<number, { held: number }>();

function dialDown(index: number): void {
  if (pressing.has(index) || !snapshot?.dials[index]?.present || !snapshot.active) return;
  const push = dials[index].push;
  push.classList.add("down");
  pressing.set(index, { held: window.setTimeout(() => push.classList.add("held"), HOLD_MS) });
  send({ type: "dialPress", index, down: true });
}

function dialUp(index: number): void {
  const press = pressing.get(index);
  if (!press) return;
  pressing.delete(index);
  clearTimeout(press.held);
  dials[index].push.classList.remove("down", "held");
  send({ type: "dialPress", index, down: false });
}

for (const { zone, cap, left, push, right, index } of dials) {
  zone.addEventListener("wheel", (event) => onWheel(index, event), { passive: false });
  cap.addEventListener("wheel", (event) => onWheel(index, event), { passive: false });
  for (const part of [zone, cap]) {
    part.addEventListener("pointerenter", () => {
      hovered = index;
    });
    part.addEventListener("pointerleave", () => {
      hovered = null;
    });
  }

  // The strip is a touchscreen: a click is a tap, a long click a long touch, where it landed in the dial's 200 × 100
  // canvas. Dragging sideways instead turns the dial, one tick per DRAG_TICK_PX, like a knob.
  let touchStart = 0;
  let dragStart = 0;
  let dragAnchor = 0;
  let dragging = false;
  zone.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !snapshot?.active) return;
    zone.setPointerCapture(event.pointerId);
    zone.classList.add("down");
    touchStart = performance.now();
    dragStart = dragAnchor = event.clientX;
    dragging = false;
  });
  zone.addEventListener("pointermove", (event) => {
    if (!touchStart) return;
    if (!dragging && Math.abs(event.clientX - dragStart) < DRAG_START_PX) return;
    dragging = true;
    const ticks = Math.trunc((event.clientX - dragAnchor) / DRAG_TICK_PX);
    if (!ticks) return;
    dragAnchor += ticks * DRAG_TICK_PX;
    turn(index, ticks);
  });
  zone.addEventListener("pointerup", (event) => {
    if (!touchStart) return;
    zone.classList.remove("down");
    if (!dragging) {
      const box = zone.getBoundingClientRect();
      const x = Math.min(200, Math.max(0, ((event.clientX - box.left) / box.width) * 200));
      const y = Math.min(100, Math.max(0, ((event.clientY - box.top) / box.height) * 100));
      send({ type: "touch", index, hold: performance.now() - touchStart >= HOLD_MS, x, y });
    }
    touchStart = 0;
  });
  zone.addEventListener("pointercancel", () => {
    zone.classList.remove("down");
    touchStart = 0;
  });

  // Arrows: one tick per press, repeating while held, like turning steadily.
  for (const [step, ticks] of [[left, -1], [right, 1]] as const) {
    let repeat: number | undefined;
    const stop = () => {
      clearTimeout(repeat);
      step.classList.remove("down");
    };
    step.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      step.setPointerCapture(event.pointerId);
      step.classList.add("down");
      turn(index, ticks);
      repeat = window.setTimeout(function again() {
        turn(index, ticks);
        repeat = window.setTimeout(again, REPEAT_MS);
      }, REPEAT_DELAY_MS);
    });
    step.addEventListener("pointerup", stop);
    step.addEventListener("pointercancel", stop);
  }

  push.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    push.setPointerCapture(event.pointerId);
    dialDown(index);
  });
  push.addEventListener("pointerup", () => dialUp(index));
  push.addEventListener("pointercancel", () => dialUp(index));
}

// ---- Puck, resting, keyboard

puckKey.addEventListener("click", () => setSize(preferences.last));
useAnyway.addEventListener("click", () => native({ type: "useAnyway", value: true }));
document.addEventListener("contextmenu", (event) => event.preventDefault());

addEventListener("keydown", (event) => {
  // ⌘− ⌘= ⌘0: the panel's scale, like zooming a page.
  if (event.metaKey && (event.key === "-" || event.key === "=" || event.key === "+" || event.key === "0")) {
    event.preventDefault();
    setZoom(event.key === "0" ? ZOOM.initial : preferences.zoom + (event.key === "-" ? -ZOOM.step : ZOOM.step));
    return;
  }
  if (event.metaKey) return;
  if (event.key === "Escape" && !settings.hidden) {
    toggleSettings(false);
    return;
  }
  if (/^[1-8]$/.test(event.key) && !event.ctrlKey && !event.altKey) {
    if (!event.repeat) keyDown(Number(event.key) - 1);
  } else if (event.ctrlKey && event.altKey && /^Digit[1-9]$/.test(event.code)) {
    // ⌃⌥1–9: straight to that profile (by code: with ⌥ held, the key is a symbol).
    const profile = snapshot?.profiles[Number(event.code.slice(5)) - 1];
    if (profile) send({ type: "profile", id: profile.id });
  } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && event.ctrlKey && event.altKey) {
    cycleProfile(event.key === "ArrowRight" ? 1 : -1);
  } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && event.ctrlKey && event.altKey) {
    turnPage(event.key === "ArrowDown" ? 1 : -1);
  } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && hovered !== null) {
    turn(hovered, event.key === "ArrowRight" ? 1 : -1);
  } else if (event.key === "Enter" && hovered !== null && !event.repeat) {
    dialDown(hovered);
  } else if (event.key === "Escape") {
    native({ type: "hide" });
  } else {
    return;
  }
  event.preventDefault();
});
addEventListener("keyup", (event) => {
  if (/^[1-8]$/.test(event.key)) keyUp(Number(event.key) - 1);
  if (event.key === "Enter") for (const index of [...pressing.keys()]) dialUp(index);
});
/** Lets go of every key and dial still held: losing focus or the connection mid-press must not leave one down. */
function releaseEverything(): void {
  for (const index of [...keysDown]) keyUp(index);
  for (const index of [...pressing.keys()]) dialUp(index);
}
addEventListener("blur", releaseEverything);

connect();
// A station that doesn't answer at once gets a panel that says so, instead of no panel at all.
setTimeout(() => {
  if (!snapshot) render();
}, 800);
