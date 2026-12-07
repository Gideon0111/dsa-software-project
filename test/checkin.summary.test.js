import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, authHeaders, seedPublishedEvent, seedPaidBooking } from "./apiHelpers.js";

const DAY = 24 * 60 * 60 * 1000;
let server, json;

describe("Build 9: check-in summary for the staff tab", () => {
  before(async () => { server = await startTestServer(); json = server.json; });
  after(async () => { await server.stop(); });

  test("counts paid and checked-in tickets for one event, without names or codes", async () => {
    const { event, tier } = await seedPublishedEvent(json, "organizer", {
      title: "Summary Night",
      startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
      tier: { priceCents: 5000, capacity: 20 },
    });
    const a = await seedPaidBooking(json, "sum-a", tier.id, { quantity: 2, customerName: "Secret Name" });
    await seedPaidBooking(json, "sum-b", tier.id, { quantity: 1 });
    const ticket = await json(`/api/bookings/${a.reference}/ticket`, { headers: authHeaders("sum-a") });
    await json("/api/checkin", { method: "POST", headers: authHeaders("staff-s", "staff"), body: { token: ticket.body.token, eventId: event.id } });

    const res = await json(`/api/checkin/summary?eventId=${event.id}`, { headers: authHeaders("staff-s", "staff") });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { eventId: event.id, paidTickets: 3, checkedInTickets: 2 });
    assert.ok(!JSON.stringify(res.body).includes("Secret Name"));
  });

  test("attendees cannot read the summary", async () => {
    const res = await json("/api/checkin/summary?eventId=anything", { headers: authHeaders("someone", "attendee") });
    assert.equal(res.status, 403);
  });

  test("a missing event id is a validation error", async () => {
    const res = await json("/api/checkin/summary", { headers: authHeaders("staff-s", "staff") });
    assert.equal(res.status, 400);
  });
});
