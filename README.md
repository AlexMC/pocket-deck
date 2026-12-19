# Pocket Deck

Your Stream Deck+ in a floating Mac window, for when the deck isn't with you.

The panel floats above every app and Space without taking focus. It shows your Stream Deck+ profiles from the Stream Deck app, with their pages, icons and titles, and runs their plugins (Node, native or HTML, such as [Rex Deck](https://github.com/AlexMC/rex-deck), [Print Deck](https://github.com/AlexMC/print-deck), Spotify or Clocks) and Stream Deck's common built-in actions.

Install it on the Mac with the Stream Deck and on any other Mac you carry. The others show its panel over [Tailscale](https://tailscale.com), while the plugins keep running on the Mac with the deck.

## Install

Download the DMG from the [latest release](https://github.com/AlexMC/pocket-deck/releases/latest), open it, and drag Pocket Deck to Applications, on each Mac you use. It needs macOS 14 or later, and it's signed and notarized, so it opens like any downloaded app.

Pocket Deck lives in the menu bar. On first launch, choose what this Mac is:

- **This Mac has the Stream Deck.** Plugins run here, with the Stream Deck app's Node. The panel rests while the deck is plugged in, so plugins don't run twice, and comes alive two seconds after you unplug it.
- **Connect to my Stream Deck Mac.** This Mac only shows the other Mac's panel: it needs no plugins, Stream Deck app or Node.

### From source

Needs Node 24 and Swift 6 (Xcode or the command-line tools).

```sh
git clone https://github.com/AlexMC/pocket-deck.git
cd pocket-deck
npm install
sh scripts/install.sh     # build, sign, install as ~/Applications/Pocket Deck.app, start
```

`install.sh` signs with your first "Apple Development" identity (or `POCKET_DECK_LOCAL_IDENTITY`), with the hardened runtime a release uses, so the Accessibility permission survives reinstalls. Without one it signs ad hoc, and macOS treats each build as a new app.

### Pairing a Mac

Both Macs must be on your tailnet.

1. On the Mac with the deck, choose **Pair a Mac…**. It shows its name and a six-digit code, valid for ten minutes.
2. On the other Mac, choose **Connect to my Stream Deck Mac**, enter that name (or its 100.x address) and the code, and choose **Pair**.

**Forget Paired Macs…** revokes them all; **Change Setup…** switches a Mac's role or pairs it again.

While a paired panel is open, and for a minute after, the Mac with the deck runs Pocket Deck's own copy of each plugin beside the Stream Deck app's. Those copies stay off the [deck-attention](https://github.com/AlexMC/deck-attention) bus, and opening another deck's item from a paired panel switches that panel, not your deck.

### Profiles

**Profiles**, in the menu of the Mac with the deck, lists your Stream Deck+ profiles, and under **From plugins** those that installed plugins bring but the Stream Deck app doesn't have. Tick the ones to show; until you do, it shows them all. Edits in the Stream Deck app appear half a second after it saves, and plugins you install, update or rebuild are picked up the same way.

What runs:

- **Plugins** for Node (`CodePath` is a `.js` file), native ones, and HTML ones (Clocks, Obsideck…), which run in hidden web views with their console in Pocket Deck's log. Marketplace plugins have an encrypted manifest, so Pocket Deck takes their actions, names and versions from your profiles and finds their dial layouts and key pictures by name. Which picture goes with which key state is a guess (`off`, then `on`).
- **Built-in actions:** Website, Open, Open Application, Hotkey, Hotkey Switch, Text, Multimedia keys and dials (volume, brightness, player), Next/Previous/Go to Page, Page Indicator, Switch Profile, Multi Action with delays, and Sleep. Others (folders, soundboard, timer…) are drawn but do nothing.
- Hotkey, Text and the media keys type on the Mac with the deck, so they need Pocket Deck in **System Settings → Privacy & Security → Accessibility**; macOS asks on first use. The volume keys and dial don't.

Pocket Deck keeps its own action settings until you change that action in the Stream Deck app; then the Stream Deck app's win. A plugin's global settings (an API key, an account) start as those in the Stream Deck app, read once from your login keychain: **Allow** is enough when macOS asks, and Pocket Deck keeps its own copy from then on. A later change to them in the Stream Deck app doesn't reach Pocket Deck.

## Use

Point at the panel's top edge for its title bar: the profile tabs (a dot means something there waits for you), the page dots, the four sizes and the settings.

| Size | Shows |
| --- | --- |
| Full | Keys, touch strip and dials |
| Dash | Touch strip and dials |
| Keys | The eight keys |
| Puck | One key, by default the top right one (Rex Deck's Inbox, Print Deck's Alerts). Right-click a key to put it in the puck; click the puck to expand. |

The settings set the scale, from 50% to 100% (<kbd>⌘−</kbd> <kbd>⌘=</kbd> <kbd>⌘0</kbd>), and the glass, from a solid case to clear; keys and strip stay opaque. Each Mac keeps its own. The menu bar icon counts everything waiting on the Stream Deck Mac.

Each quarter of the touch strip is a dial, with its control `‹ name ›` under it. Point at a control to see what the dial does.

| On the Stream Deck+ | In Pocket Deck | Keyboard (panel in front) |
| --- | --- | --- |
| Press or hold a key | Click or hold it | <kbd>1</kbd>–<kbd>8</kbd> |
| Turn a dial | Scroll or drag sideways over its quarter or control, or click <kbd>‹</kbd> <kbd>›</kbd> (hold to repeat) | <kbd>←</kbd> <kbd>→</kbd> over a quarter |
| Press or hold a dial | Click or hold the middle of its control | <kbd>Return</kbd> over a quarter |
| Tap or long-touch the strip | Click or hold the strip | |
| Switch profile | The tabs | <kbd>⌃⌥1</kbd>–<kbd>⌃⌥9</kbd>; <kbd>⌃⌥←</kbd> <kbd>⌃⌥→</kbd> for previous or next |
| Switch page | The page dots | <kbd>⌃⌥↑</kbd> <kbd>⌃⌥↓</kbd> |
| | Show or hide the panel | <kbd>⌃⌥Space</kbd> anywhere; <kbd>Esc</kbd> hides |

Scrolling turns a dial one tick at a time, with a light click on a Force Touch trackpad. Drag the panel by its title bar, and the puck by its top edge.

In the menu bar menu or the right-click menu, **Opacity** makes the panel and skins see-through (down to 40%) until you point at them, and **Display** moves them to another display; each skin remembers its display and its place there. **Use while Stream Deck+ is connected** keeps the panel running with the deck plugged in. While that Mac is locked, its own panel rests; paired panels keep working.

### Skins

Six skins draw each key from what it means (its name, state, colour, a print's progress, a spool) instead of its picture, with the touch strip as one status line. Choose one under **Skin** in the menu bar menu, by right-clicking a skin, or in the deck's settings.

| Skin | Where | What it shows |
| --- | --- | --- |
| Island | At the notch | One line: the key that most needs you and a dot per key. Point at it to open the keys, the dials' strip and the gear (the menu). |
| Dock | Along the bottom | The keys as tiles that magnify near the pointer, and the dials' strip. Drag it sideways by the line between them. |
| Rail | At the right edge | The deck on its side: one row per column, with its two keys and its dial. Point at a key for its detail. Drag it by its header. |
| Pills | Under the menu bar, until moved | The keys that need you by name, the rest as dots. Point at them to open the deck. Drag them anywhere by their grip; they open away from the nearer screen edges. |
| Halo | Anywhere | A ring of eight arcs, one per key, around the key that most needs you, and the dials as an outer ring. A print's arc fills with its progress. Drag it by its centre. |
| Mini | Anywhere | The keys as tiles, the status line and the dials. Drag it by its status line. |

In every skin, click a key to press it. A dial's chip `‹ name ›` turns with its arrows (hold to repeat), by scrolling or by dragging, and presses when you click its middle. Right-click anywhere, or click the gear or the deck's name, for profiles, skins, opacity and display. Keys that need you blink; "needs you" counts keys asking for an answer, failed or done, not the keys that summarise them (Rex Deck's Inbox, Print Deck's Alerts). Keys from plugins that don't describe them (see [For plugin authors](#for-plugin-authors)) show their title and picture.

## How it works

Like the Stream Deck app, Pocket Deck runs each plugin as a process (or, for HTML plugins, a page) that talks to it over a local WebSocket. Its host (`host/`, Node) reads your profiles from `~/Library/Application Support/com.elgato.StreamDeck/ProfilesV3`, launches the plugins they use from `…/com.elgato.StreamDeck/Plugins`, presents itself as one Stream Deck+, sends them key, dial and touch events, and keeps what they draw. It carries out built-in actions itself, with the Stream Deck app's icons.

The host listens on port 47821: on 127.0.0.1 for this Mac's panel, and on the Mac's Tailscale addresses for paired Macs. A paired Mac presents the token it got for the pairing code; the host keeps only its hash.

The panel (`ui/`) is a page in a transparent web view inside a native, non-activating floating panel (`app/`, Swift). The app also watches USB for a Stream Deck+, types hotkeys and text, sends media keys, owns the hotkey and the menu bar item, and receives `pocketdeck://` links: `pocketdeck://plugins/message/<plugin>/<path>?<query>` reaches that plugin as `didReceiveDeepLink`, like Stream Deck's own deep links.

## For plugin authors

- A plugin runs under Pocket Deck as a Node plugin (`CodePath` ending in `.js`), a native one (an executable `CodePathMac` or `CodePath`), or an HTML one (`CodePath` ending in `.html`, connected through `connectElgatoStreamDeckSocket`).
- Pocket Deck sets `POCKET_DECK_LINKS=pocketdeck://plugins/message`: build deep links from it, defaulting to `streamdeck://plugins/message`, and open other plugins' `streamdeck://plugins/message/` links through it.
- `POCKET_DECK_PUBLISH=0` means the Stream Deck app's copy of your plugin is also running: leave shared state, such as a deck-attention source, to it.
- A dial's name and hint come from its trigger description (`Encoder.TriggerDescription` in the manifest, or `setTriggerDescription`). Keep `Rotate` to about 14 characters: it's the name.
- Pocket Deck draws key images (`setImage`) and titles (`setTitle`, in the profile's title style) per state, and the strip's `full-canvas` feedback item or the `setFeedback` layout items (title, value, indicator, icon). It has no property inspector.
- A dial can use Stream Deck's layouts (`$X1`, `$A1`, `$B1`, `$B2`, `$C1`) or its own layout file (`Encoder.layout` or `setFeedbackLayout`): Pocket Deck draws its text, pixmap, bar and gbar items where the file places them, with what `setFeedback` sets (value, font, alignment, colour, opacity, `enabled`, range, bar colours).
- For the skins, describe each key and dial after drawing it, when the description changes: `sendToPropertyInspector` with `{ pocketDeck: { glance } }` for that action's context.
  - A key's glance is `{ tag, title, state, detail?, tone, glyph, icon?, blink?, summary? }`, or `null` for a blank key. `tone` is one of working, done, blocked, error, idle, empty, actions, off, info.
  - `icon` is a `part` (`image`: a base64 data URL, else `color`), a `progress` ring (`value` 0–1) around one, a `printer`, or a `spool` (`color` `#rrggbb`, `level` 0–1 or null).
  - A dial's glance is `{ line }`, its part of the status line.
  - Pocket Deck ignores glances it can't validate, and logs them once.

The Profiles menu writes the profiles to show to `~/Library/Application Support/Pocket Deck/config.json`, as `sd:` + the Stream Deck profile's folder name, or `plugin:` + plugin and profile:

```json
{ "profiles": ["sd:FB0E4B26-38BA-4E47-BAE9-E93A8660A1D3", "plugin:com.elgato.volume-controller/Volume Controller+ (Auto)"] }
```

## Development

```sh
npm run typecheck
npm test                  # the host against a fake plugin, and pairing
sh scripts/install.sh
```

`sh scripts/release.sh` builds `build/Pocket Deck-<version>.dmg`. With `POCKET_DECK_SIGN_IDENTITY` (a "Developer ID Application" identity) and `POCKET_DECK_NOTARY_PROFILE` (an `xcrun notarytool store-credentials` profile), it signs with the hardened runtime, notarizes and staples; without them it signs ad hoc, for testing only.

Logs: `~/Library/Logs/Pocket Deck.log` (app, host and plugins). State: `~/Library/Application Support/Pocket Deck/state.json`. `mockup/` holds the design mockup.

## License

MIT
