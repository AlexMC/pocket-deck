// A minimal Stream Deck plugin for the host tests: it registers, draws when its actions appear, asks to
// switch profile when its key is pressed, and prints every event it receives as one JSON line tagged with its
// plugin UUID. The native test plugin is a shell script that runs this file.

import WebSocket from "ws";

const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const plugin = JSON.parse(arg("-info")).plugin.uuid;
const socket = new WebSocket(`ws://127.0.0.1:${arg("-port")}`);
const send = (message) => socket.send(JSON.stringify(message));

socket.on("open", () => {
  process.stdout.write(`ENV ${JSON.stringify({ plugin, publish: process.env.POCKET_DECK_PUBLISH ?? null, links: process.env.POCKET_DECK_LINKS ?? null, token: process.env.POCKET_DECK_TEST_TOKEN ?? null })}\n`);
  send({ event: arg("-registerEvent"), uuid: arg("-pluginUUID") });
});
socket.on("message", (data) => {
  const message = JSON.parse(String(data));
  process.stdout.write(`EVENT ${JSON.stringify({ ...message, to: plugin })}\n`);
  const { event, action = "", context, payload } = message;
  const appears = event === "willAppear" && payload.controller === "Keypad";
  // The toggle keeps the profile's pictures and titles its own title for the "on" state.
  if (appears && action.endsWith(".toggle")) send({ event: "setTitle", context, payload: { title: "Lit", state: 1 } });
  else if (appears) send({ event: "setImage", context, payload: { image: `data:key/${payload.settings.name}` } });
  // Its glances: one Pocket Deck must refuse (a colour that would break out of the SVG it is drawn into), then a good one.
  const glance = (value) => send({ event: "sendToPropertyInspector", context, payload: { pocketDeck: { glance: value } } });
  if (appears && action.endsWith(".key") && payload.settings.name === "zero") glance(null);
  else if (appears && action.endsWith(".key")) {
    glance({ tag: "fx", title: payload.settings.name, state: "BAD", tone: "done", glyph: "!", icon: { kind: "spool", color: '#fff" onload="x', level: 0.5 } });
    glance({ tag: "fx", title: payload.settings.name, state: "READY", tone: "done", glyph: "✓", icon: { kind: "spool", color: "#a6e3a1", level: null } });
  }
  if (event === "willAppear" && payload.controller === "Encoder") {
    send({ event: "setFeedback", context, payload: { "full-canvas": "data:dial" } });
    // Its own layout, as World Clock has: a value with its own font size, and a second value.
    send({ event: "setFeedbackLayout", context, payload: { layout: "layout.json" } });
    send({ event: "setFeedback", context, payload: { value: { value: "7:40", font: { size: 22 } }, value2: "Lisbon" } });
    send({ event: "setTriggerDescription", context, payload: { rotate: "Spin" } });
    glance({ line: "Spinning" });
  }
  // Its global settings: a "global-set" key saves its own first; both then ask for them.
  if (event === "keyDown" && action.endsWith(".key") && String(payload.settings.name).startsWith("global")) {
    if (payload.settings.name === "global-set") send({ event: "setGlobalSettings", context: arg("-pluginUUID"), payload: { apiKey: "mine" } });
    send({ event: "getGlobalSettings", context: arg("-pluginUUID") });
    return;
  }
  if (event === "keyDown" && action.endsWith(".key")) {
    send({ event: "setSettings", context, payload: { name: "pressed" } });
    send({ event: "switchToProfile", context: "plugin", device: message.device, payload: { profile: "profiles/Two" } });
  }
});
