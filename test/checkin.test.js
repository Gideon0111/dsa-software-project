import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, authHeaders, seedPublishedEvent, seedPaidBooking, seedBooking, TEST_TICKET_SECRET } from "./apiHelpers.js";
import { signTicketToken } from "../src/lib/ticketToken.js";

const DAY = 24 * 60 * 60 * 1000;
let server, json;

async function paidTicket(title, { eventTitle } = {}) {
  const { event, tier } = await seedPublishedEvent(json, "organizer", {
    title,
    startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
    tier: { priceCents: 5000, capacity: 20 },
  });
  const booking = await seedPaidBooking(json, `buyer-${title}`, tier.id, { customerName: "Ada" });
  const res = await json(`/api/bookings/${booking.reference}/ticket`, { headers: authHeaders(`buyer-${title}`) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { event, tier, booking, token: res.body.token, buyer: `buyer-${title}` };
}

const scan = (token, eventId, userId = "staff-1") =>
  json("/api/checkin", { method: "POST", headers: authHeaders(userId, "staff"), body: { token, eventId } });

describe("Build 9: check-in", () => {
  before(async () => {
    server = await startTestServer();
    json = server.json;
  });
  after(async () => { await server.stop(); });

  describe("ticket QR codes", () => {
    test("only the owner gets a QR token, and only for a paid booking", async () => {
      const { event, tier } = await seedPublishedEvent(json, "organizer", {
        title: "QR Owner",
        startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
        tier: { priceCents: 5000, capacity: 5 },
      });
      const pending = await seedBooking(json, "qr-owner", tier.id);
      const notPaid = await json(`/api/bookings/${pending.reference}/ticket`, { headers: authHeaders("qr-owner") });
      assert.equal(notPaid.status, 409);

      const paid = await seedPaidBooking(json, "qr-owner-2", tier.id);
      const stranger = await json(`/api/bookings/${paid.reference}/ticket`, { headers: authHeaders("someone-else") });
      assert.equal(stranger.status, 404);
      const owner = await json(`/api/bookings/${paid.reference}/ticket`, { headers: authHeaders("qr-owner-2") });
      assert.equal(owner.status, 200);
      assert.equal(typeof owner.body.token, "string");
    });

    test("the QR token contains no customer name", async () => {
      const t = await paidTicket("No Name In Code");
      assert.ok(!t.token.includes("Ada"));
      assert.ok(!Buffer.from(t.token.split(".")[0], "base64url").toString().includes("Ada"));
    });
  });

  describe("scanning at the door", () => {
    test("a paid ticket for this event is admitted and the time is recorded", async () => {
      const t = await paidTicket("Admit Me");
      const res = await scan(t.token, t.event.id);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.admitted, true);
      assert.equal(res.body.booking.reference, t.booking.reference);
      assert.ok(res.body.booking.checkedInAt);
    });

    test("a second scan is rejected as a duplicate and shows when the first scan happened", async () => {
      const t = await paidTicket("Twice");
      const first = await scan(t.token, t.event.id);
      assert.equal(first.status, 200);
      const second = await scan(t.token, t.event.id);
      assert.equal(second.status, 409);
      assert.equal(second.body.error.code, "DUPLICATE_SCAN");
      assert.ok(second.body.error.message.includes(first.body.booking.checkedInAt), second.body.error.message);
    });

    test("a forged token is rejected as invalid", async () => {
      const t = await paidTicket("Forge Me");
      const [, sig] = t.token.split(".");
      const fake = Buffer.from(JSON.stringify({ r: t.booking.reference, i: "x" })).toString("base64url");
      const res = await scan(`${fake}.${sig}`, t.event.id);
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, "INVALID_TICKET");
    });

    test("a token signed with the wrong secret is rejected", async () => {
      const t = await paidTicket("Wrong Key");
      const forged = signTicketToken({ reference: t.booking.reference, issuedAt: "x" }, "some-other-secret-value-123");
      const res = await scan(forged, t.event.id);
      assert.equal(res.body.error.code, "INVALID_TICKET");
    });

    test("a valid code for a different event is rejected", async () => {
      const a = await paidTicket("Event A");
      const b = await seedPublishedEvent(json, "organizer", {
        title: "Event B",
        startsAt: new Date(Date.now() + 31 * DAY).toISOString(),
        tier: { priceCents: 5000, capacity: 5 },
      });
      const res = await scan(a.token, b.event.id);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "WRONG_EVENT");
    });

    test("a cancelled ticket's code is rejected", async () => {
      const t = await paidTicket("Cancelled Then Scanned");
      const cancel = await json(`/api/bookings/${t.booking.reference}/cancel`, { method: "POST", headers: authHeaders(t.buyer) });
      assert.equal(cancel.status, 200);
      const res = await scan(t.token, t.event.id);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "TICKET_NOT_VALID");
    });

    test("a valid code for a booking that was never paid is rejected", async () => {
      const { event, tier } = await seedPublishedEvent(json, "organizer", {
        title: "Unpaid Scan",
        startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
        tier: { priceCents: 5000, capacity: 5 },
      });
      const pending = await seedBooking(json, "unpaid-buyer", tier.id);
      const { signTicketToken: sign } = await import("../src/lib/ticketToken.js");
      const token = sign({ reference: pending.reference, issuedAt: "x" }, TEST_TICKET_SECRET);
      const res = await scan(token, event.id);
      assert.equal(res.body.error.code, "TICKET_NOT_VALID");
    });

    test("a code for a booking that does not exist is rejected as invalid", async () => {
      const { event } = await seedPublishedEvent(json, "organizer", {
        title: "Ghost Booking",
        startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
        tier: { priceCents: 5000, capacity: 5 },
      });
      const { signTicketToken: sign } = await import("../src/lib/ticketToken.js");
      const token = sign({ reference: "NOSUCH1", issuedAt: "x" }, TEST_TICKET_SECRET);
      const res = await scan(token, event.id);
      assert.equal(res.body.error.code, "INVALID_TICKET");
    });

    test("an attendee cannot scan tickets", async () => {
      const t = await paidTicket("Attendee Scan");
      const res = await json("/api/checkin", { method: "POST", headers: authHeaders("attendee-x", "attendee"), body: { token: t.token, eventId: t.event.id } });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "FORBIDDEN");
    });

    test("a scan without an event is rejected as a validation error", async () => {
      const t = await paidTicket("No Event");
      const res = await scan(t.token, "");
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, "VALIDATION");
    });

    test("two staff scanning the same ticket at the same moment: exactly one is admitted", async () => {
      const t = await paidTicket("Simultaneous");
      const results = await Promise.all([
        scan(t.token, t.event.id, "staff-a"),
        scan(t.token, t.event.id, "staff-b"),
      ]);
      const admitted = results.filter((r) => r.status === 200).length;
      const refused = results.filter((r) => r.status === 409 && r.body.error.code === "DUPLICATE_SCAN").length;
      assert.equal(admitted, 1, JSON.stringify(results.map((r) => r.status)));
      assert.equal(refused, 1);
    });
  });
});
