# Pocket Deck

Your Stream Deck+ in a floating Mac window, for when the deck isn't with you.

Pocket Deck shows a Stream Deck+'s keys, touch strip and dials in a panel that floats above every window and app, on every Space, without taking focus from the app you're working in. It shows your own Stream Deck+ profiles from the Stream Deck app, with their pages, icons and titles, and runs their actions: plugins written for Node, as native programs or as web pages (such as [Rex Deck](https://github.com/AlexMC/rex-deck), [Print Deck](https://github.com/AlexMC/print-deck), Spotify or Clocks) and Stream Deck's common built-in actions.

Install it on the Mac with the Stream Deck and on any other Mac you carry. The Mac with the deck runs the plugins; the others show its panel over [Tailscale](https://tailscale.com), from wherever you are.

## Install

Download the DMG from the [releases](https://github.com/AlexMC/pocket-deck/releases) and drag Pocket Deck to Applications. It needs macOS 14 or later, and lives in the menu bar.

On first launch, choose what this Mac is:

- **This Mac has the Stream Deck.** Pocket Deck runs your plugins here, with the Node that comes with the Stream Deck app. Its own panel rests while the deck is plugged in, so your plugins don't run twice; unplug the deck and, two seconds later, the panel comes alive.
- **Connect to my Stream Deck Mac.** This Mac shows the panel of the Mac with the deck. Nothing else is needed here: no plugins, no Stream Deck app, no Node. The plugins run on your Stream Deck Mac and reach what they control from there, so they work wherever you are.

### Pairing a Mac

Both Macs must be on your tailnet.

1. On the Mac with the Stream Deck, choose **Pair a Mac…** in Pocket Deck's menu. It shows a six-digit code, good for ten minutes, and this Mac's name.
2. On the other Mac, choose **Connect to my Stream Deck Mac**, type that name (or its 100.x address) and the code, and choose **Pair**.

**Forget Paired Macs…** revokes every paired Mac at once; **Change Setup…** switches a Mac's role or pairs it again.

While a paired Mac's panel is open, the Mac with the deck runs Pocket Deck's own copy of each plugin next to the Stream Deck app's, and for a minute after it closes. Those copies stay off the [deck-attention](https://github.com/AlexMC/deck-attention) bus (the Stream Deck app's copies keep publishing), and opening another deck's item from a paired panel switches that panel, not your deck.

### Choosing the profiles

**Profiles**, in the menu of the Mac with the deck, lists your Stream Deck+ profiles from the Stream Deck app, and under **From plugins** the Stream Deck+ profiles that installed plugins come with but that aren't in the Stream Deck app. Tick the ones to show; Pocket Deck restarts with them and runs the plugins they use, and the panel reconnects a moment later. Until you choose, it shows all your Stream Deck+ profiles. Edit a profile in the Stream Deck app and Pocket Deck shows the change half a second after the Stream Deck app saves it: keys and dials you didn't touch carry on as they were, and plugins start or stop as the profiles need them. Plugins you install, update or remove are taken in the same way; an updated plugin, or one rebuilt where it's developed, starts again with its new code.

What runs:

- **Plugins** written for Node (their `CodePath` is a `.js` file), as native programs, or as HTML pages (Clocks, Obsideck and the like). HTML plugins run in hidden web views in the app, as the Stream Deck app runs them, free to reach any server; their console goes to Pocket Deck's log. Plugins from the Marketplace come with an encrypted manifest only the Stream Deck app can read; Pocket Deck runs their code from where plugins keep it, takes their actions, names and versions from your profiles, and finds their dial layouts and key pictures by name. Which picture goes with which state of a key is a guess (`off`, then `on`), and a dial its plugin doesn't describe is named after its action.
- **Stream Deck's built-in actions:** Website, Open, Open Application, Hotkey, Hotkey Switch, Text, Multimedia keys and dials (volume, brightness, player), Next/Previous/Go to Page, Page Indicator, Switch Profile, Multi Action with delays, and Sleep. Others (folders, soundboard, timer…) are drawn but do nothing.
- Hotkey, Text and the media keys type into the Mac with the deck, which needs Pocket Deck in **System Settings → Privacy & Security → Accessibility**; macOS asks the first time one is used. The volume and mute keys and the volume dial don't: Pocket Deck sets the volume itself.

Pocket Deck keeps its own action settings, separate from the Stream Deck app's: a key pinned in Pocket Deck stays pinned there, until you change that action in the Stream Deck app (its settings, or another action in its place). Then the Stream Deck app's settings win, and Pocket Deck's are dropped.

A plugin's global settings (an API key, an account) start as those you entered in the Stream Deck app, which keeps them in your login keychain: the first time each plugin asks, macOS asks you whether Pocket Deck may read them (choose **Always Allow**). Settings a plugin then saves in Pocket Deck are its own there, until they change in the Stream Deck app.

## Use

The panel is a glass case around the deck. Bring the pointer to its top edge for its title bar: your profiles as tabs (a dot means something on that profile's plugin waits for you), dots for the profile's pages, the four sizes, and the size and glass settings. It has four sizes:

| Size | What it shows |
| --- | --- |
| Full | The whole Stream Deck+: keys, touch strip and dials |
| Dash | The touch strip and dials only |
| Keys | The eight keys |
| Puck | One key, by default the top right one (Rex Deck's Inbox, Print Deck's Alerts). Right-click any key to put it in the puck instead. Click the puck to expand. |

The settings set the panel's scale, from 50% to 100% (or <kbd>⌘−</kbd> <kbd>⌘=</kbd> <kbd>⌘0</kbd>), and its glass, from a solid dark case to clear glass; the keys and strip stay opaque, like LCDs. Each Mac's panel keeps its own size and settings. The menu bar icon counts everything waiting on the Stream Deck Mac.

The dials are flattened: each quarter of the touch strip is one dial, and under it is its control, `‹ name ›`, with the name its plugin gives it. Rest the pointer on a control to see what turning, pressing and tapping that dial do.

| On the Stream Deck+ | In Pocket Deck | Keyboard (panel in front) |
| --- | --- | --- |
| Press or hold a key | Click or hold it | <kbd>1</kbd>–<kbd>8</kbd> |
| Turn a dial | Scroll over its quarter of the strip or its control, drag sideways across its quarter, or click <kbd>‹</kbd> <kbd>›</kbd> (hold to keep turning) | <kbd>←</kbd> <kbd>→</kbd> over a quarter |
| Press or hold a dial | Click or hold the middle of its control | <kbd>Return</kbd> over a quarter |
| Tap or long-touch the strip | Click or hold the strip | |
| Switch profile | The tabs | <kbd>⌃⌥1</kbd>–<kbd>⌃⌥9</kbd> for the first nine; <kbd>⌃⌥←</kbd> <kbd>⌃⌥→</kbd> for the previous or next |
| Switch page | The page dots | <kbd>⌃⌥↑</kbd> <kbd>⌃⌥↓</kbd> |
| | Show or hide the panel | <kbd>⌃⌥Space</kbd> anywhere; <kbd>Esc</kbd> hides |

Scrolling adds up to whole ticks, so a trackpad turns a dial steadily instead of racing; each tick is a light click on a Force Touch trackpad. Drag the panel by the empty space in its title bar, or the puck by its top edge.

**Opacity**, in the menu bar menu or the panel's right-click menu, makes the panel and every skin see-through (100% down to 40%) while the pointer isn't on it; pointing at it brings it back fully. With more than one display, **Display** in the same menus moves what's showing to another display. Each skin keeps its own display and its place on it, and comes back to it when that display is connected again.

**Use while Stream Deck+ is connected**, in the menu of the Mac with the deck, keeps its own panel running with the deck plugged in.

When that Mac is locked, Stream Deck treats the deck as gone while Pocket Deck still sees it plugged in, so its own panel rests until you unlock; paired panels keep working.

### Skins

Besides the deck, the panel has six skins: small panels that draw each key from what it means (its name, its state, a colour, a value or an icon such as a print's progress or a spool) rather than from its picture, with the touch strip as one status line. Choose one in the menu bar menu's **Skin**, by right-clicking a skin, or in the deck's settings.

| Skin | Where | What it shows |
| --- | --- | --- |
| Island | At the notch | One line: the key that most needs you and a dot per key, the deck's two rows apart, blinking when a key needs you. Point at it to open the eight keys, shaped as on the deck (keys from plugins that don't describe them look just as they do there), the dials' strip as in the Dock, and the gear (the menu). |
| Dock | Along the bottom | The keys as tiles, each with its name over it and its state under it, as on the deck; the ones near the pointer magnify upwards, like the Dock, and the one you point at names itself in full. Beside them, the dials' strip as the deck shows it: scroll over a dial's part, drag across it or click its ‹ › to turn it, click it to press it. Point at the strip for the gear (the menu). Drag the Dock sideways by the line between the keys and the strip. |
| Rail | At the right edge | The deck turned on its side: each row is one of its columns, the top key, the bottom key (named inside, as in the Dock) and that dial's part of the strip, used as in the Dock. Point at a key for its name, state and detail beside the Rail, and at the Rail for the gear (the menu). Drag it up or down by its header. |
| Pills | Under the menu bar, until moved | The deck's keys in its two rows: the ones that need you by name, the rest as dots, blinking when a key needs you. Point at them to open the deck from them: its keys as in the Island, its dials' strip as in the Dock, and the gear (the menu). Drag them anywhere by the grip at their end; they turn round to grow away from the screen's nearer edges, so in its lower half they open upwards. |
| Halo | Anywhere | A ring of eight arcs, one per key, around the key that most needs you (its name and state); a print's arc fills with its progress, and keys that need you blink. Outside, the dials' ring: scroll or drag on a dial's segment to turn it, click it to press it, point at it to see its part of the strip as on the deck. Click an arc to press its key; point at an arc to name it, and at the Halo for the gear (the menu). Drag it by its centre. |
| Mini | Anywhere | The eight keys as labelled tiles, the status line and the dials. Drag it by its status line. |

Click a key to press it, as on the deck. Where a skin shows the dials, each is a chip `‹ name ›`: click <kbd>‹</kbd> or <kbd>›</kbd> at its ends to turn it a tick (hold to keep turning), or scroll over it or drag it sideways; click its middle to press it (hold to hold). Click the deck's name (in the Island, the gear), or right-click anywhere, for a menu of your profiles, the skins, opacity and display. "Needs you" counts keys asking for an answer, failed or done, not the keys that summarise them (Rex Deck's Inbox, Print Deck's Alerts). A key from a plugin that doesn't describe its keys (see [For plugin authors](#for-plugin-authors)) shows its title (else its action's name) with its picture beside it, and in the Dock and the Island its face as on the deck, its picture with its title over it.

## How it works

The Stream Deck app runs each plugin as a process (or, for HTML plugins, a page) that talks to it over a local WebSocket. Pocket Deck does the same: its host (`host/`, Node) reads your Stream Deck+ profiles from `~/Library/Application Support/com.elgato.StreamDeck/ProfilesV3`, launches the plugins they use from `…/com.elgato.StreamDeck/Plugins` (Node plugins with Node, native ones directly, HTML ones in a web view the app keeps off screen), presents itself as one Stream Deck+, sends them key, dial and touch events, and keeps what they draw. Built-in actions it carries out itself, with the icons from the Stream Deck app; the native app types hotkeys and text and sends media keys.

The host listens on port 47821, on 127.0.0.1 for this Mac's panel and on the Mac's Tailscale addresses for paired Macs, nowhere else. Paired Macs present a token they got for the pairing code; the host keeps only its hash.

The panel (`ui/`) is a page in a transparent web view inside a native, non-activating floating panel (`app/`, Swift), which also watches USB for a Stream Deck+, owns the hotkey and the menu bar item, and receives `pocketdeck://` links. Opening another deck's item works like Stream Deck's own deep links: `pocketdeck://plugins/message/<plugin>/<path>?<query>` reaches that plugin as `didReceiveDeepLink`.

## For plugin authors

- Pocket Deck sets `POCKET_DECK_LINKS=pocketdeck://plugins/message` for the plugins it runs: build deep links from it, defaulting to `streamdeck://plugins/message`, and open other plugins' `streamdeck://plugins/message/` links through it.
- `POCKET_DECK_PUBLISH=0` means the Stream Deck app's copy of your plugin is also running: leave shared state, such as a deck-attention source, to it.
- A dial's name and hint come from its trigger description: the manifest's `Encoder.TriggerDescription`, or `setTriggerDescription` per dial. Keep `Rotate` short (about 14 characters): it's the name.
- Pocket Deck draws key images (`setImage`) and titles (`setTitle`, with the profile's title style), per state, and the strip's `full-canvas` feedback item or the layout items of `setFeedback` (title, value, indicator, icon). It has no property inspector.
- A dial can use Stream Deck's layouts (`$X1`, `$A1`, `$B1`, `$B2`, `$C1`) or its own layout file (`Encoder.layout` or `setFeedbackLayout`): Pocket Deck draws its text, pixmap, bar and gbar items where the file places them, with what `setFeedback` sets for each key (value, font, alignment, colour, opacity, `enabled`, range, bar colours).
- For the skins, describe each key and dial right after drawing it, only when the description changed: send `sendToPropertyInspector` with the payload `{ pocketDeck: { glance } }` for that action's context. A key's glance is `{ tag, title, state, detail?, tone, glyph, icon?, blink?, summary? }`; `null` for a key you leave blank. `tone` is one of working, done, blocked, error, idle, empty, actions, off, info; `icon` is a `part` (`image`: a base64 data URL, else `color`), a `progress` ring (`value` 0–1) around one, a `printer`, or a `spool` (`color` `#rrggbb`, `level` 0–1 or null). A dial's glance is `{ line }`, its part of the status line. Pocket Deck ignores glances it can't validate and logs them once.
- To run under Pocket Deck, a plugin can be a Node plugin (`CodePath` ending in `.js`), a native one (an executable `CodePathMac` or `CodePath`), or an HTML one (`CodePath` ending in `.html`, connected through `connectElgatoStreamDeckSocket`).

The profiles it shows are kept in `~/Library/Application Support/Pocket Deck/config.json`, which the Profiles menu writes (`sd:` + the Stream Deck profile's folder name, or `plugin:` + plugin and profile):

```json
{ "profiles": ["sd:FB0E4B26-38BA-4E47-BAE9-E93A8660A1D3", "plugin:com.elgato.volume-controller/Volume Controller+ (Auto)"] }
```

## Development

Needs Node 24 and Swift 6 (Xcode or the command-line tools).

```sh
npm install
npm run typecheck
npm test                  # the host against a fake plugin, and pairing
sh scripts/install.sh     # build, sign with your Apple Development identity, install as ~/Applications/Pocket Deck.app, start
```

`install.sh` signs with the first "Apple Development" identity in your keychain (or `POCKET_DECK_LOCAL_IDENTITY`), so the Accessibility permission carries over from one install to the next; signed ad hoc, which it falls back to, macOS treats each build as a new app.

`sh scripts/release.sh` builds `build/Pocket Deck-<version>.dmg`. With `POCKET_DECK_SIGN_IDENTITY` (a "Developer ID Application" identity) and `POCKET_DECK_NOTARY_PROFILE` (a `xcrun notarytool store-credentials` profile) set, it signs with the hardened runtime, notarizes and staples; without them it signs ad hoc, for testing only.

Logs: `~/Library/Logs/Pocket Deck.log` (app, host and plugin output). State: `~/Library/Application Support/Pocket Deck/state.json`. `mockup/` holds the design mockup.

## License

MIT
