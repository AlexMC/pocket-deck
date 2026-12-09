// A minimal Stream Deck plugin for the host tests: it registers, draws when its actions appear, asks to
// switch profile when its key is pressed, and prints every event it receives as one JSON line.

import WebSocket from "ws";

const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const socket = new WebSocket(`ws://127.0.0.1:${arg("-port")}`);
const send = (message) => socket.send(JSON.stringify(message));

socket.on("open", () => {
  process.stdout.write(`ENV ${JSON.stringify({ publish: process.env.POCKET_DECK_PUBLISH ?? null, links: process.env.POCKET_DECK_LINKS ?? null })}\n`);
  send({ event: arg("-registerEvent"), uuid: arg("-pluginUUID") });
});
socket.on("message", (data) => {
  const message = JSON.parse(String(data));
  process.stdout.write(`EVENT ${JSON.stringify(message)}\n`);
  const { event, context, payload } = message;
  if (event === "willAppear" && payload.controller === "Keypad") send({ event: "setImage", context, payload: { image: `data:key/${payload.settings.name}` } });
  // Its glances: one Pocket Deck must refuse (a colour that would break out of the SVG it is drawn into), then a good one.
  const glance = (value) => send({ event: "sendToPropertyInspector", context, payload: { pocketDeck: { glance: value } } });
  if (event === "willAppear" && payload.controller === "Keypad" && payload.settings.name === "zero") glance(null);
  else if (event === "willAppear" && payload.controller === "Keypad") {
    glance({ tag: "fx", title: payload.settings.name, state: "BAD", tone: "done", glyph: "!", icon: { kind: "spool", color: '#fff" onload="x', level: 0.5 } });
    glance({ tag: "fx", title: payload.settings.name, state: "READY", tone: "done", glyph: "✓", icon: { kind: "spool", color: "#a6e3a1", level: null } });
  }
  if (event === "willAppear" && payload.controller === "Encoder") {
    send({ event: "setFeedback", context, payload: { "full-canvas": "data:dial" } });
    send({ event: "setTriggerDescription", context, payload: { rotate: "Spin" } });
    glance({ line: "Spinning" });
  }
  if (event === "keyDown") {
    send({ event: "setSettings", context, payload: { name: "pressed" } });
    send({ event: "switchToProfile", context: "plugin", device: message.device, payload: { profile: "profiles/Two" } });
  }
});
