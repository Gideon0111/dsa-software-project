/**
 * Fixed-window rate limiter, keyed by client address.
 *
 * `hit(key)` counts one attempt and returns false once the key has used up its
 * allowance for the current window. The window restarts after `windowMs`.
 * State is held in memory, so limits reset when the process restarts.
 */
import { clock } from "./clock.js";

export function createRateLimiter({ max, windowMs, now = () => clock.now() }) {
  if (!Number.isInteger(max) || max < 1) throw new TypeError("max must be a positive integer");
  if (!Number.isInteger(windowMs) || windowMs < 1) throw new TypeError("windowMs must be a positive integer");
  const windows = new Map();

  return Object.freeze({
    hit(key) {
      const time = now();
      let entry = windows.get(key);
      if (!entry || time - entry.start >= windowMs) {
        // Drop expired windows so the map cannot grow without limit.
        for (const [k, v] of windows) if (time - v.start >= windowMs) windows.delete(k);
        entry = { start: time, count: 0 };
        windows.set(key, entry);
      }
      entry.count += 1;
      return entry.count <= max;
    },
  });
}

/** Client key for rate limiting: the socket address, never a client-supplied header. */
export function clientKey(req) {
  return req?.socket?.remoteAddress ?? "unknown";
}
