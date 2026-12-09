// A plugin's own dial layout: a JSON file (the manifest's `Encoder.layout`, or `setFeedbackLayout`) that places
// items in the dial's 200 × 100 canvas, which setFeedback then fills in or restyles by key. Stream Deck's built-in
// layouts (`$X1`, `$A1`…) the panel draws itself.

import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isObject, numberField, objectField, parseJson, stringField, type JsonObject } from "./guards.ts";
import { drawable, findImage, imageData } from "./images.ts";
import type { LayoutItem } from "./messages.ts";

const TYPES: readonly LayoutItem["type"][] = ["text", "pixmap", "bar", "gbar"];
const ALIGNMENTS: readonly NonNullable<LayoutItem["alignment"]>[] = ["left", "center", "right"];
const OVERFLOWS: readonly NonNullable<LayoutItem["overflow"]>[] = ["clip", "ellipsis", "fade"];

/** Each layout file as read, by path: the same file serves every dial using it, and is read once. */
const files = new Map<string, LayoutItem[] | undefined>();

export function isBuiltinLayout(layout: string): boolean {
  return layout.startsWith("$");
}

/** The items of the layout file `layout` names (relative to the plugin's folder); undefined when it can't be read. */
export function readLayout(dir: string, layout: string): LayoutItem[] | undefined {
  const path = isAbsolute(layout) ? layout : join(dir, layout);
  if (files.has(path)) return files.get(path);
  let items: LayoutItem[] | undefined;
  try {
    const json = parseJson(readFileSync(path, "utf8"));
    const list: unknown[] | undefined = isObject(json) && Array.isArray(json.items) ? json.items : undefined;
    items = list?.flatMap((entry) => {
      const item = isObject(entry) ? baseItem(entry) : undefined;
      return item ? [restyle(item, entry, dir)] : [];
    });
  } catch {
    items = undefined;
  }
  files.set(path, items);
  return items;
}

/** An item's identity: its key, its type and where it sits. Everything else is style that setFeedback can change. */
function baseItem(entry: JsonObject): LayoutItem | undefined {
  const key = stringField(entry, "key");
  const type = TYPES.find((name) => name === entry.type);
  const rect = entry.rect;
  if (!key || !type || !Array.isArray(rect) || rect.length !== 4) return undefined;
  const [x, y, width, height]: unknown[] = rect;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
  return { key, type, rect: [Number(x), Number(y), Number(width), Number(height)] };
}

/**
 * `item` with the style in `from` on top: a layout file's own item, or what setFeedback sent for its key (an object
 * of properties, or just a value). Unknown or malformed properties are left as they were. A picture's value names
 * a file in the plugin's folder or is a data URL.
 */
export function restyle(item: LayoutItem, sent: unknown, dir: string): LayoutItem {
  const from: JsonObject = isObject(sent) ? sent : { value: sent };
  const next: LayoutItem = { ...item };
  const value = from.value;
  if (item.type === "text" && (typeof value === "string" || (typeof value === "number" && Number.isFinite(value)))) next.value = String(value);
  if (item.type === "pixmap" && typeof value === "string") {
    const image = value.startsWith("data:") ? drawable(value) : imageData(findImage(dir, value));
    if (image) next.value = image;
  }
  if ((item.type === "bar" || item.type === "gbar") && typeof value === "number" && Number.isFinite(value)) next.value = value;
  if (typeof from.enabled === "boolean") next.hidden = !from.enabled;
  const opacity = numberField(from, "opacity");
  if (opacity !== undefined) next.opacity = Math.max(0, Math.min(1, opacity));
  const zOrder = numberField(from, "zOrder");
  if (zOrder !== undefined) next.zOrder = zOrder;
  const background = stringField(from, "background");
  if (background !== undefined) next.background = background;
  const font = objectField(from, "font");
  if (font) {
    const size = numberField(font, "size");
    const weight = numberField(font, "weight");
    next.font = { ...next.font, ...(size !== undefined ? { size } : {}), ...(weight !== undefined ? { weight } : {}) };
  }
  const alignment = ALIGNMENTS.find((name) => name === from.alignment);
  if (alignment) next.alignment = alignment;
  const color = stringField(from, "color");
  if (color !== undefined) next.color = color;
  const overflow = OVERFLOWS.find((name) => name === from["text-overflow"]);
  if (overflow) next.overflow = overflow;
  const range = objectField(from, "range");
  const min = range ? numberField(range, "min") : undefined;
  const max = range ? numberField(range, "max") : undefined;
  if (min !== undefined && max !== undefined && max > min) next.range = { min, max };
  const barColor = stringField(from, "bar_fill_c");
  if (barColor !== undefined) next.barColor = barColor;
  const barBackground = stringField(from, "bar_bg_c");
  if (barBackground !== undefined) next.barBackground = barBackground;
  return next;
}
