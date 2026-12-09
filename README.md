# Pocket Deck

Your Stream Deck+ in a floating Mac window, for when the deck isn't with you.

Pocket Deck shows a Stream Deck+'s keys, touch strip and dials in a panel that floats above every window and app, on every Space, without taking focus from the app you're working in. It hosts the Stream Deck plugins you choose: any installed plugin that runs on Node and comes with a Stream Deck+ profile, such as [Rex Deck](https://github.com/AlexMC/rex-deck) and [Print Deck](https://github.com/AlexMC/print-deck).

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

### Choosing the plugins

**Plugins**, in the menu of the Mac with the deck, lists every installed plugin Pocket Deck can run: one that runs on Node (its `CodePath` is a `.js` file) and comes with a Stream Deck+ profile. Tick the ones to host; Pocket Deck restarts its plugins with them, and the panel reconnects a moment later. Until you choose, it hosts all of them. Plugins written as HTML pages or as native programs, and plugins without a Stream Deck+ profile, can't run here yet.

## Use

The panel is a glass case around the deck. Bring the pointer to its top edge for its title bar: your plugins' profiles as tabs (a dot means something on that plugin waits for you), the four sizes, and the size and glass settings. It has four sizes:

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
| Turn a dial | Scroll over its quarter of the strip or its control, or click <kbd>‹</kbd> <kbd>›</kbd> (hold to keep turning) | <kbd>←</kbd> <kbd>→</kbd> over a quarter |
| Press or hold a dial | Click or hold the middle of its control | <kbd>Return</kbd> over a quarter |
| Tap or long-touch the strip | Click or hold the strip | |
| Switch profile | The tabs | <kbd>⌃⌥←</kbd> <kbd>⌃⌥→</kbd> |
| | Show or hide the panel | <kbd>⌃⌥Space</kbd> anywhere; <kbd>Esc</kbd> hides |

Scrolling adds up to whole ticks, so a trackpad turns a dial steadily instead of racing; each tick is a light click on a Force Touch trackpad. Drag the panel by the empty space in its title bar, or the puck by its top edge.

Pocket Deck keeps its own plugin settings, separate from the Stream Deck app's: keys you pin in the window stay in the window.

**Use while Stream Deck+ is connected**, in the menu of the Mac with the deck, keeps its own panel running with the deck plugged in.

When that Mac is locked, Stream Deck treats the deck as gone while Pocket Deck still sees it plugged in, so its own panel rests until you unlock; paired panels keep working.

### Skins

Besides the deck, the panel has six skins: small panels that draw each key from what it means (its name, its state, a colour, a value or an icon such as a print's progress or a spool) rather than from its picture, with the touch strip as one status line. Choose one in the menu bar menu's **Skin**, by right-clicking a skin, or in the deck's settings.

| Skin | Where | What it shows |
| --- | --- | --- |
| Island | At the notch | One line: the key that most needs you and a dot per key. Point at it to open all eight keys, the status line and the dials. |
| Dock | At the bottom | The keys as tiles; the one you point at magnifies upwards, like the Dock, and names itself. |
| Rail | At the right edge | Every key as a line with its state; point at one for its detail. Drag it up or down by its header. |
| Pills | Under the menu bar, at the right | The keys that need you, by name; every other key a dot that spells itself out when you point. |
| Halo | Anywhere | A ring of eight arcs around the count of what needs you; point at an arc to name it. Drag it by its centre. |
| Mini | Anywhere | The eight keys as labelled tiles, the status line and the dials. Drag it by its status line. |

Click a key to press it, as on the deck. Where a skin shows the dials, scroll over one to turn it and click it to press it. Click the deck's name for the next profile. "Needs you" counts keys asking for an answer, failed or done, not the keys that summarise them (Rex Deck's Inbox, Print Deck's Alerts). A key from a plugin that doesn't describe its keys shows its picture.

## How it works

The Stream Deck app runs each plugin as a Node process that talks to it over a local WebSocket. Pocket Deck does the same: its host (`host/`, Node) launches the installed plugins from `~/Library/Application Support/com.elgato.StreamDeck/Plugins`, presents itself as one Stream Deck+, places their actions from the Stream Deck+ profiles they ship, sends them key, dial and touch events, and keeps what they draw.

The host listens on port 47821, on 127.0.0.1 for this Mac's panel and on the Mac's Tailscale addresses for paired Macs, nowhere else. Paired Macs present a token they got for the pairing code; the host keeps only its hash.

The panel (`ui/`) is a page in a transparent web view inside a native, non-activating floating panel (`app/`, Swift), which also watches USB for a Stream Deck+, owns the hotkey and the menu bar item, and receives `pocketdeck://` links. Opening another deck's item works like Stream Deck's own deep links: `pocketdeck://plugins/message/<plugin>/<path>?<query>` reaches that plugin as `didReceiveDeepLink`.

## For plugin authors

- Pocket Deck sets `POCKET_DECK_LINKS=pocketdeck://plugins/message` for the plugins it runs: build deep links from it, defaulting to `streamdeck://plugins/message`, and open other plugins' `streamdeck://plugins/message/` links through it.
- `POCKET_DECK_PUBLISH=0` means the Stream Deck app's copy of your plugin is also running: leave shared state, such as a deck-attention source, to it.
- A dial's name and hint come from its trigger description: the manifest's `Encoder.TriggerDescription`, or `setTriggerDescription` per dial. Keep `Rotate` short (about 14 characters): it's the name.
- Pocket Deck draws key images (`setImage`) and the strip's `full-canvas` feedback item; it ignores titles and has no property inspector.
- For the skins, describe each key and dial right after drawing it, only when the description changed: send `sendToPropertyInspector` with the payload `{ pocketDeck: { glance } }` for that action's context. A key's glance is `{ tag, title, state, detail?, tone, glyph, icon?, blink?, summary? }`; `null` for a key you leave blank. `tone` is one of working, done, blocked, error, idle, empty, actions, off, info; `icon` is a `part` (`image`: a base64 data URL, else `color`), a `progress` ring (`value` 0–1) around one, a `printer`, or a `spool` (`color` `#rrggbb`, `level` 0–1 or null). A dial's glance is `{ line }`, its part of the status line. Pocket Deck ignores glances it can't validate and logs them once.
- To run under Pocket Deck, a plugin must be a Node plugin (`CodePath` ending in `.js`) with a Stream Deck+ profile (`Profiles`, `DeviceType` 7). Pocket Deck shows that profile's current page.

The plugins it hosts are kept in `~/Library/Application Support/Pocket Deck/config.json`, which the Plugins menu writes:

```json
{ "plugins": ["me.alexcarvalho.printdeck", "me.alexcarvalho.rexdeck"] }
```

## Development

Needs Node 24 and Swift 6 (Xcode or the command-line tools).

```sh
npm install
npm run typecheck
npm test                  # the host against a fake plugin, and pairing
sh scripts/install.sh     # build, install as ~/Applications/Pocket Deck.app, start
```

`sh scripts/release.sh` builds `build/Pocket Deck-<version>.dmg`. With `POCKET_DECK_SIGN_IDENTITY` (a "Developer ID Application" identity) and `POCKET_DECK_NOTARY_PROFILE` (a `xcrun notarytool store-credentials` profile) set, it signs with the hardened runtime, notarizes and staples; without them it signs ad hoc, for testing only.

Logs: `~/Library/Logs/Pocket Deck.log` (app, host and plugin output). State: `~/Library/Application Support/Pocket Deck/state.json`. `mockup/` holds the design mockup.

## License

MIT
