import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./apiHelpers.js";
import { SECURITY_HEADERS } from "../src/http/securityHeaders.js";

describe("security headers", () => {
  let server;
  before(async () => { server = await startTestServer(); });
  after(async () => { await server.stop(); });

  test("API responses carry the security headers", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/events`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("content-security-policy"), SECURITY_HEADERS["Content-Security-Policy"]);
  });

  test("the policy forbids inline scripts and remote sources", () => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"];
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
    assert.ok(!/script-src[^;]*\*/.test(csp));
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
  });
});
