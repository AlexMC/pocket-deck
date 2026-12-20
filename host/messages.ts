// Messages between the host and a panel UI, over the UI WebSocket. Shared by both sides.

export type Size = "full" | "dash" | "keys" | "puck";
export const SIZES: readonly Size[] = ["full", "dash", "keys", "puck"];

/** What a dial does, as its plugin describes it (manifest TriggerDescription, or setTriggerDescription). */
export type Trigger = { rotate?: string; push?: string; touch?: string; longTouch?: string };

/** What a key means, as its plugin describes it under Pocket Deck: the skins draw keys from this. */
export type Tone = "working" | "done" | "blocked" | "error" | "idle" | "empty" | "actions" | "off" | "info";
export const TONES: readonly Tone[] = ["working", "done", "blocked", "error", "idle", "empty", "actions", "off", "info"];

export type GlanceIcon =
  | { kind: "part"; color?: string; image?: string }
  | { kind: "progress"; value: number; color?: string; image?: string }
  | { kind: "printer"; color?: string }
  | { kind: "spool"; color: string; level: number | null };

export type Glance = {
  tag: string;
  title: string;
  state: string;
  detail?: string;
  tone: Tone;
  glyph: string;
  icon?: GlanceIcon;
  /** Wants you right now. */
  blink?: boolean;
  /** Summarises other keys (an inbox): not itself counted as needing you. */
  summary?: boolean;
};

/** A dial's part of the skins' status line. */
export type DialGlance = { line: string };

/** A key's title as Stream Deck draws it over the image; size and outline in Stream Deck units, where a key is 72 × 72. */
export type KeyTitle = {
  text: string;
  align: "top" | "middle" | "bottom";
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  outline: number;
  family?: string;
};

/**
 * `glance` null: the plugin describes its keys, and this one shows nothing; absent: it doesn't describe them.
 * `name`: the action's name in the profile ("Play/Pause"), for views that name keys without a glance or title.
 */
export type KeyView = { image?: string; glance?: Glance | null; title?: KeyTitle; name?: string };

/**
 * One item of a plugin's own dial layout (a layout file rather than one of Stream Deck's `$X1`…), placed in the
 * quarter's 200 × 100 canvas, as the file describes it with what the plugin last set for it on top.
 */
export type LayoutItem = {
  key: string;
  type: "text" | "pixmap" | "bar" | "gbar";
  /** x, y, width, height. */
  rect: [number, number, number, number];
  /** Text; a picture's data URL; a bar's level within `range`. */
  value?: string | number;
  hidden?: boolean;
  opacity?: number;
  zOrder?: number;
  background?: string;
  font?: { size?: number; weight?: number };
  alignment?: "left" | "center" | "right";
  color?: string;
  overflow?: "clip" | "ellipsis" | "fade";
  range?: { min: number; max: number };
  barColor?: string;
  barBackground?: string;
};

/** What a dial shows in its quarter of the strip when its plugin sends items (setFeedback) rather than a canvas. */
export type DialFeedback = {
  layout: string;
  title?: string;
  value?: string;
  /** 0-100. */
  indicator?: number;
  icon?: string;
  /** The items of a plugin's own layout, drawn where it places them instead of in a built-in layout. */
  items?: LayoutItem[];
};
/** `name`: the action's name in the profile ("World Clock"), for a dial whose plugin doesn't describe it. */
export type DialView = { canvas?: string; trigger: Trigger; present: boolean; glance?: DialGlance; feedback?: DialFeedback; name?: string };

export type ProfileView = {
  id: string;
  /** Short name for the tab, e.g. "REX DECK". */
  title: string;
  /** Something on the deck-attention bus belongs to this profile's plugin. */
  attention: boolean;
};

export type Snapshot = {
  /** False while the plugins rest (a Stream Deck+ is connected and no remote panel is). */
  active: boolean;
  profiles: ProfileView[];
  current: string | null;
  keys: KeyView[];
  dials: DialView[];
  /** Items waiting on the station's deck-attention bus, for the menu bar. */
  attention: { count: number; urgent: boolean };
  /** The current profile's page on show (0-based) and how many it has. */
  page: { index: number; count: number };
};

export type HostMessage =
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "key"; index: number; key: KeyView }
  | { type: "dial"; index: number; dial: DialView }
  | { type: "flash"; target: "key" | "dial"; index: number; kind: "alert" | "ok" }
  // Sent every few seconds, so a panel can tell a quiet deck from a connection that died without closing
  // (the other Mac slept or changed network), which otherwise looks open forever.
  | { type: "alive" };

export type UiMessage =
  | { type: "key"; index: number; down: boolean }
  | { type: "dialRotate"; index: number; ticks: number }
  | { type: "dialPress"; index: number; down: boolean }
  | { type: "touch"; index: number; hold: boolean; x: number; y: number }
  | { type: "profile"; id: string }
  | { type: "page"; index: number };

export const KEY_COUNT = 8;
export const DIAL_COUNT = 4;
/** A WebSocket close code: the station doesn't recognise this Mac's token. */
export const UNAUTHORIZED = 4401;
