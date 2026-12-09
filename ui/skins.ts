// Skins: small panels that draw each key from what it means (its glance) instead of its picture.
// The app gives each skin its own window (an envelope with room for its hover states), places it by its anchor,
// puts native glass behind its shell and lets clicks through everywhere else; this module draws the skin and
// tells the app where the shell, its glass and its clickable parts are.

import type { DialView, Glance, GlanceIcon, KeyView, Snapshot, Tone } from "../host/messages.ts";

export type Skin = "deck" | "island" | "dock" | "rail" | "pills" | "halo" | "mini";
export const SKINS: readonly Skin[] = ["deck", "island", "dock", "rail", "pills", "halo", "mini"];
export const SKIN_NAMES: Record<Skin, string> = { deck: "Deck", island: "Island", dock: "Dock", rail: "Rail", pills: "Pills", halo: "Halo", mini: "Mini" };

export type Rect = { x: number; y: number; width: number; height: number };
export type Anchor = "notch" | "bottom" | "right" | "topRight" | "free";
export type SkinLayout = { skin: Exclude<Skin, "deck">; anchor: Anchor; width: number; height: number; glass: (Rect & { radius: number }) | null; hit: Rect[] };

/** What the skins need from the panel: input goes through the same paths as the deck's own controls. */
export type SkinHost = {
  keyDown(index: number): void;
  keyUp(index: number): void;
  wheel(index: number, event: WheelEvent): void;
  dialDown(index: number): void;
  dialUp(index: number): void;
  hoverDial(index: number | null): void;
  cycleProfile(): void;
  layout(layout: SkinLayout): void;
  dragRegions(rects: Rect[]): void;
  menu(): void;
  useAnyway(): void;
};

/** What the panel shows instead of the deck: resting, connecting, unreachable. `action` offers "use anyway". */
export type Note = { text: string; action: boolean };

type Shown = Glance & { picture?: string; blank?: boolean };

const URGENCY: readonly Tone[] = ["blocked", "error", "done", "working", "actions", "info", "idle", "off", "empty"];
const LOUD: readonly Tone[] = ["blocked", "error", "done"];
const QUIET: readonly Tone[] = ["idle", "empty", "off", "info", "actions"];

function shownOf(key: KeyView | undefined, index: number): Shown {
  if (key?.glance) return key.glance;
  // A plugin that describes its keys left this one blank, whatever (black) picture it drew.
  if (key?.glance === null) return { tag: "", title: "", state: "", tone: "empty", glyph: "", blank: true };
  // Without a glance, a key is what Stream Deck shows on it: its title names it (else its action), its picture
  // stands for it.
  if (key?.image || key?.title) {
    const title = key.title?.text.replace(/\s+/g, " ").trim();
    return { tag: "", title: title || key.name || `Key ${index + 1}`, state: "", tone: "info", glyph: "", picture: key.image };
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

/** A key as a coloured tile with its mark. */
function fillTile(tile: HTMLElement, shown: Shown): void {
  toned(tile, shown);
  tile.classList.toggle("blank", shown.blank === true);
  tile.replaceChildren(mark(shown));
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
  /** The status line and dial names as last drawn: dial canvases change many times a second, these rarely. */
  let dialsDrawn = "";
  const dialsNow = () => JSON.stringify([statusText(), (snapshot?.dials ?? []).map((dial) => [dial.present, dial.trigger])]);

  const shown = (index: number) => shownOf(snapshot?.keys[index], index);
  const all = () => Array.from({ length: 8 }, (_, index) => ({ index, shown: shown(index) }));
  const waiting = () => all().filter(({ shown }) => loud(shown)).length;
  const ordered = () => all().filter(({ shown }) => !shown.blank).sort((a, b) => rank(a.shown) - rank(b.shown) || a.index - b.index);
  const profile = () => snapshot?.profiles.find((candidate) => candidate.id === snapshot?.current);
  const otherAttention = () => (snapshot?.profiles ?? []).some((candidate) => candidate.attention && candidate.id !== snapshot?.current);
  const statusText = () =>
    note?.text ??
    (snapshot?.dials ?? [])
      // A dial its plugin doesn't describe speaks with its own feedback, "title value", as on the strip.
      .map((dial) => (dial.present ? dial.glance?.line ?? [dial.feedback?.title, dial.feedback?.value].filter(Boolean).join(" ") : undefined))
      .filter((line): line is string => Boolean(line))
      .join(" · ");

  /** The deck's name; click for the next deck. A dot when another deck has something waiting. */
  function deckName(className = "deckname"): HTMLElement {
    const button = el("button", className, profile()?.title ?? "POCKET DECK");
    if (otherAttention()) button.append(el("span", "elsewhere"));
    button.title = "Next deck";
    button.addEventListener("click", () => host.cycleProfile());
    return button;
  }

  /** The status line; while resting, it offers "Use anyway". */
  function statusLine(className: string): HTMLElement {
    const line = el("div", className, statusText());
    if (note?.action) {
      line.classList.add("action");
      line.title = "Use Pocket Deck anyway";
      line.addEventListener("click", () => host.useAnyway());
    }
    return line;
  }

  /** The dials, named by what turning (else pressing) them does: scroll to turn, click to press. */
  function dialChips(className: string): HTMLElement {
    const row = el("div", className);
    (snapshot?.dials ?? []).forEach((dial: DialView, index) => {
      if (!dial.present) return;
      const name = dial.trigger.rotate ?? dial.trigger.push ?? `Dial ${index + 1}`;
      const chip = el("button", "chip", name);
      chip.dataset.dial = String(index);
      chip.title = [dial.trigger.rotate && `Scroll: ${dial.trigger.rotate}`, dial.trigger.push && `Click: ${dial.trigger.push}`].filter(Boolean).join(" · ");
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

  // ---- B. Dock: a fixed-height bar; keys magnify upwards out of it, their neighbours a little less.
  const DOCK_TILE = 42;
  function dock(): Built {
    const shell = el("div", "shell glass");
    const indexes = all().filter(({ shown }) => !shown.blank).map(({ index }) => index);
    const slots = indexes.map((index) => {
      const slot = el("div", "slot");
      slot.append(tileFor(index));
      return { slot, index };
    });
    const bubble = el("div", "bubble");
    const status = el("div", "status");
    shell.append(...slots.map(({ slot }) => slot), el("span", "sep"), status, bubble);
    const tileOf = (slot: HTMLElement) => slot.firstElementChild instanceof HTMLElement ? slot.firstElementChild : slot;
    const rest = () => {
      for (const { slot } of slots) {
        slot.style.width = "";
        tileOf(slot).style.transform = "";
      }
    };
    // The bubble names the key under the pointer. The bar widens from its centre as keys magnify, so the bubble
    // is placed again every frame until the magnification settles: over its key, never past the window's edges.
    let named: number | null = null;
    let settling = 0;
    let settleUntil = 0;
    const placeBubble = () => {
      const slot = slots.find((candidate) => candidate.index === named);
      if (!slot) return;
      const box = slot.slot.getBoundingClientRect();
      const room = root.getBoundingClientRect();
      const half = bubble.offsetWidth / 2;
      const left = Math.min(Math.max(box.left + box.width / 2, room.left + half + 6), room.right - half - 6);
      bubble.style.left = `${left - shell.getBoundingClientRect().left}px`;
    };
    const settle = () => {
      settleUntil = performance.now() + 250;
      if (settling) return;
      const tick = () => {
        placeBubble();
        settling = performance.now() < settleUntil ? requestAnimationFrame(tick) : 0;
      };
      settling = requestAnimationFrame(tick);
    };
    shell.addEventListener("pointermove", (event) => {
      let nearest: { distance: number; index: number } | null = null;
      for (const { slot, index } of slots) {
        const box = slot.getBoundingClientRect();
        const distance = Math.abs(event.clientX - (box.left + box.width / 2));
        const scale = 1 + 1.25 * Math.max(0, 1 - distance / 120);
        slot.style.width = `${DOCK_TILE * scale}px`;
        tileOf(slot).style.transform = `scale(${scale})`;
        if (!nearest || distance < nearest.distance) nearest = { distance, index };
      }
      const overStatus = event.target instanceof Element && event.target.closest(".status");
      if (!nearest || overStatus) {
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
      placeBubble();
      settle();
      bubble.classList.add("on");
    });
    shell.addEventListener("pointerleave", () => {
      rest();
      named = null;
      bubble.classList.remove("on");
    });
    return {
      shell,
      anchor: "bottom",
      radius: () => 18,
      envelope: { width: 0, height: 0 },
      key(index) {
        const slot = slots.find((candidate) => candidate.index === index);
        if (slot) fillTile(tileOf(slot.slot), shown(index));
      },
      refresh() {
        status.replaceChildren(deckName(), statusLine("line"), dialChips("chips"));
      },
      extraHit: () => slots.map(({ slot }) => rectOf(tileOf(slot)))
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
    dialsDrawn = dialsNow();
    measureEnvelope(built);
    root.style.width = `${built.envelope.width}px`;
    root.style.height = `${built.envelope.height}px`;
    lastLayout = "";
    report();
  }

  /** Tells the app the window, glass and clickable areas; only when they changed. */
  function report(): void {
    if (!built || !skin) return;
    const box = built.shell.getBoundingClientRect();
    const glass = built.radius ? { ...rectOf(built.shell), radius: built.radius(box) } : null;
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

  // ---- Input: keys press and hold like the deck's; dial chips turn on scroll and press on click.
  const held = new Map<number, Element>();
  root.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const dial = event.target.closest<HTMLElement>("[data-dial]");
    if (dial) {
      dial.setPointerCapture(event.pointerId);
      dial.classList.add("down");
      host.dialDown(Number(dial.dataset.dial));
      return;
    }
    const key = event.target.closest("[data-key]");
    if (!key || key.classList.contains("blank")) return;
    const index = Number(key.getAttribute("data-key"));
    key.setPointerCapture(event.pointerId);
    key.classList.add("down");
    held.set(index, key);
    host.keyDown(index);
  });
  const release = (event: PointerEvent) => {
    if (!(event.target instanceof Element)) return;
    const dial = event.target.closest<HTMLElement>("[data-dial]");
    if (dial?.classList.contains("down")) {
      dial.classList.remove("down");
      host.dialUp(Number(dial.dataset.dial));
    }
    for (const [index, key] of held) {
      if (key !== event.target && !key.contains(event.target)) continue;
      key.classList.remove("down");
      held.delete(index);
      host.keyUp(index);
    }
  };
  root.addEventListener("pointerup", release);
  root.addEventListener("pointercancel", release);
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
      if (!built || dialsNow() === dialsDrawn) return;
      dialsDrawn = dialsNow();
      built.refresh();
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
