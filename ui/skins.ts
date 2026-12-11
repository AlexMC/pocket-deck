// Skins: small panels that draw each key from what it means (its glance) instead of its picture.
// The app gives each skin its own window (an envelope with room for its hover states), places it by its anchor,
// puts native glass behind its shell and lets clicks through everywhere else; this module draws the skin and
// tells the app where the shell, its glass and its clickable parts are.

import type { DialView, Glance, GlanceIcon, KeyTitle, KeyView, Snapshot, Tone } from "../host/messages.ts";
import { feedbackParts, renderFeedback, type FeedbackParts } from "./strip.ts";

export type Skin = "deck" | "island" | "dock" | "rail" | "pills" | "halo" | "mini";
export const SKINS: readonly Skin[] = ["deck", "island", "dock", "rail", "pills", "halo", "mini"];
export const SKIN_NAMES: Record<Skin, string> = { deck: "Deck", island: "Island", dock: "Dock", rail: "Rail", pills: "Pills", halo: "Halo", mini: "Mini" };

/** Dragging a dial sideways turns it one tick per DRAG_TICK_PX, once past DRAG_START_PX (less is a click). */
export const DRAG_TICK_PX = 16;
export const DRAG_START_PX = 6;
/** A held ‹ or › turns its dial once, then again every REPEAT_MS after REPEAT_DELAY_MS, like turning steadily. */
export const REPEAT_DELAY_MS = 420;
export const REPEAT_MS = 90;

/** A dial described without a turn doesn't turn; one described not at all might. */
export function canRotate(dial: DialView): boolean {
  return dial.present && (dial.trigger.rotate !== undefined || dial.trigger.push === undefined);
}

export type Rect = { x: number; y: number; width: number; height: number };
/** Where the app keeps a skin: `top` is the Pills (under the menu bar until dragged), `bottom` above the Dock. */
export type Anchor = "notch" | "bottom" | "right" | "top" | "free";
/** Which side of its window a skin is pinned to, growing away from it: the app turns the Pills round past the middle. */
export type Align = "left" | "right";
/** Which end of its window a skin is pinned to, opening away from it: the Pills turn upside down in a screen's lower half. */
export type Valign = "top" | "bottom";
export type SkinLayout = { skin: Exclude<Skin, "deck">; anchor: Anchor; width: number; height: number; glass: (Rect & { radius: number }) | null; hit: Rect[] };

/** What the skins need from the panel: input goes through the same paths as the deck's own controls. */
export type SkinHost = {
  keyDown(index: number): void;
  keyUp(index: number): void;
  wheel(index: number, event: WheelEvent): void;
  dialDown(index: number): void;
  /** Turns a dial by whole ticks (a dial chip's ‹ ›, or dragging it sideways). */
  turn(index: number, ticks: number): void;
  dialUp(index: number): void;
  hoverDial(index: number | null): void;
  layout(layout: SkinLayout): void;
  dragRegions(rects: Rect[]): void;
  menu(): void;
  useAnyway(): void;
  /** The side and the end the current skin is pinned to, when it has been turned round. */
  align(): Align | undefined;
  valign(): Valign | undefined;
};

/** What the panel shows instead of the deck: resting, connecting, unreachable. `action` offers "use anyway". */
export type Note = { text: string; action: boolean };

/** What a key shows: its glance, or, for a key no glance describes, its `face` (and its picture, for small marks). */
type Shown = Glance & { picture?: string; face?: KeyView; blank?: boolean };

const URGENCY: readonly Tone[] = ["blocked", "error", "done", "working", "actions", "info", "idle", "off", "empty"];
const LOUD: readonly Tone[] = ["blocked", "error", "done"];
const QUIET: readonly Tone[] = ["idle", "empty", "off", "info", "actions"];
/** Text with something to read: a letter or a digit, not a placeholder ("--", "…"). */
const READABLE = /[\p{L}\p{N}]/u;

function shownOf(key: KeyView | undefined, index: number): Shown {
  if (key?.glance) return key.glance;
  // A plugin that describes its keys left this one blank, whatever (black) picture it drew.
  if (key?.glance === null) return { tag: "", title: "", state: "", tone: "empty", glyph: "", blank: true };
  // Without a glance, a key is what Stream Deck shows on it, and nothing Pocket Deck can read: its picture and its
  // title are its content (a weather plugin draws the weather into its picture, the temperature into its title).
  // So its picture is drawn large where there's room, its face (the picture with the title over it, as on the
  // deck) where the key is a tile, and its title names it, with its action's name over it when that's different.
  if (key?.image || key?.title) {
    const title = key.title?.text.replace(/\s+/g, " ").trim();
    const name = key.name;
    return { tag: title && name && title !== name ? name : "", title: title || name || `Key ${index + 1}`, state: "", tone: "info", glyph: "", picture: key.image, face: key };
  }
  return { tag: "", title: "", state: "", tone: "empty", glyph: "", blank: true };
}

const loud = (shown: Shown) => !shown.summary && !shown.blank && LOUD.includes(shown.tone);
const rank = (shown: Shown) => (shown.blank ? URGENCY.length : URGENCY.indexOf(shown.tone));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function toned<T extends Element>(node: T, shown: { tone: Tone; blink?: boolean }): T {
  node.setAttribute("data-tone", shown.tone);
  node.classList.toggle("blink", shown.blink === true);
  return node;
}

function rectOf(node: Element): Rect {
  const box = node.getBoundingClientRect();
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

// ---- Icons, drawn in a 40 × 40 box; the key's tone colour is currentColor. Colours and images were checked by
// the host (#rrggbb, base64 data URLs), so they can go into the markup as they are.

const DEFAULT_PART = "#d9dde3";

/** The part on the plate: its thumbnail when the plugin has one, else a small isometric solid in its filament's colour. */
function partSvg(color: string, image: string | undefined, x: number, y: number, size: number): string {
  if (image) return `<image href="${image}" x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid meet"/>`;
  const scale = size / 30;
  const faces = [
    ["-13,-5 -6.5,1.2 -6.5,11.2 -13,5", 0.45],
    ["-6.5,1.2 6.5,1.2 6.5,11.2 -6.5,11.2", 0.28],
    ["6.5,1.2 13,-5 13,5 6.5,11.2", 0.16]
  ]
    .map(([points, shade]) => `<polygon points="${points}" fill="${color}"/><polygon points="${points}" fill="rgba(0,0,0,${shade})"/>`)
    .join("");
  return `<g transform="translate(${x} ${y}) scale(${scale})">${faces}<polygon points="13,-5 6.5,1.2 -6.5,1.2 -13,-5 -6.5,-11.2 6.5,-11.2" fill="${color}" stroke="rgba(255,255,255,.5)" stroke-width=".8"/><ellipse cx="0" cy="-5" rx="5" ry="2.8" fill="#14141c"/></g>`;
}

function iconSvg(icon: GlanceIcon): string {
  let body: string;
  switch (icon.kind) {
    case "part":
      body = partSvg(icon.color ?? DEFAULT_PART, icon.image, 20, 20, 34);
      break;
    case "progress": {
      const r = 17;
      const length = 2 * Math.PI * r;
      body = `<circle cx="20" cy="20" r="${r}" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="3.5"/><circle cx="20" cy="20" r="${r}" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${(length * icon.value).toFixed(2)} ${length.toFixed(2)}" transform="rotate(-90 20 20)"/>${partSvg(icon.color ?? DEFAULT_PART, icon.image, 20, 20, 20)}`;
      break;
    }
    case "printer":
      body = `<rect x="5" y="5" width="30" height="30" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><line x1="5" y1="12" x2="35" y2="12" stroke="currentColor" stroke-width="2"/><rect x="16" y="9" width="8" height="6" rx="1" fill="currentColor"/><line x1="10" y1="31" x2="30" y2="31" stroke="currentColor" stroke-width="2"/>${partSvg(icon.color ?? DEFAULT_PART, undefined, 20, 25.5, 13)}`;
      break;
    case "spool": {
      const known = icon.level !== null;
      const radius = icon.level === null ? 16 : 7.5 + 9 * icon.level;
      let turns = "";
      for (let r = 9; r < radius - 0.5; r += 2.2) turns += `<circle cx="20" cy="20" r="${r}" fill="none" stroke="rgba(0,0,0,.2)" stroke-width=".6"/>`;
      body = `<circle cx="20" cy="20" r="17.5" fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.5)" stroke-width="1.4"/><circle cx="20" cy="20" r="${radius}" fill="${icon.color}" stroke="rgba(255,255,255,.28)" stroke-width=".8"${known ? "" : ' opacity=".55" stroke-dasharray="2 2"'}/>${turns}<circle cx="20" cy="20" r="6.5" fill="#181825" stroke="rgba(255,255,255,.55)" stroke-width="1.2"/>${known ? '<circle cx="20" cy="20" r="2" fill="rgba(255,255,255,.55)"/>' : '<text x="20" y="23.2" text-anchor="middle" font-size="9" font-weight="800" fill="#cdd6f4" font-family="ui-monospace, monospace">?</text>'}`;
      break;
    }
  }
  return `<svg class="icon" viewBox="0 0 40 40" aria-hidden="true">${body}</svg>`;
}

/** What stands for a key in its smallest form: its icon, else its picture, else its glyph. */
function mark(shown: Shown): Element {
  if (shown.icon) {
    const holder = el("span");
    holder.innerHTML = iconSvg(shown.icon);
    return holder.firstElementChild ?? holder;
  }
  if (shown.picture) {
    const image = el("img", "picture");
    image.src = shown.picture;
    image.alt = "";
    return image;
  }
  return el("span", "glyph", shown.glyph);
}

/**
 * A key as a coloured tile with its mark. With `faces`, a key no glance describes shows its face instead; with
 * `labels`, a tile big enough to read (the Dock's) has its name over the mark and its state under it, as the deck's
 * own keys put them.
 */
function fillTile(tile: HTMLElement, shown: Shown, { faces = false, labels = false } = {}): void {
  toned(tile, shown);
  tile.classList.toggle("blank", shown.blank === true);
  const face = faces ? shown.face : undefined;
  tile.classList.toggle("has-face", face !== undefined);
  const labelled = labels && !face && !shown.blank;
  tile.classList.toggle("labelled", labelled);
  if (face) tile.replaceChildren(faceOf(face));
  else if (labelled) tile.replaceChildren(el("span", "name", shown.title), mark(shown), el("span", "state", shown.state));
  else tile.replaceChildren(mark(shown));
}

/**
 * A key as a cell shaped as on the deck (the Island's, the Pills' panel): a key a glance describes shows its tag, title
 * and state, its icon in the corner; another plugin's (or Stream Deck's own) looks as it does on the deck.
 */
function fillCell(cell: HTMLElement, key: Shown): void {
  toned(cell, key);
  cell.classList.toggle("blank", key.blank === true);
  cell.classList.toggle("has-face", key.face !== undefined);
  cell.title = key.face ? [key.tag, key.title].filter(Boolean).join(" · ") : "";
  cell.classList.toggle("has-icon", key.icon !== undefined);
  if (key.face) {
    cell.replaceChildren(faceOf(key.face));
    return;
  }
  cell.replaceChildren(el("span", "tag", key.tag), el("span", "title", key.title), el("span", "state", key.state));
  if (key.icon) cell.append(mark(key));
}

/** A key as Stream Deck draws it, as on the deck: its picture, and its title over it. */
function faceOf(key: KeyView): HTMLElement {
  const face = el("div", "face");
  const image = el("img");
  image.alt = "";
  if (key.image) image.src = key.image;
  else image.style.visibility = "hidden";
  face.append(image);
  drawTitle(image, key.title);
  return face;
}

/**
 * A key's title over its picture, as Stream Deck draws it. Sizes come in the units of its 72-point key; the
 * stylesheet scales them to the key's size (--unit). The overlay follows the picture, so a flash appended to the
 * key later still covers it.
 */
export function drawTitle(image: HTMLImageElement, title: KeyTitle | undefined): void {
  const next = image.nextElementSibling;
  const existing = next instanceof HTMLElement && next.classList.contains("key-title") ? next : null;
  if (!title) {
    existing?.remove();
    return;
  }
  const overlay = existing ?? Object.assign(document.createElement("div"), { className: "key-title" });
  if (!existing) image.after(overlay);
  overlay.dataset.align = title.align;
  overlay.textContent = title.text;
  overlay.style.setProperty("--size", String(title.size));
  overlay.style.setProperty("--outline", String(title.outline));
  overlay.style.color = title.color;
  overlay.style.fontWeight = title.bold ? "700" : "";
  overlay.style.fontStyle = title.italic ? "italic" : "";
  overlay.style.textDecoration = title.underline ? "underline" : "";
  // Quotes and backslashes can't come through: the family is the profile's, and goes into a CSS string.
  overlay.style.fontFamily = title.family ? `"${title.family.replace(/["\\]/g, "")}", var(--title-font)` : "";
}

function tileFor(index: number, className = "tile"): HTMLElement {
  const tile = el("div", className);
  tile.dataset.key = String(index);
  return tile;
}

// ---- Skins

type Built = {
  shell: HTMLElement;
  anchor: Anchor;
  /** Corner radius of the glass behind the shell, or null for no glass. */
  radius: ((shell: DOMRect) => number) | null;
  /** The window: measured once when built, so it doesn't change while hover states animate. */
  envelope: { width: number; height: number };
  /** Draws key `index` again, in place. */
  key(index: number): void;
  /** Everything that depends on more than one key, or on the deck: headline, counts, status line. */
  refresh(): void;
  /** Clickable areas beyond the shell (the Dock's magnified keys). */
  extraHit?(): Rect[];
  /** What the glass sits behind, when not the shell itself (the Dock's stretching bar). */
  glass?: HTMLElement;
  /** Areas that drag the window. */
  drag?(): Element[];
  /** Draws the dials again in place: a skin that shows their strip as the deck does (the Dock). */
  dials?(): void;
};

export function createSkins(root: HTMLElement, host: SkinHost) {
  let skin: Exclude<Skin, "deck"> | null = null;
  let snapshot: Snapshot | null = null;
  let note: Note | null = null;
  let built: Built | null = null;
  let lastLayout = "";
  let lastDrag = "";
  /** Each key's glance as last drawn: pictures change far more often than what keys mean. */
  const glances: string[] = [];
  /** The dials' names and the status line as last drawn: dial canvases change many times a second, these rarely. */
  let namesDrawn = "";
  let statusDrawn = "";
  const dialNames = () => JSON.stringify((snapshot?.dials ?? []).map((dial) => [dial.present, dial.trigger]));

  const shown = (index: number) => shownOf(snapshot?.keys[index], index);
  const all = () => Array.from({ length: 8 }, (_, index) => ({ index, shown: shown(index) }));
  const waiting = () => all().filter(({ shown }) => loud(shown)).length;
  const ordered = () => all().filter(({ shown }) => !shown.blank).sort((a, b) => rank(a.shown) - rank(b.shown) || a.index - b.index);
  const profile = () => snapshot?.profiles.find((candidate) => candidate.id === snapshot?.current);
  const otherAttention = () => (snapshot?.profiles ?? []).some((candidate) => candidate.attention && candidate.id !== snapshot?.current);
  const statusText = () =>
    note?.text ??
    (snapshot?.dials ?? [])
      .map((dial) => (dial.present ? dialLine(dial) : undefined))
      .filter((line): line is string => Boolean(line))
      .join(" · ");

  /**
   * A dial's part of the status line: its glance, else what it shows on the strip. That's "title value" for
   * Stream Deck's layouts; for a plugin's own layout, its text items in order ("ZZ Top – Gimme All Your Lovin'",
   * "Wed, 9 Dec – 11:24 AM – Los Angeles"), leaving out a title that only names the action ("Forecast") and
   * placeholders with nothing to read ("--", Weather's before it has a place), or just the title when that's all.
   * Dials are told apart by " · " in the status line, so a dial's parts take " – ".
   */
  function dialLine(dial: DialView): string {
    if (dial.glance?.line) return dial.glance.line;
    const title = dial.feedback?.title;
    const own = dial.feedback?.items;
    if (!own) return [title, dial.feedback?.value].filter(Boolean).join(" ");
    const texts = own.flatMap((item) => {
      if (item.type !== "text" || item.hidden || item.value === undefined) return [];
      const text = String(item.value);
      return READABLE.test(text) && !(item.key === "title" && text === dial.name) ? [text] : [];
    });
    return texts.join(" – ") || (title ?? "");
  }

  /** The deck's name; click to pick a deck (and a skin) from the menu. A dot when another deck has something waiting. */
  function deckName(className = "deckname"): HTMLElement {
    const button = el("button", className, profile()?.title ?? "POCKET DECK");
    if (otherAttention()) button.append(el("span", "elsewhere"));
    button.title = "Choose a deck";
    button.addEventListener("click", () => host.menu());
    return button;
  }

  /** The status line; while resting, it offers "Use anyway". */
  function statusLine(className: string): HTMLElement {
    const line = el("div", className, statusText());
    line.dataset.statusLine = "";
    if (note?.action) {
      line.classList.add("action");
      line.title = "Use Pocket Deck anyway";
      line.addEventListener("click", () => host.useAnyway());
    }
    return line;
  }

  /** What a dial does, for its control's tooltip. */
  function dialTitle(dial: DialView): string {
    return [dial.trigger.rotate && `‹ ›, scroll or drag sideways: ${dial.trigger.rotate}`, dial.trigger.push && `Click: ${dial.trigger.push}`].filter(Boolean).join(" · ");
  }

  /** ‹ and › to turn a dial a tick, holding to keep turning. */
  function steps(): [HTMLElement, HTMLElement] {
    const less = el("span", "step", "‹");
    less.dataset.step = "-1";
    const more = el("span", "step", "›");
    more.dataset.step = "1";
    return [less, more];
  }

  /** A dial's chip, named by what turning (else pressing) it does: ‹ › at the ends turn it (hold to keep turning) and
   * the middle presses it; scrolling or dragging sideways turns it too. */
  function dialChip(dial: DialView, index: number): HTMLElement {
    const name = dial.trigger.rotate ?? dial.trigger.push ?? dial.name ?? `Dial ${index + 1}`;
    const chip = el("button", "chip");
    chip.dataset.dial = String(index);
    chip.title = dialTitle(dial);
    const label = el("span", "name", name);
    if (canRotate(dial)) {
      const [less, more] = steps();
      chip.append(less, label, more);
    } else chip.append(label);
    return chip;
  }

  /**
   * The dials' quarters of the strip as the deck shows them: each present dial's canvas or its layout's items, and a
   * control as a chip is (scroll or drag sideways to turn it, ‹ › on hover, click to press it). Placed by the skin;
   * `draw` redraws them in place.
   */
  function dialQuarters(): { quarters: Map<number, HTMLElement>; draw(): void } {
    const quarters = new Map<number, HTMLElement>();
    const parts: Array<{ index: number; image: HTMLImageElement; feedback: FeedbackParts }> = [];
    (snapshot?.dials ?? []).forEach((dial, index) => {
      if (!dial.present) return;
      const quarter = el("div", "quarter");
      quarter.dataset.dial = String(index);
      quarter.title = dialTitle(dial);
      const image = el("img");
      image.alt = "";
      const feedback = feedbackParts();
      quarter.append(image, feedback.box);
      if (canRotate(dial)) quarter.append(...steps());
      quarters.set(index, quarter);
      parts.push({ index, image, feedback });
    });
    const draw = () => {
      for (const { index, image, feedback } of parts) {
        const dial = snapshot?.dials[index];
        const source = dial?.canvas ?? "";
        if (image.getAttribute("src") !== source) image.src = source;
        image.style.visibility = source ? "visible" : "hidden";
        renderFeedback(feedback, dial?.canvas ? undefined : dial?.feedback);
      }
    };
    draw();
    return { quarters, draw };
  }

  /** The dials as a row of chips. */
  function dialChips(className: string): HTMLElement {
    const row = el("div", className);
    (snapshot?.dials ?? []).forEach((dial, index) => {
      if (dial.present) row.append(dialChip(dial, index));
    });
    return row;
  }

  /** A gear for the menu (decks, skins, opacity, display); a dot on it when another deck has something waiting. */
  function menuButton(): HTMLElement {
    const button = el("button", "menu");
    button.title = "Decks, skins, opacity";
    const teeth = Array.from({ length: 8 }, (_, index) => `<rect x="7" y=".6" width="2" height="3.2" rx=".6" transform="rotate(${index * 45} 8 8)"/>`).join("");
    button.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><g fill="currentColor">${teeth}</g><circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/></svg>`;
    if (otherAttention()) button.append(el("span", "elsewhere"));
    button.addEventListener("click", () => host.menu());
    return button;
  }

  // ---- A. Island: one line at the notch with the key that matters most; opens into labelled cells.
  function island(): Built {
    const shell = el("div", "shell");
    const line = el("div", "line");
    const grid = el("div", "grid");
    const cells = Array.from({ length: 8 }, (_, index) => {
      const cell = tileFor(index, "cell");
      grid.append(cell);
      return cell;
    });
    const foot = el("div", "foot");
    shell.append(line, grid, foot);
    let drawDials: (() => void) | undefined;
    return {
      shell,
      anchor: "notch",
      radius: null,
      envelope: { width: 540, height: 320 },
      key(index) {
        fillCell(cells[index], shown(index));
      },
      refresh() {
        const top = ordered().find(({ shown }) => !shown.summary);
        const dots = el("span", "dots");
        // One dot per key, the deck's two rows apart (the stylesheet). Every key that needs you blinks, its summary
        // (Rex Deck's Inbox) too: only counting leaves summaries out, not to count twice.
        for (const { shown } of all()) {
          const dot = toned(el("i", shown.blank ? "blank" : ""), shown);
          if (!shown.blank && LOUD.includes(shown.tone)) dot.classList.add("blink");
          dots.append(dot);
        }
        const quiet = !top || QUIET.includes(top.shown.tone);
        // The glyph leads the name, unless it only repeats the state ("34%  X1C  34%").
        const lead = top && top.shown.glyph && top.shown.glyph !== top.shown.state ? `${top.shown.glyph}  ` : "";
        const headline = note ? el("span", "headline", note.text) : quiet ? el("span", "headline", profile()?.title ?? "") : toned(el("span", "headline", `${lead}${top.shown.title}`), top.shown);
        const state = el("span", "state", note ? "" : quiet ? "ALL CLEAR" : top.shown.state);
        line.replaceChildren(headline, state, dots);
        // The dials' strip as on the deck, beside the gear; opened, the Island is wide enough for it.
        const { quarters, draw } = dialQuarters();
        drawDials = draw;
        const strip = el("div", "lcdstrip");
        strip.append(...quarters.values());
        foot.replaceChildren(strip, menuButton());
        shell.style.setProperty("--open", `${Math.max(420, quarters.size * 112 + 58)}px`);
      },
      dials: () => drawDials?.()
    };
  }

  // ---- B. Dock: keys magnify upwards out of a fixed-height bar, like the macOS Dock. Each key's size follows the
  // pointer's distance from where the key rests (not from where it has moved to, which would chase itself); the
  // keys spread apart by the room the growing ones take, around the pointer, so the spot under it stays put; and
  // the glass bar stretches to the new ends.
  // Tiles big enough to label (56): they magnify less than the macOS Dock's, to about the same height (95).
  const DOCK = { tile: 56, gain: 0.7, reach: 146 };
  /** Arriving at the bar, the magnification grows from nothing over this long; leaving, the keys settle over the next. */
  const DOCK_EASE_IN_MS = 180;
  const DOCK_SETTLE_MS = 220;
  /** The pointer over the Dock, kept across rebuilds: plugins redraw keys while you point, and a rebuilt Dock must
   * stay magnified where it was instead of growing again from nothing. */
  const dockHover: { inside: boolean; pointer: number; gain: number; arrived: number; left: number; frame: number; redraw: ((pointer: number) => void) | null } =
    { inside: false, pointer: 0, gain: 0, arrived: 0, left: -Infinity, frame: 0, redraw: null };
  /** Arriving, the magnification grows frame by frame at the latest pointer, rather than by transitions that each
   * move would restart (at the bar's edge the first key is already well within reach, and would snap). */
  const growDock = () => {
    const t = Math.min(1, (performance.now() - dockHover.arrived) / DOCK_EASE_IN_MS);
    dockHover.gain = DOCK.gain * t * t * (3 - 2 * t);
    dockHover.redraw?.(dockHover.pointer);
    dockHover.frame = t < 1 ? requestAnimationFrame(growDock) : 0;
  };
  const leaveDock = () => {
    cancelAnimationFrame(dockHover.frame);
    Object.assign(dockHover, { inside: false, gain: 0, frame: 0, left: performance.now() });
  };
  function dock(): Built {
    const shell = el("div", "shell");
    const bar = el("div", "bar glass");
    const row = el("div", "row");
    const slots = all()
      .filter(({ shown }) => !shown.blank)
      .map(({ index }) => {
        const slot = el("div", "slot");
        const tile = tileFor(index);
        slot.append(tile);
        return { slot, tile, index };
      });
    // The line between the keys and the status also drags the Dock along the bottom of the screen.
    const sep = el("span", "sep");
    const status = el("div", "status");
    const bubble = el("div", "bubble");
    row.append(...slots.map(({ slot }) => slot), sep, status);
    shell.append(bar, row, bubble);

    const gain = () => dockHover.gain;
    /** The magnification's extra size at `x` (row coordinates) for a pointer at `pointer`: a tent `reach` wide. */
    const extra = (x: number, pointer: number) => gain() * Math.max(0, 1 - Math.abs(x - pointer) / DOCK.reach);
    /** The extra width the keys gain from the far left up to `x`: the tent's area, in closed form. */
    const area = (x: number, pointer: number) => {
      const reach = DOCK.reach;
      const t = x - (pointer - reach);
      if (t <= 0) return 0;
      if (t <= reach) return (gain() * t * t) / (2 * reach);
      if (t < 2 * reach) {
        const u = t - reach;
        return gain() * (reach / 2 + u - (u * u) / (2 * reach));
      }
      return gain() * reach;
    };
    let named: number | null = null;
    const magnify = (pointer: number) => {
      const first = slots[0]?.slot.offsetLeft ?? 0;
      const last = slots.length ? slots[slots.length - 1].slot.offsetLeft + DOCK.tile : first;
      // Where a point resting at x goes: pushed right by what the keys before it gained.
      const moved = (x: number) => (x <= first ? x : x + area(Math.min(x, last), pointer) - area(first, pointer));
      const shift = pointer - moved(pointer);
      for (const { slot, tile } of slots) {
        const centre = slot.offsetLeft + DOCK.tile / 2;
        tile.style.transform = `translateX(${moved(centre) + shift - centre}px) scale(${1 + extra(centre, pointer)})`;
      }
      const end = moved(last) + shift - last;
      sep.style.transform = status.style.transform = `translateX(${end}px)`;
      bar.style.left = `${Math.min(0, shift)}px`;
      bar.style.right = `${-Math.max(0, end)}px`;
      // The bubble names the key nearest the pointer, over where that key now is, inside the window.
      const nearest = slots.reduce<{ index: number; centre: number; distance: number } | null>((best, { slot, index }) => {
        const centre = slot.offsetLeft + DOCK.tile / 2;
        const distance = Math.abs(centre - pointer);
        return !best || distance < best.distance ? { index, centre: moved(centre) + shift, distance } : best;
      }, null);
      if (!nearest || pointer > last + 6) {
        named = null;
        bubble.classList.remove("on");
        return;
      }
      if (named !== nearest.index) {
        named = nearest.index;
        const key = shown(named);
        toned(bubble, key);
        bubble.replaceChildren(el("b", "", key.title), [key.state, key.detail].filter(Boolean).map((part) => ` · ${part}`).join(""));
      }
      const rowBox = row.getBoundingClientRect();
      const room = root.getBoundingClientRect();
      const half = bubble.offsetWidth / 2;
      const centre = Math.min(Math.max(rowBox.left + nearest.centre, room.left + half + 6), room.right - half - 6);
      bubble.style.left = `${centre - shell.getBoundingClientRect().left}px`;
      bubble.classList.add("on");
    };
    dockHover.redraw = magnify;
    // Then the keys follow the pointer directly; leaving, a transition settles them, and coming back mid-way grows
    // from about where they are. On the separator or the dials' strip they rest: the Dock magnifies keys only.
    const onKeys = (event: PointerEvent) => !document.elementFromPoint(event.clientX, event.clientY)?.closest(".sep, .status");
    const arrive = (event: PointerEvent) => {
      dockHover.pointer = event.clientX - row.getBoundingClientRect().left;
      if (dockHover.inside) {
        // Rebuilt under the pointer: carry on as before.
        magnify(dockHover.pointer);
        return;
      }
      const now = performance.now();
      dockHover.inside = true;
      shell.classList.remove("settling");
      dockHover.arrived = now - Math.max(0, 1 - (now - dockHover.left) / DOCK_SETTLE_MS) * DOCK_EASE_IN_MS;
      cancelAnimationFrame(dockHover.frame);
      growDock();
    };
    const settle = () => {
      leaveDock();
      shell.classList.add("settling");
      for (const { tile } of slots) tile.style.transform = "";
      sep.style.transform = status.style.transform = "";
      bar.style.left = bar.style.right = "";
      named = null;
      bubble.classList.remove("on");
    };
    shell.addEventListener("pointerenter", (event) => {
      if (onKeys(event)) arrive(event);
    });
    shell.addEventListener("pointermove", (event) => {
      if (!onKeys(event)) {
        if (dockHover.inside) settle();
        return;
      }
      if (!dockHover.inside) {
        arrive(event);
        return;
      }
      dockHover.pointer = event.clientX - row.getBoundingClientRect().left;
      magnify(dockHover.pointer);
    });
    shell.addEventListener("pointerleave", () => {
      if (dockHover.inside) settle();
    });
    // Built while the pointer is on the Dock: magnified where it is, once in the page and before it's painted.
    if (dockHover.inside) queueMicrotask(() => shell.isConnected && magnify(dockHover.pointer));
    // The dials as on the deck; while resting, the note instead. The gear shows on hover.
    let drawDials: (() => void) | undefined;
    return {
      shell,
      anchor: "bottom",
      radius: () => 18,
      glass: bar,
      envelope: { width: 0, height: 0 },
      key(index) {
        const slot = slots.find((candidate) => candidate.index === index);
        if (slot) fillTile(slot.tile, shown(index), { faces: true, labels: true });
      },
      refresh() {
        if (note) {
          drawDials = undefined;
          status.replaceChildren(statusLine("line"), menuButton());
          return;
        }
        const { quarters, draw } = dialQuarters();
        drawDials = draw;
        const strip = el("div", "lcdstrip");
        strip.append(...quarters.values());
        status.replaceChildren(strip, menuButton());
      },
      dials: () => drawDials?.(),
      extraHit: () => [rectOf(bar), ...slots.map(({ tile }) => rectOf(tile))],
      drag: () => [sep]
    };
  }

  // ---- C. Rail: the deck turned on its side at the screen's edge. Each row is one of the deck's columns: its top key,
  // its bottom key and its dial's quarter of the strip. Pointing at a key names it in full, beside the Rail.
  function rail(): Built {
    const shell = el("div", "shell glass");
    const head = el("div", "head");
    const grip = el("span", "grip");
    const count = el("span", "count");
    const grid = el("div", "grid");
    const tiles = Array.from({ length: 8 }, (_, index) => tileFor(index));
    const dialCells = Array.from({ length: 4 }, () => el("div", "dialcell"));
    for (let column = 0; column < 4; column += 1) grid.append(tiles[column], tiles[column + 4], dialCells[column]);
    const bubble = el("div", "bubble");
    shell.append(head, grid, bubble);
    // The key under the pointer, named in full beside the Rail, level with the key.
    grid.addEventListener("pointerover", (event) => {
      const tile = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-key]") : null;
      const key = tile ? shown(Number(tile.dataset.key)) : undefined;
      if (!tile || !key || key.blank) {
        bubble.classList.remove("on");
        return;
      }
      toned(bubble, key);
      bubble.replaceChildren(el("b", "", key.title), [key.state, key.detail].filter(Boolean).map((part) => ` · ${part}`).join(""));
      bubble.style.top = `${tile.offsetTop + tile.offsetHeight / 2}px`;
      bubble.classList.add("on");
    });
    grid.addEventListener("pointerleave", () => bubble.classList.remove("on"));
    let drawDials: (() => void) | undefined;
    return {
      shell,
      anchor: "right",
      radius: () => 16,
      envelope: { width: 0, height: 0 },
      key(index) {
        fillTile(tiles[index], shown(index), { faces: true, labels: true });
      },
      refresh() {
        const need = waiting();
        count.textContent = need ? `${need} NEED YOU` : "ALL CLEAR";
        // While resting, the note takes the count's place.
        head.replaceChildren(grip, note ? statusLine("count") : count, menuButton());
        const { quarters, draw } = dialQuarters();
        drawDials = draw;
        dialCells.forEach((cell, index) => {
          const quarter = quarters.get(index);
          if (quarter) cell.replaceChildren(quarter);
          else cell.replaceChildren();
          cell.classList.toggle("absent", !quarter);
        });
      },
      dials: () => drawDials?.(),
      drag: () => [grip]
    };
  }

  // ---- D. Pills: what needs you, as words; every other key a dot that spells itself out when you point.
  function pills(): Built {
    const shell = el("div", "shell glass");
    // The line under the menu bar: the deck's keys in its two rows, the ones that need you by name and blinking.
    const row = el("div", "row");
    // Drags them along the menu bar; at the end nearer the screen's edge.
    const grip = el("span", "grip");
    grip.title = "Drag along the menu bar";
    // Pointing at them opens the deck under them: its keys as cells, its dials' strip, the gear.
    const panel = el("div", "opened");
    const grid = el("div", "grid");
    const cells = Array.from({ length: 8 }, (_, index) => {
      const cell = tileFor(index, "cell");
      grid.append(cell);
      return cell;
    });
    const foot = el("div", "foot");
    panel.append(grid, foot);
    shell.append(row, panel);
    let drawDials: (() => void) | undefined;
    const line = () => {
      if (note) {
        row.replaceChildren(grip, el("span", `pill note${note.action ? " action" : ""}`, note.text));
        if (note.action) row.lastElementChild?.addEventListener("click", () => host.useAnyway());
        return;
      }
      row.replaceChildren(
        grip,
        ...all().map(({ index, shown }) => {
          const item = tileFor(index, loud(shown) ? "pill" : shown.blank ? "dot blank" : "dot");
          toned(item, shown);
          if (loud(shown)) item.append(el("span", "glyph", shown.glyph), shown.title);
          // Every key that needs you blinks, its summary too (Rex Deck's Inbox), as the Island's dots do.
          if (!shown.blank && LOUD.includes(shown.tone)) item.classList.add("blink");
          // The deck's first row, then its second.
          if (index === 3) item.classList.add("rowend");
          item.title = [shown.title, shown.state, shown.detail].filter(Boolean).join(" · ");
          return item;
        })
      );
    };
    return {
      shell,
      anchor: "top",
      // A pill while it's a line; a panel's corners once open.
      radius: (box) => Math.min(box.height / 2, 16),
      envelope: { width: 980, height: 320 },
      key(index) {
        fillCell(cells[index], shown(index));
        line();
      },
      refresh() {
        line();
        const { quarters, draw } = dialQuarters();
        drawDials = draw;
        const strip = el("div", "lcdstrip");
        strip.append(...quarters.values());
        foot.replaceChildren(strip, menuButton());
      },
      dials: () => drawDials?.(),
      drag: () => [grip]
    };
  }

  // ---- E. Halo: eight arcs; the middle counts what needs you. The arc you point at is redrawn on top.
  const SVG = "http://www.w3.org/2000/svg";
  // The Halo's geometry, in its 140 × 140 drawing: the keys' arcs, and outside them the dials' ring.
  const HALO = { size: 140, keys: 46, dials: 62 };
  function halo(): Built {
    const shell = el("div", "shell glass");
    const c = HALO.size / 2;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${HALO.size} ${HALO.size}`);
    svg.setAttribute("width", String(HALO.size));
    svg.setAttribute("height", String(HALO.size));
    const path = (className: string) => {
      const node = document.createElementNS(SVG, "path");
      node.setAttribute("class", className);
      return node;
    };
    /** The arc of a circle of radius `r` from angle `a0` to `a1` (radians, clockwise from three o'clock; under half a turn). */
    const arcD = (r: number, a0: number, a1: number) =>
      `M ${c + r * Math.cos(a0)} ${c + r * Math.sin(a0)} A ${r} ${r} 0 0 1 ${c + r * Math.cos(a1)} ${c + r * Math.sin(a1)}`;
    /** Where part `index` of `count` starts and ends, from twelve o'clock, with a gap between parts. */
    const span = (index: number, count: number, gap: number): [number, number] => [
      (index / count) * 2 * Math.PI - Math.PI / 2 + gap / 2,
      ((index + 1) / count) * 2 * Math.PI - Math.PI / 2 - gap / 2
    ];
    const label = el("div", "label");
    // A dial's quarter of the strip as the deck shows it, over the Halo while you point at its segment.
    const lcd = el("div", "lcdpop");
    let quarters = new Map<number, HTMLElement>();
    let drawDials: (() => void) | undefined;
    let pointed: number | undefined;
    const core = el("div", "core");
    const lift = path("lift");
    // What a key's arc is, named over the Halo while you point at it.
    const name = (node: Element, text: () => [Shown, string, string]) => {
      node.addEventListener("pointerenter", () => {
        const [tone, title, rest] = text();
        toned(label, tone);
        label.replaceChildren(el("b", "", title), rest ? ` · ${rest}` : "");
      });
      node.addEventListener("pointerleave", () => label.replaceChildren());
    };
    /** Shows dial `index`'s quarter over the Halo, or hides it (undefined). */
    const showDial = (index: number | undefined) => {
      pointed = index;
      const quarter = index === undefined ? undefined : quarters.get(index);
      if (quarter) lcd.replaceChildren(quarter);
      lcd.classList.toggle("on", quarter !== undefined);
    };
    const keys = Array.from({ length: 8 }, (_, index) => {
      // Square ends and a gap between arcs: neighbours of the same colour stay apart.
      const [a0, a1] = span(index, 8, 0.1);
      const arc = path("arc");
      arc.setAttribute("d", arcD(HALO.keys, a0, a1));
      arc.dataset.key = String(index);
      // A print's progress fills its arc over a dim track.
      const fill = path("fill");
      name(arc, () => {
        const key = shown(index);
        return [key, key.title, [key.state, key.detail].filter(Boolean).join(" · ")];
      });
      arc.addEventListener("pointerenter", () => {
        const key = shown(index);
        // Already lifted (WebKit and the app's pointer both enter it): the lift isn't started again.
        if (key.blank || (lift.classList.contains("on") && lift.dataset.key === String(index))) return;
        lift.dataset.key = String(index);
        lift.setAttribute("d", arc.getAttribute("d") ?? "");
        toned(lift, key);
        lift.style.strokeWidth = "11px";
        lift.getBoundingClientRect();
        lift.classList.add("on");
        lift.style.strokeWidth = "16px";
      });
      arc.addEventListener("pointerleave", () => lift.classList.remove("on"));
      svg.append(arc, fill);
      return { arc, fill, a0, a1 };
    });
    const dialArcs = Array.from({ length: 4 }, (_, index) => {
      const [a0, a1] = span(index, 4, 0.14);
      const segment = path("dialarc");
      segment.setAttribute("d", arcD(HALO.dials, a0, a1));
      segment.addEventListener("pointerenter", () => showDial(index));
      segment.addEventListener("pointerleave", () => showDial(undefined));
      svg.append(segment);
      return segment;
    });
    svg.append(lift);
    shell.append(svg, core, label, lcd);
    return {
      shell,
      anchor: "free",
      radius: (box) => box.width / 2,
      envelope: { width: 280, height: 260 },
      key(index) {
        const key = shown(index);
        const { arc, fill, a0, a1 } = keys[index];
        toned(arc, key);
        toned(fill, key);
        arc.classList.toggle("blank", key.blank === true);
        // Every key that needs you blinks, its summary too (Rex Deck's Inbox), as the Island's dots do.
        arc.classList.toggle("blink", !key.blank && LOUD.includes(key.tone));
        const progress = key.icon?.kind === "progress" ? key.icon.value : undefined;
        arc.classList.toggle("track", progress !== undefined);
        if (progress) fill.setAttribute("d", arcD(HALO.keys, a0, a0 + (a1 - a0) * progress));
        else fill.removeAttribute("d");
      },
      refresh() {
        // The centre: the key that most needs you, by name and state, as the Island's line; else the count.
        const top = ordered().find(({ shown }) => !shown.summary);
        const quiet = !top || QUIET.includes(top.shown.tone);
        if (note) core.replaceChildren(el("b", "count", "…"));
        else if (quiet) core.replaceChildren(toned(el("b", "count", String(waiting())), { tone: "done" }), el("span", "", "CLEAR"));
        else core.replaceChildren(toned(el("b", "name", top.shown.title), top.shown), el("span", "", top.shown.state));
        core.title = note?.text ?? profile()?.title ?? "";
        dialArcs.forEach((segment, index) => {
          const dial = snapshot?.dials[index];
          // A dial the deck uses turns and presses like the other skins' (the shared handlers take `data-dial`).
          if (dial?.present) segment.dataset.dial = String(index);
          else delete segment.dataset.dial;
          segment.classList.toggle("absent", !dial?.present);
        });
        ({ quarters, draw: drawDials } = dialQuarters());
        // The quarter shown is redrawn: show the new one in its place.
        showDial(pointed);
        shell.querySelector(".menu")?.remove();
        shell.append(menuButton());
      },
      dials: () => drawDials?.(),
      drag: () => [core]
    };
  }

  // ---- F. Mini: the deck's eight keys as legible tiles, the size of a widget.
  function mini(): Built {
    const shell = el("div", "shell glass");
    const grid = el("div", "grid");
    const cells = Array.from({ length: 8 }, (_, index) => {
      const cell = tileFor(index, "cell");
      grid.append(cell);
      return cell;
    });
    const foot = el("div", "foot");
    shell.append(grid, foot);
    return {
      shell,
      anchor: "free",
      radius: () => 16,
      envelope: { width: 0, height: 0 },
      key(index) {
        const key = shown(index);
        const cell = cells[index];
        toned(cell, key);
        cell.classList.toggle("blank", key.blank === true);
        const big = el("span", "big");
        big.append(mark(key));
        cell.replaceChildren(el("span", "tag", key.tag), big, el("span", "title", key.title));
        cell.title = [key.title, key.state, key.detail].filter(Boolean).join(" · ");
      },
      refresh() {
        const top = el("div", "top");
        top.append(deckName(), statusLine("status"));
        foot.replaceChildren(top, dialChips("chips"));
      },
      // The status line drags the Mini, except while it offers "use anyway".
      drag: () => [...foot.querySelectorAll(".status:not(.action)")]
    };
  }

  const BUILDERS: Record<Exclude<Skin, "deck">, () => Built> = { island, dock, rail, pills, halo, mini };

  /** Room around the shell for its shadow and hover states, for skins measured from their content. */
  function measureEnvelope(current: Built): void {
    if (current.envelope.width && current.envelope.height) return;
    const box = current.shell.getBoundingClientRect();
    if (skin === "dock") current.envelope = { width: Math.ceil(box.width) + 260, height: 200 };
    // The Rail's bubble opens to its left, up to 240 wide.
    else if (skin === "rail") current.envelope = { width: Math.ceil(box.width) + 272, height: Math.ceil(box.height) + 64 };
    else current.envelope = { width: Math.ceil(box.width) + 40, height: Math.ceil(box.height) + 40 };
  }

  function build(): void {
    if (!skin) return;
    built = BUILDERS[skin]();
    root.dataset.skin = skin;
    alignRoot();
    // Room to lay out in before measuring: an absolutely placed shell shrinks to what its container leaves it.
    root.style.width = "1600px";
    root.style.height = "1000px";
    root.replaceChildren(built.shell);
    for (let index = 0; index < 8; index += 1) built.key(index);
    built.refresh();
    namesDrawn = dialNames();
    statusDrawn = statusText();
    measureEnvelope(built);
    root.style.width = `${built.envelope.width}px`;
    root.style.height = `${built.envelope.height}px`;
    lastLayout = "";
    // A rebuilt skin under the pointer is hovered at once, as WebKit's own hover would be.
    if (pointer) hoverAt(pointer.x, pointer.y);
    report();
  }

  /** Tells the app the window, glass and clickable areas; only when they changed. */
  function report(): void {
    if (!built || !skin) return;
    const glassNode = built.glass ?? built.shell;
    const box = glassNode.getBoundingClientRect();
    const glass = built.radius ? { ...rectOf(glassNode), radius: built.radius(box) } : null;
    const layout: SkinLayout = { skin, anchor: built.anchor, width: built.envelope.width, height: built.envelope.height, glass, hit: [rectOf(built.shell), ...(built.extraHit?.() ?? [])] };
    const text = JSON.stringify(layout);
    if (text !== lastLayout) host.layout(layout);
    lastLayout = text;
    const drag = (built.drag?.() ?? []).map(rectOf).filter((rect) => rect.width > 0 && rect.height > 0);
    const dragText = JSON.stringify(drag);
    if (dragText !== lastDrag) host.dragRegions(drag);
    lastDrag = dragText;
  }

  // While the pointer is on the skin, and a moment after, report every frame: hover states animate its outline.
  let frames = 0;
  let until = 0;
  function follow(): void {
    until = performance.now() + 600;
    if (frames) return;
    const tick = () => {
      report();
      frames = performance.now() < until ? requestAnimationFrame(tick) : 0;
    };
    frames = requestAnimationFrame(tick);
  }
  root.addEventListener("pointermove", follow);
  root.addEventListener("pointerenter", follow);
  root.addEventListener("pointerleave", follow);
  root.addEventListener("transitionrun", follow);

  // ---- Input: keys press and hold like the deck's. A dial chip's ‹ › turn it a tick, repeating while held; the rest
  // of the chip turns on scroll or a sideways drag and presses on a click; a press that doesn't move within
  // PRESS_DELAY_MS is held, as a dial is.
  const PRESS_DELAY_MS = 180;
  const held = new Map<number, Element>();
  let turning: { chip: HTMLElement; index: number; start: number; anchor: number; moved: boolean; pressed: boolean; timer: number } | null = null;
  let stepping: { step: HTMLElement; timer: number } | null = null;
  root.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const chip = event.target.closest<HTMLElement>("[data-dial]");
    if (chip) {
      const index = Number(chip.dataset.dial);
      const step = event.target.closest<HTMLElement>("[data-step]");
      if (step) {
        const ticks = Number(step.dataset.step);
        const repeat = { step, timer: 0 };
        const again = () => {
          host.turn(index, ticks);
          repeat.timer = window.setTimeout(again, REPEAT_MS);
        };
        step.classList.add("down");
        host.turn(index, ticks);
        repeat.timer = window.setTimeout(again, REPEAT_DELAY_MS);
        stepping = repeat;
        return;
      }
      const gesture = { chip, index, start: event.clientX, anchor: event.clientX, moved: false, pressed: false, timer: 0 };
      gesture.timer = window.setTimeout(() => {
        if (gesture.moved) return;
        gesture.pressed = true;
        chip.classList.add("down");
        host.dialDown(index);
      }, PRESS_DELAY_MS);
      turning = gesture;
      return;
    }
    const key = event.target.closest("[data-key]");
    if (!key || key.classList.contains("blank")) return;
    const index = Number(key.getAttribute("data-key"));
    key.classList.add("down");
    held.set(index, key);
    host.keyDown(index);
  });
  // Moves and releases are followed on the window, without capturing the pointer: the chip or key a press began on
  // may be redrawn (and so leave the page) before the pointer lets go, and a captured release would go with it.
  // With one pointer, any release ends whatever it was pressing, wherever it lets go.
  window.addEventListener("pointermove", (event) => {
    if (!turning || turning.pressed) return;
    if (!turning.moved && Math.abs(event.clientX - turning.start) < DRAG_START_PX) return;
    turning.moved = true;
    clearTimeout(turning.timer);
    const ticks = Math.trunc((event.clientX - turning.anchor) / DRAG_TICK_PX);
    if (!ticks) return;
    turning.anchor += ticks * DRAG_TICK_PX;
    host.turn(turning.index, ticks);
  });
  const release = (event: PointerEvent) => {
    if (stepping) {
      clearTimeout(stepping.timer);
      stepping.step.classList.remove("down");
      stepping = null;
    }
    if (turning) {
      const gesture = turning;
      turning = null;
      clearTimeout(gesture.timer);
      gesture.chip.classList.remove("down");
      // A quick click presses and lets go; a held press lets go; a drag has already turned.
      if (!gesture.moved && !gesture.pressed && event.type === "pointerup") host.dialDown(gesture.index);
      if (gesture.pressed || (!gesture.moved && event.type === "pointerup")) host.dialUp(gesture.index);
    }
    for (const [index, key] of held) {
      key.classList.remove("down");
      host.keyUp(index);
    }
    held.clear();
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  root.addEventListener("wheel", (event) => {
    const dial = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-dial]") : null;
    if (dial) host.wheel(Number(dial.dataset.dial), event);
  }, { passive: false });
  root.addEventListener("pointerover", (event) => {
    const dial = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-dial]") : null;
    host.hoverDial(dial ? Number(dial.dataset.dial) : null);
  });
  root.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    host.menu();
  });

  // ---- Hover, from the app. WebKit follows the pointer only in the key window, so while you work in another app
  // nothing on a skin would answer the pointer (the Island wouldn't open). The app, which tracks the pointer anyway,
  // tells the page where it is while a skin shows, and the page hovers itself: a `hover` class on everything under
  // the pointer (the stylesheet takes it as :hover), and the pointer events the skins listen to. When WebKit follows
  // the pointer too, both say the same: the handlers take a second enter or move at the same place as no change.
  let pointer: { x: number; y: number } | null = null;
  let hovered: Element[] = [];

  function hoverAt(x: number, y: number): void {
    const target = document.elementFromPoint(x, y);
    const chain: Element[] = [];
    for (let node = target; node && root.contains(node); node = node.parentElement) chain.push(node);
    hover(chain, x, y);
  }

  /** Moves the hover to `chain` (the element under the pointer, then its ancestors up to the skins' root). */
  function hover(chain: Element[], x: number, y: number): void {
    const init = { clientX: x, clientY: y, pointerType: "mouse", isPrimary: true };
    const target = chain[0];
    const previous = hovered[0];
    // A node a rebuild took out of the page just drops out: the skin that replaced it carries on (the Dock).
    const left = hovered.filter((node) => !chain.includes(node) && node.isConnected);
    const entered = chain.filter((node) => !hovered.includes(node)).reverse();
    if (previous?.isConnected && previous !== target) previous.dispatchEvent(new PointerEvent("pointerout", { ...init, bubbles: true }));
    for (const node of left) {
      node.classList.remove("hover");
      node.dispatchEvent(new PointerEvent("pointerleave", init));
    }
    if (target && target !== previous) target.dispatchEvent(new PointerEvent("pointerover", { ...init, bubbles: true }));
    for (const node of entered) {
      node.classList.add("hover");
      node.dispatchEvent(new PointerEvent("pointerenter", init));
    }
    target?.dispatchEvent(new PointerEvent("pointermove", { ...init, bubbles: true }));
    hovered = chain;
  }

  function alignRoot(): void {
    const side = host.align();
    if (side) root.dataset.align = side;
    else delete root.dataset.align;
    const end = host.valign();
    if (end) root.dataset.valign = end;
    else delete root.dataset.valign;
  }

  return {
    /**
     * Where the app sees the pointer (window points, which are the skins' CSS pixels), or null once it has left
     * the window.
     */
    pointer(x: number | null, y = 0): void {
      pointer = x === null ? null : { x, y };
      if (pointer) hoverAt(pointer.x, pointer.y);
      else hover([], 0, 0);
    },
    /** The app turned the current skin round (`host.align`, `host.valign`): pinned to its window's other side or end. */
    realign(): void {
      if (!built) return;
      alignRoot();
      report();
    },
    /** Shows `next` (or nothing, for the deck), drawn from the snapshot; rebuilt when the deck changes. */
    show(next: Skin, nextSnapshot: Snapshot | null, nextNote: Note | null): void {
      const target = next === "deck" ? null : next;
      root.hidden = target === null;
      snapshot = nextSnapshot;
      note = nextNote;
      skin = target;
      if (target !== "dock") leaveDock();
      glances.length = 0;
      for (let index = 0; index < 8; index += 1) glances.push(JSON.stringify(shown(index)));
      if (target) build();
      else {
        built = null;
        root.replaceChildren();
      }
    },
    /** A key changed: redrawn only when what it means did. */
    keyChanged(index: number): void {
      if (!built) return;
      const text = JSON.stringify(shown(index));
      if (glances[index] === text) return;
      const appeared = JSON.stringify(shownOf(undefined, index)) === glances[index];
      glances[index] = text;
      // A key appearing or disappearing changes the Dock's and the Rail's rows.
      if (appeared || shown(index).blank) build();
      else {
        built.key(index);
        built.refresh();
        report();
      }
    },
    /** A dial changed: only the status line and the dials' names matter here. */
    dialChanged(): void {
      if (!built) return;
      built.dials?.();
      if (dialNames() !== namesDrawn) {
        namesDrawn = dialNames();
        statusDrawn = statusText();
        built.refresh();
        report();
        return;
      }
      const text = statusText();
      if (text === statusDrawn) return;
      statusDrawn = text;
      // Only the words changed: rewritten in place, so a chip being pressed or dragged isn't replaced under the pointer.
      for (const line of root.querySelectorAll("[data-status-line]")) line.textContent = text;
      report();
    },
    flash(index: number, kind: "alert" | "ok"): void {
      for (const node of root.querySelectorAll(`[data-key="${index}"]`)) {
        node.classList.add(`flash-${kind}`);
        setTimeout(() => node.classList.remove(`flash-${kind}`), 1000);
      }
    }
  };
}
