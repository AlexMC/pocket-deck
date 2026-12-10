// A dial's quarter of the touch strip, drawn from what its plugin sends: a canvas, or feedback items in Stream
// Deck's layouts or the plugin's own. The deck draws its strip with it, and so does the Dock.

import type { DialFeedback, LayoutItem } from "../host/messages.ts";

/** A dial's feedback drawn in its quarter of the strip, for plugins that send items instead of a canvas. */
export type FeedbackParts = { box: HTMLElement; title: HTMLElement; icon: HTMLImageElement; value: HTMLElement; bar: HTMLElement; fill: HTMLElement; items: HTMLElement };

export function feedbackParts(): FeedbackParts {
  const part = (className: string) => Object.assign(document.createElement("div"), { className });
  const box = part("feedback");
  const title = part("fb-title");
  const icon = document.createElement("img");
  icon.className = "fb-icon";
  icon.alt = "";
  const value = part("fb-value");
  const bar = part("fb-bar");
  const fill = part("fb-fill");
  bar.append(fill);
  const items = part("fb-items");
  box.append(title, icon, value, bar, items);
  box.hidden = true;
  return { box, title, icon, value, bar, fill, items };
}

/** Stream Deck's built-in layouts that draw items; `$A0` is the canvas alone. */
const LAYOUTS = ["$X1", "$A1", "$B1", "$B2", "$C1"];
const WITH_VALUE = ["$A1", "$B1", "$B2"];
const WITH_INDICATOR = ["$B1", "$B2", "$C1"];

/**
 * A dial's feedback items in Stream Deck's layout for them: the title on top, the icon left (centred in `$X1`),
 * the value, and an indicator bar. A plugin's own layout comes with its items placed, and is drawn as they are; one
 * the host couldn't read gets `$B1`, which shows every item there is.
 */
export function renderFeedback(parts: FeedbackParts, feedback: DialFeedback | undefined): void {
  parts.box.hidden = !feedback || feedback.layout === "$A0";
  if (!feedback || parts.box.hidden) return;
  const own = feedback.items;
  for (const part of [parts.title, parts.icon, parts.value, parts.bar]) part.hidden = own !== undefined;
  parts.items.hidden = own === undefined;
  if (own) {
    parts.box.dataset.layout = "own";
    renderItems(parts.items, own);
    return;
  }
  const layout = LAYOUTS.includes(feedback.layout) ? feedback.layout : "$B1";
  parts.box.dataset.layout = layout;
  parts.title.textContent = feedback.title ?? "";
  parts.title.hidden = !feedback.title;
  const icon = feedback.icon ?? "";
  if (parts.icon.getAttribute("src") !== icon) parts.icon.src = icon;
  parts.icon.hidden = !icon;
  parts.value.textContent = feedback.value ?? "";
  parts.value.hidden = !feedback.value || !WITH_VALUE.includes(layout);
  parts.bar.hidden = feedback.indicator === undefined || !WITH_INDICATOR.includes(layout);
  parts.fill.style.width = `${clamp(feedback.indicator ?? 0, 0, 100)}%`;
}

/** A length in the strip's units, where a quarter is 200 × 100; the stylesheet sets `--s` for the size drawn. */
const units = (length: number) => `calc(var(--s) * ${length})`;

/**
 * A plugin's own layout: each shown item where its file places it, lowest zOrder first. The elements already drawn
 * are reused, so a picture the plugin redraws every second (a clock face) doesn't flicker.
 */
function renderItems(container: HTMLElement, items: LayoutItem[]): void {
  const shown = items.filter((item) => !item.hidden).sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0));
  shown.forEach((item, index) => {
    const existing = container.children[index];
    let node = existing instanceof HTMLElement && existing.dataset.type === item.type ? existing : undefined;
    if (!node) {
      node = document.createElement(item.type === "pixmap" ? "img" : "div");
      node.dataset.type = item.type;
      node.className = `item-${item.type}`;
      if (item.type === "bar" || item.type === "gbar") node.append(document.createElement("div"));
      if (existing) existing.replaceWith(node);
      else container.append(node);
    }
    drawItem(node, item);
  });
  while (container.children.length > shown.length) container.lastElementChild?.remove();
}

function drawItem(node: HTMLElement, item: LayoutItem): void {
  const [x, y, width, height] = item.rect;
  Object.assign(node.style, {
    left: units(x),
    top: units(y),
    width: units(width),
    height: units(height),
    opacity: item.opacity === undefined ? "" : String(item.opacity),
    background: item.background ?? ""
  });
  if (node instanceof HTMLImageElement) {
    const source = typeof item.value === "string" ? item.value : "";
    if (node.getAttribute("src") !== source) node.src = source;
    node.style.visibility = source ? "" : "hidden";
  } else if (item.type === "text") {
    node.textContent = item.value === undefined ? "" : String(item.value);
    Object.assign(node.style, {
      fontSize: units(item.font?.size ?? 16),
      fontWeight: String(item.font?.weight ?? 400),
      lineHeight: units(height),
      textAlign: item.alignment ?? "center",
      color: item.color ?? ""
    });
    node.dataset.overflow = item.overflow ?? "ellipsis";
  } else {
    // A bar: its level within its range, filled from the left.
    const range = item.range ?? { min: 0, max: 100 };
    const level = typeof item.value === "number" ? clamp((item.value - range.min) / (range.max - range.min), 0, 1) : 0;
    if (item.barBackground) node.style.background = item.barBackground;
    const fill = node.firstElementChild;
    if (fill instanceof HTMLElement) Object.assign(fill.style, { width: `${level * 100}%`, background: item.barColor ?? "" });
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
