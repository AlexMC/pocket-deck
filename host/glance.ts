// Glances: what a plugin says its key or dial means, sent under Pocket Deck as
// `sendToPropertyInspector { pocketDeck: { glance } }`. The skins draw keys from them, colours and pictures
// included, so everything is checked here: plain strings, known tones, #rrggbb colours, base64 image data.

import { isObject, numberField, stringField, type JsonObject } from "./guards.ts";
import { TONES, type DialGlance, type Glance, type GlanceIcon, type Tone } from "./messages.ts";

const TEXT_MAX = 120;
const COLOR = /^#[0-9a-f]{6}$/i;
const IMAGE = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/;
const IMAGE_MAX = 512 * 1024;

/** The `glance` a plugin sent: a key's or dial's description, null to clear it, undefined when it isn't one. */
export function glanceOf(payload: unknown): unknown {
  if (!isObject(payload) || !isObject(payload.pocketDeck) || !("glance" in payload.pocketDeck)) return undefined;
  return payload.pocketDeck.glance;
}

export function parseGlance(value: unknown): Glance | undefined {
  if (!isObject(value)) return undefined;
  const tag = text(value, "tag");
  const title = text(value, "title");
  const state = text(value, "state");
  const glyph = text(value, "glyph");
  const tone = TONES.find((known): known is Tone => known === value.tone);
  if (tag === undefined || title === undefined || state === undefined || glyph === undefined || !tone) return undefined;
  const glance: Glance = { tag, title, state, tone, glyph };
  if (value.detail !== undefined) {
    const detail = text(value, "detail");
    if (detail === undefined) return undefined;
    glance.detail = detail;
  }
  if (value.icon !== undefined) {
    const icon = parseIcon(value.icon);
    if (!icon) return undefined;
    glance.icon = icon;
  }
  if (value.blink === true) glance.blink = true;
  if (value.summary === true) glance.summary = true;
  return glance;
}

export function parseDialGlance(value: unknown): DialGlance | undefined {
  if (!isObject(value)) return undefined;
  const line = text(value, "line");
  return line === undefined ? undefined : { line };
}

function parseIcon(value: unknown): GlanceIcon | undefined {
  if (!isObject(value)) return undefined;
  const color = optional(value, "color", COLOR);
  const image = optional(value, "image", IMAGE, IMAGE_MAX);
  if (color === null || image === null) return undefined;
  const extras = { ...(color ? { color } : {}), ...(image ? { image } : {}) };
  switch (value.kind) {
    case "part":
      return { kind: "part", ...extras };
    case "progress": {
      const progress = numberField(value, "value");
      return progress === undefined || progress < 0 || progress > 1 ? undefined : { kind: "progress", value: progress, ...extras };
    }
    case "printer":
      return { kind: "printer", ...(color ? { color } : {}) };
    case "spool": {
      const level = value.level === null ? null : numberField(value, "level");
      if (!color || level === undefined || (level !== null && (level < 0 || level > 1))) return undefined;
      return { kind: "spool", color, level };
    }
    default:
      return undefined;
  }
}

function text(value: JsonObject, key: string): string | undefined {
  const field = stringField(value, key);
  return field !== undefined && field.length <= TEXT_MAX ? field : undefined;
}

/** A field that may be absent (undefined), must match when present, and is null when present but bad. */
function optional(value: JsonObject, key: string, pattern: RegExp, max = TEXT_MAX): string | undefined | null {
  if (value[key] === undefined) return undefined;
  const field = stringField(value, key);
  return field !== undefined && field.length <= max && pattern.test(field) ? field : null;
}
