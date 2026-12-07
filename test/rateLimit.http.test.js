import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/http/app.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createWaitlistService } from "../src/services/waitlistService.js";
import { createAuthService } from "../src/services/authService.js";
import { createCheckinService } from "../src/services/checkinService.js";
import { registerAuthRoutes } from "../src/http/authRoutes.js";
import { registerApiRoutes } from "../src/http/apiRoutes.js";
import { createRateLimiter } from "../src/lib/rateLimit.js";
import { charge, refund } from "../src/lib/mockPaymentGateway.js";
import { authHeaders } from "./apiHelpers.js";

// Login tokens are signed with TOKEN_SECRET; set it the way the other HTTP tests do.
process.env.TOKEN_SECRET ??= "rate-limit-login-secret-0123456789";

// Same wiring as src/server.js, with small limits so the test can reach them.
describe("rate limits over HTTP (same wiring as server.js)", () => {
  let app, base, dir;
  before(async () => {
    // A real SQLite database, because login needs user storage. The in-memory repository has none.
    dir = mkdtempSync(path.join(tmpdir(), "ratelimit-"));
    const repository = createSqliteRepository(path.join(dir, "t.sqlite"));
    const eventService = createEventService(repository);
    const waitlistService = createWaitlistService(repository);
    const bookingService = createBookingService(repository, { charge, refund }, { waitlistService });
    const authService = createAuthService(repository);
    const checkinService = createCheckinService(repository, { secret: "rate-limit-ticket-secret-0123456789" });
    const loginLimiter = createRateLimiter({ max: 2, windowMs: 60_000 });
    const checkinLimiter = createRateLimiter({ max: 2, windowMs: 60_000 });
    app = createApp({
      publicDir: "/tmp",
      maxBodyBytes: 1000,
      registerRoutes(router) {
        registerAuthRoutes(router, authService, { loginLimiter });
        registerApiRoutes(router, eventService, bookingService, waitlistService, { checkinService, checkinLimiter });
      },
    });
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${app.address().port}`;
  });
  after(async () => { await new Promise((resolve) => app.close(resolve)); rmSync(dir, { recursive: true, force: true }); });

  const post = (path, body, headers = {}) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  test("the third login attempt from one address is refused with RATE_LIMITED", async () => {
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const res = await post("/api/auth/login", { email: "nobody@example.com", password: "wrong-password-1" });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [401, 401, 429]);
    const body = await (await post("/api/auth/login", { email: "x@example.com", password: "wrong-password-1" })).json();
    assert.equal(body.error.code, "RATE_LIMITED");
  });

  test("the third check-in attempt is refused with RATE_LIMITED, even before the token is checked", async () => {
    const staff = authHeaders("staff-rl", "staff");
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const res = await post("/api/checkin", { token: "x.y", eventId: "e" }, staff);
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [400, 400, 429]);
  });
});
