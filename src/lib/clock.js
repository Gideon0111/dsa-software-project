/**
 * Controllable clock.
 *
 * Application code obtains the current time through `clock.now()` so that
 * tests can inject a deterministic "now" instead of relying on real time.
 *
 * By default `clock.now()` returns `Date.now()`. Call `setNow(fn)` to replace
 * it (e.g. with a fake clock that returns a fixed timestamp), and `resetNow()`
 * to restore the real clock.
 */
let _now = Date.now;

export const clock = {
  /** Return the current time in milliseconds since the Unix epoch. */
  now() {
    return _now();
  },
};

/** Replace the clock's time source with `fn`. Used by tests. */
export function setNow(fn) {
  _now = fn;
}

/** Restore the real clock (`Date.now`). */
export function resetNow() {
  _now = Date.now;
}