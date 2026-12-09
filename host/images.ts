// Key and dial pictures go to the panel as data URLs. Profiles and manifests name them by path; each file is
// read once and kept, since the same icons are drawn again on every page change.

import { existsSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".gif": "image/gif"
};
/** Manifests name images without an extension; Stream Deck picks the first of these that exists. */
const CANDIDATES = ["@2x.png", ".png", ".svg", ".jpg"];

const cache = new Map<string, string | undefined>();

/** The image a manifest names (relative to its plugin folder), as a file path, or undefined when none exists. */
export function findImage(dir: string, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const base = isAbsolute(name) ? name : join(dir, name);
  if (TYPES[extname(base).toLowerCase()] && existsSync(base)) return base;
  return CANDIDATES.map((suffix) => `${base}${suffix}`).find((path) => existsSync(path));
}

/** A data URL for bytes named like `name`, or undefined for a type the panel can't draw. */
export function dataUrl(bytes: Buffer, name: string): string | undefined {
  const type = TYPES[extname(name).toLowerCase()];
  return type ? `data:${type};base64,${bytes.toString("base64")}` : undefined;
}

/**
 * A plugin's data URL as one a browser can draw. Plugins written for Stream Deck may send an SVG raw
 * (`data:image/svg+xml,<svg…>`), which Stream Deck reads leniently; a browser takes a `#` in it (a colour) for the
 * end of the URL, and text after the closing tag (World Clock leaves a `;`) for no SVG at all. Anything else is
 * left as it is.
 */
export function drawable(url: string): string {
  const match = /^data:image\/svg\+xml(?:;charset=[^,;]*)?,([\s\S]*)$/i.exec(url);
  const svg = match?.[1];
  if (!svg || !svg.trimStart().startsWith("<")) return url;
  return `data:image/svg+xml,${encodeURIComponent(svg.slice(0, svg.lastIndexOf(">") + 1))}`;
}

/** An image reference (a data URL, or a file path) as a data URL. */
export function imageData(reference: string | undefined): string | undefined {
  if (!reference || reference.startsWith("data:")) return reference;
  if (cache.has(reference)) return cache.get(reference);
  let data: string | undefined;
  try {
    data = dataUrl(readFileSync(reference), reference);
  } catch {
    data = undefined;
  }
  cache.set(reference, data);
  return data;
}
