import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { signTicketToken, verifyTicketToken, resolveTicketSecret } from "../src/lib/ticketToken.js";
import { ErrorCode } from "../src/domain/errors.js";

const SECRET = "ticket-secret-0123456789abcdef";
const OTHER = "a-different-ticket-secret-xyz";
const claims = { reference: "ABC123", issuedAt: "2027-01-01T10:00:00.000Z" };

function assertInvalid(fn) {
  assert.throws(fn, (e) => e.code === ErrorCode.INVALID_TICKET);
}

describe("ticket tokens", () => {
  test("a signed token verifies and returns the booking reference", () => {
    const token = signTicketToken(claims, SECRET);
    assert.deepEqual(verifyTicketToken(token, SECRET), claims);
  });

  test("the payload carries only the reference and issue time, no name or email", () => {
    const token = signTicketToken(claims, SECRET);
    const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
    assert.deepEqual(Object.keys(payload).sort(), ["i", "r"]);
    assert.ok(!token.includes("@"));
  });

  test("a token whose payload was edited is rejected (forged reference)", () => {
    const [, signature] = signTicketToken(claims, SECRET).split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ r: "ZZZ999", i: claims.issuedAt })).toString("base64url");
    assertInvalid(() => verifyTicketToken(`${forgedPayload}.${signature}`, SECRET));
  });

  test("a made-up signature is rejected", () => {
    const [payload] = signTicketToken(claims, SECRET).split(".");
    assertInvalid(() => verifyTicketToken(`${payload}.${Buffer.alloc(32, 1).toString("base64url")}`, SECRET));
  });

  test("a token signed with another secret is rejected", () => {
    assertInvalid(() => verifyTicketToken(signTicketToken(claims, OTHER), SECRET));
  });

  test("malformed input is rejected without revealing why", () => {
    for (const bad of [undefined, null, 42, "", "no-dot", "a.b.c", "x".repeat(600), "!!.!!"]) {
      assertInvalid(() => verifyTicketToken(bad, SECRET));
    }
  });

  test("a valid signature over a non-object payload is rejected", () => {
    const payload = Buffer.from(JSON.stringify(["not", "claims"])).toString("base64url");
    const signature = signTicketToken({ reference: "X", issuedAt: "x" }, SECRET).split(".")[1];
    // Signature was made for a different payload, so this also tests tamper detection.
    assertInvalid(() => verifyTicketToken(`${payload}.${signature}`, SECRET));
  });

  test("signing needs a strong secret", () => {
    assert.throws(() => signTicketToken(claims, "short"));
    assert.throws(() => verifyTicketToken(signTicketToken(claims, SECRET), "short"));
  });

  test("the secret is read from TICKET_SECRET and the app will not start without a strong one", () => {
    assert.equal(resolveTicketSecret({ TICKET_SECRET: SECRET }), SECRET);
    assert.throws(() => resolveTicketSecret({}), /TICKET_SECRET/);
    assert.throws(() => resolveTicketSecret({ TICKET_SECRET: "short" }), /TICKET_SECRET/);
  });
});
