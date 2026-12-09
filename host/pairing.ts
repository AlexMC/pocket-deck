// Pairing other Macs with this station: a six-digit code, shown here and typed there, buys a long-lived
// token. Only tokens' hashes are kept.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Store } from "./store.ts";

const CODE_MS = 10 * 60_000;
const CODE_TRIES = 5;

type Pending = { code: string; expires: number; tries: number };

export class Pairing {
  private pending: Pending | undefined;
  private readonly store: Store;
  private readonly now: () => number;

  constructor(store: Store, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  /** A new code, replacing any earlier one. */
  start(): { code: string; expires: Date } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.pending = { code, expires: this.now() + CODE_MS, tries: 0 };
    return { code, expires: new Date(this.pending.expires) };
  }

  /** The token for a correct, current code; each code works once, and dies after a few wrong tries. */
  redeem(code: string, name: string): string | undefined {
    const pending = this.pending;
    if (!pending || this.now() > pending.expires) return undefined;
    if (!sameText(code.replace(/\s/g, ""), pending.code)) {
      pending.tries += 1;
      if (pending.tries >= CODE_TRIES) this.pending = undefined;
      return undefined;
    }
    this.pending = undefined;
    const token = randomBytes(32).toString("hex");
    this.store.addPaired({ hash: hash(token), name: name.slice(0, 80) || "A Mac", paired: new Date(this.now()).toISOString() });
    return token;
  }

  /** The paired Mac's name for a token, if it is one of ours. */
  verify(token: string | null | undefined): string | undefined {
    if (!token) return undefined;
    const candidate = hash(token);
    return this.store.paired.find((paired) => sameText(paired.hash, candidate))?.name;
  }

  forget(): void {
    this.store.clearPaired();
  }
}

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function sameText(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
