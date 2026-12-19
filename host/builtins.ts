// Stream Deck's built-in actions (website, hotkey, multimedia, pages, profiles, multi actions…). The host decides
// what each does; opening things and the volume happen here through an Executor, and what needs the window server
// (keystrokes, media keys, sleep) goes to the app as a `system` command.

import { execFile } from "node:child_process";
import { isObject, numberField, parseJson, stringField, type JsonObject } from "./guards.ts";
import type { Trigger } from "./messages.ts";
import type { Controller } from "./profiles.ts";

export const BUILTIN_PREFIX = "com.elgato.streamdeck.";
export const ROUTINE = "com.elgato.streamdeck.multiactions.routine";
export const ROUTINE_SWITCH = "com.elgato.streamdeck.multiactions.routine2";
export const DELAY = "com.elgato.streamdeck.multiactions.delay";
export const PAGE_INDICATOR = "com.elgato.streamdeck.page.indicator";
export const MULTIMEDIA = "com.elgato.streamdeck.system.multimedia";

/** A key with its modifiers; keyCode is the macOS virtual key code. */
export type Key = { keyCode: number; command: boolean; control: boolean; option: boolean; shift: boolean };
export type MediaKey =
  | "playPause"
  | "next"
  | "previous"
  | "stop"
  | "mute"
  | "volumeUp"
  | "volumeDown"
  | "brightnessUp"
  | "brightnessDown"
  | "fastForward"
  | "rewind"
  | "eject"
  | "keyboardBrightnessUp"
  | "keyboardBrightnessDown"
  | "keyboardBacklight";
/** What the app does for the host, sent on stdout as `{ type: "system", command }`. */
export type SystemCommand = { kind: "hotkey"; keys: Key[] } | { kind: "text"; text: string; enter: boolean } | { kind: "media"; key: MediaKey } | { kind: "sleep" };

/** The output volume, 0-100, and whether it's muted. */
export type Volume = { level: number; muted: boolean };

/** Everything a built-in action does outside the host, so tests can stand in for the Mac. */
export type Executor = {
  open: (target: string) => void;
  system: (command: SystemCommand) => void;
  /** The output volume, or undefined when there's none to read. */
  volume: () => Promise<Volume | undefined>;
  /** Changes the output volume by `by` points and unmutes it, as the volume keys do. */
  changeVolume: (by: number) => Promise<void>;
  toggleMute: () => Promise<void>;
  /** The global settings the Stream Deck app keeps for a plugin, or undefined when it keeps none or macOS didn't allow the read. */
  streamDeckGlobalSettings: (plugin: string) => Promise<JsonObject | undefined>;
};

/** What a built-in action does in the deck itself. */
export type Effect =
  | { kind: "open"; target: string }
  | { kind: "system"; command: SystemCommand }
  | { kind: "page"; to: "next" | "previous" | number }
  /** uuid "": the next shown profile. page: 0-based. */
  | { kind: "profile"; uuid: string; page?: number }
  | { kind: "routine" }
  /** Changes the volume by `by` points (the dial then shows it). */
  | { kind: "volume"; by: number }
  | { kind: "mute" };

/** Multimedia's `actionIdx`, in the order of Stream Deck's own names for them (best known). */
const MEDIA: Record<number, MediaKey> = {
  0: "previous",
  1: "playPause",
  2: "next",
  3: "stop",
  4: "mute",
  5: "volumeUp",
  6: "volumeDown",
  7: "brightnessUp",
  8: "brightnessDown",
  11: "eject",
  13: "fastForward",
  14: "rewind",
  15: "keyboardBrightnessUp",
  16: "keyboardBrightnessDown",
  17: "keyboardBacklight"
};
const MEDIA_ICONS: Record<number, string> = {
  0: "btn_media_prev_track",
  1: "btn_media_play_pause",
  2: "btn_media_next_track",
  3: "btn_media_stop",
  4: "btn_media_mute",
  5: "btn_media_volume_up",
  6: "btn_media_volume_down",
  7: "btn_media_brightness_up",
  8: "btn_media_brightness_down",
  9: "btn_media_contrast_up",
  10: "btn_media_contrast_down",
  11: "btn_media_eject",
  12: "btn_media_video_mirror",
  13: "btn_media_fast_forward",
  14: "btn_media_rewind",
  15: "btn_media_kbdbrightness_up",
  16: "btn_media_kbdbrightness_down",
  17: "btn_media_kbdbacklight",
  18: "dial_media_volume",
  19: "dial_media_brightness",
  20: "dial_media_contrast",
  21: "dial_media_key_brightness",
  22: "dial_media_player"
};
const VOLUME_DIAL = 18;
const BRIGHTNESS_DIAL = 19;
const PLAYER_DIAL = 22;
/** A volume key's step: macOS has sixteen. */
const VOLUME_STEP = 100 / 16;
/** Stream Deck's placeholder for a hotkey slot left empty. */
const EMPTY_QT_KEY = 33554431;
const EMPTY_NATIVE_KEY = 146;

export function isBuiltin(action: string): boolean {
  return action.startsWith(BUILTIN_PREFIX);
}

/** What pressing a built-in action on a key does; undefined when Pocket Deck can't do it. */
export function keyPress(action: string, settings: JsonObject, state: number): Effect[] | undefined {
  switch (action) {
    case "com.elgato.streamdeck.system.website": {
      const path = unquote(stringField(settings, "path") ?? "");
      return path ? [{ kind: "open", target: /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(path) ? path : `https://${path}` }] : [];
    }
    case "com.elgato.streamdeck.system.open":
    case "com.elgato.streamdeck.system.openapp": {
      const path = unquote(stringField(settings, "path") ?? "");
      return path ? [{ kind: "open", target: path }] : [];
    }
    case "com.elgato.streamdeck.system.hotkey":
      return hotkey(settings.Hotkeys);
    case "com.elgato.streamdeck.system.hotkeyswitch":
      return hotkey(state === 1 && Array.isArray(settings.HotkeysAlt) ? settings.HotkeysAlt : settings.Hotkeys);
    case "com.elgato.streamdeck.system.text": {
      const text = stringField(settings, "pastedText") ?? stringField(settings, "text") ?? "";
      const enter = settings.isSendingEnter ?? settings.sendEnter;
      return [{ kind: "system", command: { kind: "text", text, enter: enter === true } }];
    }
    case MULTIMEDIA: {
      const key = MEDIA[mediaIndex(settings, "Keypad")];
      return key ? media(key) : undefined;
    }
    case "com.elgato.streamdeck.system.sleep":
      return [{ kind: "system", command: { kind: "sleep" } }];
    case "com.elgato.streamdeck.page.next":
      return [{ kind: "page", to: "next" }];
    case "com.elgato.streamdeck.page.previous":
      return [{ kind: "page", to: "previous" }];
    case "com.elgato.streamdeck.page.goto": {
      const page = pageIndex(settings);
      return page === undefined ? [] : [{ kind: "page", to: page }];
    }
    case PAGE_INDICATOR:
    case DELAY:
      return [];
    case "com.elgato.streamdeck.profile.rotate": {
      const page = pageIndex(settings);
      return [{ kind: "profile", uuid: stringField(settings, "ProfileUUID") ?? "", ...(page === undefined ? {} : { page }) }];
    }
    case ROUTINE:
    case ROUTINE_SWITCH:
      return [{ kind: "routine" }];
    default:
      return undefined;
  }
}

/** What turning a built-in dial does; undefined when Pocket Deck can't do it. */
export function dialTurn(action: string, settings: JsonObject, ticks: number): Effect[] | undefined {
  if (action !== MULTIMEDIA) return undefined;
  const repeat = (key: MediaKey): Effect[] => Array.from({ length: Math.abs(ticks) }, () => ({ kind: "system", command: { kind: "media", key } }));
  switch (mediaIndex(settings, "Encoder")) {
    case VOLUME_DIAL:
      return [{ kind: "volume", by: ticks * VOLUME_STEP }];
    case BRIGHTNESS_DIAL:
      return repeat(ticks > 0 ? "brightnessUp" : "brightnessDown");
    case PLAYER_DIAL:
      return repeat(ticks > 0 ? "next" : "previous");
    default:
      return undefined;
  }
}

/** What pushing a built-in dial does: a multimedia dial set to a key's action does that action. */
export function dialPush(action: string, settings: JsonObject): Effect[] | undefined {
  if (action !== MULTIMEDIA) return undefined;
  const index = mediaIndex(settings, "Encoder");
  if (index === VOLUME_DIAL) return [{ kind: "mute" }];
  if (index === PLAYER_DIAL) return [{ kind: "system", command: { kind: "media", key: "playPause" } }];
  if (index === BRIGHTNESS_DIAL) return [];
  const key = MEDIA[index];
  return key ? media(key) : undefined;
}

/**
 * A media key's effect. The volume and mute keys change the volume here rather than going to the app as key
 * presses: posting those needs the Accessibility permission, and setting the volume doesn't.
 */
function media(key: MediaKey): Effect[] {
  if (key === "volumeUp" || key === "volumeDown") return [{ kind: "volume", by: key === "volumeUp" ? VOLUME_STEP : -VOLUME_STEP }];
  if (key === "mute") return [{ kind: "mute" }];
  return [{ kind: "system", command: { kind: "media", key } }];
}

/** What a built-in dial is called on its control: Stream Deck's built-ins declare no trigger descriptions. */
export function dialTrigger(action: string, settings: JsonObject): Trigger {
  if (action !== MULTIMEDIA) return {};
  switch (mediaIndex(settings, "Encoder")) {
    case VOLUME_DIAL:
      return { rotate: "Volume", push: "Mute" };
    case BRIGHTNESS_DIAL:
      return { rotate: "Brightness" };
    case PLAYER_DIAL:
      return { rotate: "Track", push: "Play/Pause" };
    default:
      return {};
  }
}

/** Whether Pocket Deck can do anything with this built-in action where it is placed. */
export function builtinSupported(action: string, controller: Controller, settings: JsonObject): boolean {
  if (controller === "Keypad") return keyPress(action, settings, 0) !== undefined;
  return dialTurn(action, settings, 1) !== undefined || dialPush(action, settings) !== undefined;
}

/** The multimedia picture for what the action is set to do (a manifest path, without extension). */
export function mediaIcon(settings: JsonObject, controller: Controller): string | undefined {
  const name = MEDIA_ICONS[mediaIndex(settings, controller)];
  return name ? `Images/${name}` : undefined;
}

export function isVolumeDial(action: string, settings: JsonObject): boolean {
  return action === MULTIMEDIA && mediaIndex(settings, "Encoder") === VOLUME_DIAL;
}

function mediaIndex(settings: JsonObject, controller: Controller): number {
  return numberField(settings, "actionIdx") ?? (controller === "Keypad" ? 1 : VOLUME_DIAL);
}

/** Stream Deck's 1-based PageIndex, 0-based; undefined when unset. */
function pageIndex(settings: JsonObject): number | undefined {
  const page = numberField(settings, "PageIndex");
  return page !== undefined && Number.isInteger(page) && page >= 1 ? page - 1 : undefined;
}

function hotkey(list: unknown): Effect[] {
  const keys: Key[] = (Array.isArray(list) ? list.filter(isObject) : []).flatMap((entry) => {
    const keyCode = numberField(entry, "NativeCode");
    if (keyCode === undefined || keyCode === EMPTY_NATIVE_KEY || numberField(entry, "QTKeyCode") === EMPTY_QT_KEY) return [];
    return [{ keyCode, command: entry.KeyCmd === true, control: entry.KeyCtrl === true, option: entry.KeyOption === true, shift: entry.KeyShift === true }];
  });
  return keys.length ? [{ kind: "system", command: { kind: "hotkey", keys } }] : [];
}

function unquote(path: string): string {
  const trimmed = path.trim();
  return /^(["']).*\1$/.test(trimmed) && trimmed.length >= 2 ? trimmed.slice(1, -1) : trimmed;
}

/** The real Mac: `open`, the app for system commands, and AppleScript for the volume. */
export function macExecutor(system: (command: SystemCommand) => void, log: (line: string) => void): Executor {
  // One script at a time: changing the volume reads it first, and two changes at once would start from the same level.
  let queue: Promise<unknown> = Promise.resolve();
  const script = (...lines: string[]): Promise<string | undefined> => {
    const run = queue.then(
      () =>
        new Promise<string | undefined>((resolve) => {
          execFile("osascript", lines.flatMap((line) => ["-e", line]), { timeout: 3000 }, (error, stdout) => {
            if (error) log(`osascript failed: ${error.message}`);
            resolve(error ? undefined : stdout.trim());
          });
        })
    );
    queue = run;
    return run;
  };
  return {
    open: (target) => execFile("open", [target], (error) => error && log(`open ${target} failed: ${error.message}`)),
    system,
    volume: async () => {
      const text = await script("set s to get volume settings", 'return ((output volume of s) as text) & "," & ((output muted of s) as text)');
      const [level, muted] = (text ?? "").split(",");
      const number = Number(level);
      return level && Number.isFinite(number) ? { level: number, muted: muted === "true" } : undefined;
    },
    changeVolume: async (by) => {
      await script(
        `set v to (output volume of (get volume settings)) + ${Number(by)}`,
        "if v > 100 then set v to 100",
        "if v < 0 then set v to 0",
        "set volume output volume (round v) without output muted"
      );
    },
    toggleMute: async () => {
      await script("set volume output muted (not (output muted of (get volume settings)))");
    },
    streamDeckGlobalSettings: (plugin) => {
      const known = keychainReads.get(plugin);
      if (known) return known;
      const read = readKeychainSettings(plugin, log).then(({ settings, refused }) => {
        if (!refused) keychainReads.delete(plugin);
        return settings;
      });
      keychainReads.set(plugin, read);
      return read;
    }
  };
}

/**
 * Keychain reads under way, so a plugin asking twice at start brings one question; and those macOS didn't allow
 * (the user said no, or didn't answer), not asked again until Pocket Deck restarts.
 */
const keychainReads = new Map<string, Promise<JsonObject | undefined>>();
/** `security`'s exit status when there's no such item: the Stream Deck app keeps no global settings for that plugin. */
const NOT_IN_KEYCHAIN = 44;

/**
 * The Stream Deck app keeps each plugin's global settings (API keys, accounts) in the login keychain, as the item
 * of service `com.elgato.StreamDeck.<plugin>` and account `<plugin>`. It's the Stream Deck app's item, so macOS
 * asks the user before Pocket Deck reads it. `security` prints an item it takes for binary as hex. `refused` is any
 * failure but a missing item: a denial, no answer in time, a locked keychain.
 */
function readKeychainSettings(plugin: string, log: (line: string) => void): Promise<{ settings?: JsonObject; refused: boolean }> {
  // Not Promise.withResolvers: tsconfig's lib is ES2023, shared with the panel UI that targets Safari 17.
  return new Promise((resolve) => {
    // The user may take a while to answer macOS's question.
    execFile("security", ["find-generic-password", "-s", `com.elgato.StreamDeck.${plugin}`, "-a", plugin, "-w"], { timeout: 120_000 }, (error, stdout) => {
      if (error) {
        if (error.code === NOT_IN_KEYCHAIN) return resolve({ refused: false });
        const why = error.killed ? "no answer" : (error.code ?? error.message);
        log(`Couldn't read the Stream Deck app's settings for ${plugin} from the keychain (${why}); not asking again until Pocket Deck restarts`);
        return resolve({ refused: true });
      }
      const text = stdout.trim();
      const json = parseJson(text) ?? (/^([0-9a-f]{2})+$/i.test(text) ? parseJson(Buffer.from(text, "hex").toString("utf8")) : undefined);
      resolve({ settings: isObject(json) ? json : undefined, refused: false });
    });
  });
}
