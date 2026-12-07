import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../src/http/app.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createWaitlistService } from "../src/services/waitlistService.js";
import { createAuthService } from "../src/services/authService.js";
import { createCheckinService } from "../src/services/checkinService.js";
import { registerAuthRoutes } from "../src/http/authRoutes.js";
import { registerApiRoutes } from "../src/http/apiRoutes.js";
import { charge, refund } from "../src/lib/mockPaymentGateway.js";

process.env.TOKEN_SECRET ??= "accounts-login-secret-0123456789";
const PW = "Sm0ke-Test-Pass!1";

describe("account rules: staff cannot self-register", () => {
  let app, base, dir, auth, repo;
  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "accounts-"));
    repo = createSqliteRepository(path.join(dir, "t.sqlite"));
    const eventService = createEventService(repo);
    const waitlistService = createWaitlistService(repo);
    const bookingService = createBookingService(repo, { charge, refund }, { waitlistService });
    auth = createAuthService(repo);
    const checkinService = createCheckinService(repo, { secret: "accounts-ticket-secret-0123456789" });
    app = createApp({
      publicDir: "/tmp",
      maxBodyBytes: 1000,
      registerRoutes(router) {
        registerAuthRoutes(router, auth);
        registerApiRoutes(router, eventService, bookingService, waitlistService, { checkinService });
      },
    });
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${app.address().port}`;
  });
  after(async () => {
    await new Promise((resolve) => app.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (p, body, headers = {}) =>
    fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  test("public sign-up as staff is refused, and no account is created", async () => {
    const res = await post("/api/auth/signup", { email: "intruder@example.com", password: PW, role: "staff" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, "FORBIDDEN");
    assert.equal(await repo.getUserByEmail("intruder@example.com"), null);
  });

  test("public sign-up as attendee and organizer still works", async () => {
    assert.equal((await post("/api/auth/signup", { email: "fan@example.com", password: PW, role: "attendee" })).status, 201);
    assert.equal((await post("/api/auth/signup", { email: "host@example.com", password: PW, role: "organizer" })).status, 201);
  });

  test("a self-registered attendee cannot read the staff dashboard data", async () => {
    const { token } = await auth.signup({ email: "nosy@example.com", password: PW, role: "attendee" });
    const res = await fetch(`${base}/api/bookings/all`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 403);
  });

  test("the admin path creates a working staff account", async () => {
    const { user } = await auth.createManagedAccount({ email: "tutor1@example.com", password: PW, role: "staff" });
    assert.equal(user.role, "staff");
    const login = await post("/api/auth/login", { email: "tutor1@example.com", password: PW });
    assert.equal(login.status, 200);
    const body = await login.json();
    assert.equal(body.user.role, "staff");
    const res = await fetch(`${base}/api/bookings/all`, { headers: { Authorization: `Bearer ${body.token}` } });
    assert.equal(res.status, 200);
  });

  test("the admin path refuses a duplicate email", async () => {
    await assert.rejects(auth.createManagedAccount({ email: "tutor1@example.com", password: PW, role: "staff" }), (e) => e.code === "EMAIL_TAKEN");
  });

  test("a staff token forged with a different secret is rejected", async () => {
    const { createHmac } = await import("node:crypto");
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const header = b64({ alg: "HS256", typ: "JWT" });
    const payload = b64({ userId: "forged", role: "staff", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const signature = createHmac("sha256", "not-the-real-login-secret").update(`${header}.${payload}`).digest("base64url");
    const res = await fetch(`${base}/api/bookings/all`, { headers: { Authorization: `Bearer ${header}.${payload}.${signature}` } });
    assert.equal(res.status, 401, "a token with a bad signature must not grant staff access");
  });
});
