import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Pairing } from "../host/pairing.ts";
import { Store } from "../host/store.ts";

const root = mkdtempSync(join(tmpdir(), "pocket-deck-pairing-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A pairing on its own store, with a clock the test moves. */
function setup(name: string) {
  const clock = { now: 0 };
  const store = new Store(join(root, name));
  return { clock, store, pairing: new Pairing(store, () => clock.now) };
}

test("a code buys one token, once; the token is remembered across restarts, hashed", () => {
  const { pairing, store } = setup("once");
  const { code } = pairing.start();
  assert.match(code, /^\d{6}$/);
  const token = pairing.redeem(code, "Neo");
  assert.match(token ?? "", /^[0-9a-f]{64}$/);
  assert.equal(pairing.redeem(code, "Neo"), undefined);
  assert.equal(pairing.verify(token), "Neo");
  assert.equal(new Pairing(new Store(join(root, "once"))).verify(token), "Neo");
  assert.equal(pairing.verify("0".repeat(64)), undefined);
  assert.equal(readFileSync(join(root, "once/state.json"), "utf8").includes(token ?? "-"), false);
  pairing.forget();
  assert.equal(pairing.verify(token), undefined);
  assert.equal(store.paired.length, 0);
});

test("codes expire after ten minutes and die after five wrong tries", () => {
  const late = setup("late");
  const { code } = late.pairing.start();
  late.clock.now = 10 * 60_000 + 1;
  assert.equal(late.pairing.redeem(code, "Neo"), undefined);

  const guessed = setup("guessed");
  const real = guessed.pairing.start().code;
  const wrong = real === "000000" ? "000001" : "000000";
  for (let attempt = 0; attempt < 5; attempt++) assert.equal(guessed.pairing.redeem(wrong, "Mallory"), undefined);
  assert.equal(guessed.pairing.redeem(real, "Neo"), undefined);
});
