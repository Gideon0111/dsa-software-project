import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, clientKey } from "../src/lib/rateLimit.js";

describe("rate limiter", () => {
  test("allows up to max attempts per window, then refuses", () => {
    let t = 0;
    const limiter = createRateLimiter({ max: 3, windowMs: 1000, now: () => t });
    assert.deepEqual([1, 2, 3, 4].map(() => limiter.hit("ip")), [true, true, true, false]);
  });

  test("the window restarts after windowMs", () => {
    let t = 0;
    const limiter = createRateLimiter({ max: 1, windowMs: 1000, now: () => t });
    assert.equal(limiter.hit("ip"), true);
    assert.equal(limiter.hit("ip"), false);
    t = 1000;
    assert.equal(limiter.hit("ip"), true);
  });

  test("keys are independent", () => {
    let t = 0;
    const limiter = createRateLimiter({ max: 1, windowMs: 1000, now: () => t });
    assert.equal(limiter.hit("a"), true);
    assert.equal(limiter.hit("b"), true);
    assert.equal(limiter.hit("a"), false);
  });

  test("rejects a nonsensical configuration", () => {
    assert.throws(() => createRateLimiter({ max: 0, windowMs: 1000 }));
    assert.throws(() => createRateLimiter({ max: 1, windowMs: 0 }));
  });

  test("the client key is the socket address, not a client-supplied header", () => {
    assert.equal(clientKey({ socket: { remoteAddress: "10.0.0.5" }, headers: { "x-forwarded-for": "1.2.3.4" } }), "10.0.0.5");
    assert.equal(clientKey({}), "unknown");
  });
});
