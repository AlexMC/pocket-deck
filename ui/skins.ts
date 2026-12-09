// Skins: small panels that draw each key from what it means (its glance) instead of its picture.
// The app gives each skin its own window (an envelope with room for its hover states), places it by its anchor,
// puts native glass behind its shell and lets clicks through everywhere else; this module draws the skin and
// tells the app where the shell, its glass and its clickable parts are.

import type { DialView, Glance, GlanceIcon, KeyTitle, KeyView, Snapshot, Tone } from "../host/messages.ts";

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
export type Anchor = "notch" | "bottom" | "right" | "topRight" | "free";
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
};

/** What the panel shows instead of the deck: resting, connecting, unreachable. `action` offers "use anyway". */
export type Note = { text: string; action: boolean };

/** What a key shows: its glance, or, for a key no glance describes, its `face` (and its picture, for small marks). */
type Shown = Glance & { picture?: string; face?: KeyView; blank?: boolean };

const URGENCY: readonly Tone[] = ["blocked", "error", "done", "working", "actions", "info", "idle", "off", "empty"];
const LOUD: readonly Tone[] = ["blocked", "error", "done"];
const QUIET: readonly Tone[] = ["idle", "empty", "off", "info", "actions"];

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

/** A key as a coloured tile with its mark; with `faces`, a key no glance describes shows its face instead. */
function fillTile(tile: HTMLElement, shown: Shown, faces = false): void {
  toned(tile, shown);
  tile.classList.toggle("blank", shown.blank === true);
  const face = faces ? shown.face : undefined;
  tile.classList.toggle("has-face", face !== undefined);
  tile.replaceChildren(face ? faceOf(face) : mark(shown));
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
   * Stream Deck's layouts; for a plugin's own layout, its text items in order, leaving out the title (often a
   * label or a date: World Clock's line is "11:24 AM Los Angeles"), or just the title when it's all there is.
   */
  function dialLine(dial: DialView): string {
    if (dial.glance?.line) return dial.glance.line;
    const title = dial.feedback?.title;
    const own = dial.feedback?.items;
    if (!own) return [title, dial.feedback?.value].filter(Boolean).join(" ");
    const texts = own.filter((item) => item.type === "text" && item.key !== "title" && !item.hidden && item.value !== undefined && item.value !== "");
    return texts.map((item) => String(item.value)).join(" ") || (title ?? "");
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

  /** The dials, named by what turning (else pressing) them does: ‹ › at the ends turn them (hold to keep turning) and
   * the middle presses them; scrolling or dragging sideways turns them too. */
  function dialChips(className: string): HTMLElement {
    const row = el("div", className);
    (snapshot?.dials ?? []).forEach((dial: DialView, index) => {
      if (!dial.present) return;
      const name = dial.trigger.rotate ?? dial.trigger.push ?? dial.name ?? `Dial ${index + 1}`;
      const chip = el("button", "chip");
      chip.dataset.dial = String(index);
      chip.title = [dial.trigger.rotate && `‹ ›, scroll or drag sideways: ${dial.trigger.rotate}`, dial.trigger.push && `Click: ${dial.trigger.push}`].filter(Boolean).join(" · ");
      const label = el("span", "name", name);
      if (canRotate(dial)) {
        const less = el("span", "step", "‹");
        less.dataset.step = "-1";
        const more = el("span", "step", "›");
        more.dataset.step = "1";
        chip.append(less, label, more);
      } else chip.append(label);
      row.append(chip);
    });
    return row;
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
    return {
      shell,
      anchor: "notch",
      radius: null,
      envelope: { width: 540, height: 280 },
      key(index) {
        const key = shown(index);
        const cell = cells[index];
        toned(cell, key);
        cell.classList.toggle("blank", key.blank === true);
        cell.classList.toggle("has-icon", Boolean(key.icon || key.picture));
        // A picture is a key's content when no glance describes it: it gets the cell's height.
        cell.classList.toggle("has-picture", Boolean(key.picture && !key.icon));
        cell.replaceChildren(el("span", "tag", key.tag), el("span", "title", key.title), el("span", "state", key.state));
        if (key.icon || key.picture) cell.append(mark(key));
      },
      refresh() {
        const top = ordered().find(({ shown }) => !shown.summary);
        const dots = el("span", "dots");
        for (const { shown } of all()) dots.append(toned(el("i", shown.blank ? "blank" : ""), shown));
        const quiet = !top || QUIET.includes(top.shown.tone);
        // The glyph leads the name, unless it only repeats the state ("34%  X1C  34%").
        const lead = top && top.shown.glyph && top.shown.glyph !== top.shown.state ? `${top.shown.glyph}  ` : "";
        const headline = note ? el("span", "headline", note.text) : quiet ? el("span", "headline", profile()?.title ?? "") : toned(el("span", "headline", `${lead}${top.shown.title}`), top.shown);
        const state = el("span", "state", note ? "" : quiet ? "ALL CLEAR" : top.shown.state);
        line.replaceChildren(headline, state, dots);
        foot.replaceChildren(deckName(), statusLine("status"), dialChips("chips"));
      }
    };
  }

  // ---- B. Dock: keys magnify upwards out of a fixed-height bar, like the macOS Dock. Each key's size follows the
  // pointer's distance from where the key rests (not from where it has moved to, which would chase itself); the
  // keys spread apart by the room the growing ones take, around the pointer, so the spot under it stays put; and
  // the glass bar stretches to the new ends.
  const DOCK = { tile: 42, gain: 1.25, reach: 110 };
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
    // from about where they are.
    shell.addEventListener("pointerenter", (event) => {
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
    });
    shell.addEventListener("pointermove", (event) => {
      dockHover.pointer = event.clientX - row.getBoundingClientRect().left;
      magnify(dockHover.pointer);
    });
    shell.addEventListener("pointerleave", () => {
      leaveDock();
      shell.classList.add("settling");
      for (const { tile } of slots) tile.style.transform = "";
      sep.style.transform = status.style.transform = "";
      bar.style.left = bar.style.right = "";
      named = null;
      bubble.classList.remove("on");
    });
    // Built while the pointer is on the Dock: magnified where it is, once in the page and before it's painted.
    if (dockHover.inside) queueMicrotask(() => shell.isConnected && magnify(dockHover.pointer));
    return {
      shell,
      anchor: "bottom",
      radius: () => 18,
      glass: bar,
      envelope: { width: 0, height: 0 },
      key(index) {
        const slot = slots.find((candidate) => candidate.index === index);
        if (slot) fillTile(slot.tile, shown(index), true);
      },
      refresh() {
        status.replaceChildren(deckName(), statusLine("line"), dialChips("chips"));
      },
      extraHit: () => [rectOf(bar), ...slots.map(({ tile }) => rectOf(tile))]
    };
  }

  // ---- C. Rail: a list on the screen's edge; every key a readable line that opens its detail.
  function rail(): Built {
    const shell = el("div", "shell glass");
    const head = el("div", "head");
    const grip = el("span", "grip");
    const count = el("span", "count");
    const rows = all()
      .filter(({ shown }) => !shown.blank)
      .map(({ index }) => {
        const row = el("div", "row");
        row.dataset.key = String(index);
        const tile = el("div", "tile");
        const title = el("span", "title");
        const state = el("span", "state");
        const detail = el("span", "detail");
        const detailText = el("span");
        detail.append(detailText);
        row.append(tile, title, state, detail);
        return { index, row, tile, title, state, detailText };
      });
    const foot = el("div", "foot");
    shell.append(head, ...rows.map(({ row }) => row), foot);
    return {
      shell,
      anchor: "right",
      radius: () => 16,
      envelope: { width: 0, height: 0 },
      key(index) {
        const parts = rows.find((candidate) => candidate.index === index);
        if (!parts) return;
        const key = shown(index);
        toned(parts.row, key);
        fillTile(parts.tile, key);
        parts.title.textContent = key.title;
        parts.state.textContent = key.state;
        parts.detailText.textContent = key.detail ?? "";
      },
      refresh() {
        const need = waiting();
        count.textContent = note ? "" : need ? `${need} NEED YOU` : "ALL CLEAR";
        head.replaceChildren(deckName(), grip, count);
        foot.replaceChildren(statusLine("status"), dialChips("chips"));
      },
      drag: () => [grip]
    };
  }

  // ---- D. Pills: what needs you, as words; every other key a dot that spells itself out when you point.
  function pills(): Built {
    const shell = el("div", "shell glass");
    return {
      shell,
      anchor: "topRight",
      radius: (box) => box.height / 2,
      envelope: { width: 980, height: 52 },
      key() {
        this.refresh();
      },
      refresh() {
        if (note) {
          shell.replaceChildren(el("span", `pill note${note.action ? " action" : ""}`, note.text));
          if (note.action) shell.firstElementChild?.addEventListener("click", () => host.useAnyway());
          return;
        }
        shell.replaceChildren(
          ...ordered().map(({ index, shown }) => {
            const item = tileFor(index, loud(shown) ? "pill" : "dot");
            toned(item, shown);
            if (loud(shown)) item.append(el("span", "glyph", shown.glyph), shown.title);
            else item.append(el("span", "name", shown.title));
            item.title = [shown.title, shown.state, shown.detail].filter(Boolean).join(" · ");
            return item;
          })
        );
      }
    };
  }

  // ---- E. Halo: eight arcs; the middle counts what needs you. The arc you point at is redrawn on top.
  const SVG = "http://www.w3.org/2000/svg";
  function halo(): Built {
    const shell = el("div", "shell glass");
    const size = 96;
    const r = 40;
    const c = size / 2;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    const label = el("div", "label");
    const core = el("div", "core");
    const lift = document.createElementNS(SVG, "path");
    lift.setAttribute("class", "lift");
    const arcs = Array.from({ length: 8 }, (_, index) => {
      const gap = 0.12;
      const a0 = (index / 8) * 2 * Math.PI - Math.PI / 2 + gap / 2;
      const a1 = ((index + 1) / 8) * 2 * Math.PI - Math.PI / 2 - gap / 2;
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", `M ${c + r * Math.cos(a0)} ${c + r * Math.sin(a0)} A ${r} ${r} 0 0 1 ${c + r * Math.cos(a1)} ${c + r * Math.sin(a1)}`);
      path.setAttribute("class", "arc");
      path.dataset.key = String(index);
      path.addEventListener("pointerenter", () => {
        const key = shown(index);
        if (key.blank) return;
        toned(label, key);
        label.replaceChildren(el("b", "", key.title), key.state ? ` · ${key.state}` : "");
        lift.setAttribute("d", path.getAttribute("d") ?? "");
        toned(lift, key);
        lift.style.strokeWidth = "11px";
        lift.getBoundingClientRect();
        lift.classList.add("on");
        lift.style.strokeWidth = "16px";
      });
      path.addEventListener("pointerleave", () => {
        label.replaceChildren();
        lift.classList.remove("on");
      });
      svg.append(path);
      return path;
    });
    svg.append(lift);
    shell.append(svg, core, label);
    return {
      shell,
      anchor: "free",
      radius: (box) => box.width / 2,
      envelope: { width: 260, height: 230 },
      key(index) {
        const key = shown(index);
        toned(arcs[index], key);
        arcs[index].classList.toggle("blank", key.blank === true);
      },
      refresh() {
        const need = waiting();
        const first = ordered().find(({ shown }) => loud(shown));
        const number = el("b", "", note ? "…" : String(need));
        toned(number, { tone: first ? first.shown.tone : "done" });
        core.replaceChildren(number, el("span", "", note ? "" : need ? "NEED YOU" : "CLEAR"));
        core.title = note?.text ?? profile()?.title ?? "";
      },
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
    else if (skin === "rail") current.envelope = { width: Math.ceil(box.width) + 32, height: Math.ceil(box.height) + 64 };
    else current.envelope = { width: Math.ceil(box.width) + 40, height: Math.ceil(box.height) + 40 };
  }

  function build(): void {
    if (!skin) return;
    built = BUILDERS[skin]();
    root.dataset.skin = skin;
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

  return {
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
