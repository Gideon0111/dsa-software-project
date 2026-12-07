import { clientKey } from "../lib/rateLimit.js";
import { requireUser, requireRole } from "./guards.js";
import { clock } from "../lib/clock.js";
import { calculateRefundDetails } from "../domain/refundPolicy.js";
import { ErrorCode, DomainError } from "../domain/errors.js";
import { BookingState } from "../domain/bookingStateMachine.js";

//Register authentication routes on the router.
//Auth routes (signup, login, me) are registered separately via registerAuthRoutes().
export function registerApiRoutes(router, eventService, bookingService, waitlistService, { checkinService, checkinLimiter } = {}) {
  // ── Events ──
  router.post("/api/events", async ({ req, body }) => {
    requireUser(req);
    requireRole("organizer")(req);
    const event = await eventService.createEvent({
      ...body,
      organizerId: req.user.id,
    });
    return { status: 201, body: { event } };
  });

  router.post("/api/events/:id/tiers", async ({ req, params, body }) => {
    requireUser(req);
    requireRole("organizer")(req);
    const tier = await eventService.addTier(params.id, body, req.user.id);
    return { status: 201, body: { tier } };
  });

  router.post("/api/events/:id/publish", async ({ req, params }) => {
    requireUser(req);
    requireRole("organizer")(req);
    const event = await eventService.publishEvent(params.id, req.user.id);
    return { status: 200, body: { event } };
  });

  router.post("/api/events/:id/unpublish", async ({ req, params }) => {
    requireUser(req);
    requireRole("organizer")(req);
    const event = await eventService.unpublishEvent(params.id, req.user.id);
    return { status: 200, body: { event } };
  });

  router.get("/api/events", async ({ req, query }) => {
    const criteria = {};
    if (query.has("q")) criteria.q = query.get("q");
    if (query.has("city")) criteria.city = query.get("city");
    if (query.has("from")) criteria.from = query.get("from");
    if (query.has("to")) criteria.to = query.get("to");
    if (query.has("maxPriceCents")) criteria.maxPriceCents = Number(query.get("maxPriceCents"));
    if (query.get("onlyAvailable") === "true") criteria.onlyAvailable = true;
    const sortBy = query.get("sortBy") || "date";

    if (query.get("mine") === "true") {
      requireUser(req);
      requireRole("organizer")(req);

      criteria.organizerId = req.user.id;
      criteria.publishedOnly = false;
    }

    // Paging is opt-in (?page=2&pageSize=12), so callers that do not ask for it still get the full list.
    if (query.has("page") || query.has("pageSize")) {
      const pageParams = {};
      if (query.has("page")) pageParams.page = Number(query.get("page"));
      if (query.has("pageSize")) pageParams.pageSize = Number(query.get("pageSize"));
      return { status: 200, body: await eventService.searchEventsPage(criteria, sortBy, pageParams) };
    }

    const events = await eventService.searchEvents(criteria, sortBy);
    return { status: 200, body: { events } };
  });

  //Single event with its tiers (the frontend's getEvent() calls this).
  router.get("/api/events/:id", async ({ params }) => {
    const event = await eventService.getEventDetail(params.id);
    return { status: 200, body: { event } };
  });

  // ── Bookings ──
  router.get("/api/bookings", async ({ req }) => {
    requireUser(req);
    const bookings = await bookingService.listUserBookings(req.user.id);
    return {
      status: 200,
      body: { bookings },
    };
  });

  router.post("/api/bookings", async ({ req, body }) => {
    requireUser(req);
    const booking = await bookingService.bookTickets({
      ...body,
      userId: req.user.id,
    });
    return { status: 201, body: { booking } };
  });

  router.post("/api/bookings/:reference/pay", async ({ req, params, body }) => {
    requireUser(req);
    const booking = await bookingService.payBooking(params.reference, req.user.id, {
      shouldDecline: body?.shouldDecline === true,
    });
    return { status: 200, body: { booking } };
  });

  router.post("/api/bookings/:reference/cancel", async ({ req, params }) => {
    requireUser(req);
    const result = await bookingService.cancelBooking(params.reference, req.user.id);
    return { status: 200, body: result };
  });

  // Read-only cancellation quote: returns the refund amount and percentage
  // without modifying any state. Verifies ownership before returning data.
  router.get("/api/bookings/:reference/cancellation-quote", async ({ req, params }) => {
    requireUser(req);
    const booking = await bookingService.getBooking(params.reference, req.user.id);
    const tier = await bookingService.getBookingTier(params.reference, req.user.id);
    const event = await bookingService.getBookingEvent(params.reference, req.user.id);

    const now = clock.now();
    let refundAmountCents = 0;
    let percentage = 0;
    let canCancel = true;
    let reason = null;

    if (booking.status === BookingState.PENDING) {
      // An unpaid hold can always be released. No money moved, so no refund.
      canCancel = true;
    } else if (booking.status !== BookingState.PAID) {
      canCancel = false;
      if (booking.status === BookingState.CANCELLED || booking.status === BookingState.REFUNDED) {
        reason = "This booking has already been cancelled.";
      } else if (booking.status === BookingState.CHECKED_IN) {
        reason = "This booking has been checked in and cannot be cancelled.";
      } else {
        reason = "Only paid bookings can be cancelled.";
      }
    } else {
      try {
        // The percentage is the policy tier itself, not derived from the
        // rounded amount (which would show 49% for an odd-cent total).
        ({ refundAmountCents, percentage } = calculateRefundDetails({
          amountCents: booking.totalCents,
          startsAt: event.startsAt,
          now,
        }));
      } catch (error) {
        if (error.code === ErrorCode.EVENT_STARTED) {
          canCancel = false;
          reason = "The event has already started, so no refund is available.";
        } else {
          throw error;
        }
      }
    }

    return {
      status: 200,
      body: {
        reference: booking.reference,
        status: booking.status,
        totalCents: booking.totalCents,
        refundAmountCents,
        percentage,
        canCancel,
        reason,
        eventStartsAt: event.startsAt,
        calculatedAt: new Date(now).toISOString(),
      },
    };
  });

  router.get("/api/bookings/all", async ({ req }) => {
    requireUser(req);
    requireRole("staff")(req);
    const bookings = await bookingService.listAllBookings();
    return { status: 200, body: { bookings } };
  });

  router.get("/api/bookings/:reference", async ({ req, params }) => {
    requireUser(req);
    const booking = await bookingService.getBooking(params.reference, req.user.id);
    return { status: 200, body: { booking } };
  });

  // ── Waitlist ──
  router.post("/api/waitlist", async ({ req, body }) => {
    requireUser(req);
    const { tierId, name, quantity } = body;
    const entry = await waitlistService.joinWaitlist({
      tierId,
      userId: req.user.id,
      name,
      quantity: Number(quantity),
    });
    return { status: 201, body: { entry } };
  });

  router.get("/api/waitlist/offers", async ({ req }) => {
    requireUser(req);
    const offers = await waitlistService.getMyOffers(req.user.id);
    return { status: 200, body: { offers } };
  });

  router.post("/api/waitlist/offers/:offerId/accept", async ({ req, params, body }) => {
    requireUser(req);
    const result = await waitlistService.acceptOffer(params.offerId, req.user.id, {
      customerName: body?.customerName,
    });
    return { status: 200, body: { booking: result.booking, offer: result.offer } };
  });

  router.post("/api/waitlist/offers/:offerId/decline", async ({ req, params }) => {
    requireUser(req);
    const result = await waitlistService.declineOffer(params.offerId, req.user.id);
    return { status: 200, body: result };
  });

  if (checkinService) {
    // Ticket QR code for the booking's owner. Only paid or checked-in tickets have one.
    router.get("/api/bookings/:reference/ticket", async ({ req, params }) => {
      requireUser(req);
      const result = await checkinService.issueTicketToken(params.reference, req.user.id);
      return { status: 200, body: result };
    });

    // Per-event counts for the check-in tab. Staff only.
    router.get("/api/checkin/summary", async ({ req, query }) => {
      requireUser(req);
      requireRole("staff")(req);
      const result = await checkinService.eventSummary(query.get("eventId"));
      return { status: 200, body: result };
    });

    // Door check-in. Staff only; rate limited per address.
    router.post("/api/checkin", async ({ req, body }) => {
      requireUser(req);
      requireRole("staff")(req);
      if (checkinLimiter && !checkinLimiter.hit(clientKey(req))) {
        throw new DomainError(ErrorCode.RATE_LIMITED, "Too many check-in attempts. Wait a moment and try again.");
      }
      const result = await checkinService.checkIn({ token: body?.token, eventId: body?.eventId });
      return { status: 200, body: result };
    });
  }
}