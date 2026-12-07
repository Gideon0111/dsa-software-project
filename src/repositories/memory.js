import { DomainError, ErrorCode } from "../domain/errors.js";
import { EventStatus } from "../domain/inventory.js";
import { BookingState } from "../domain/bookingStateMachine.js";
import { newId, normalizeReference } from "../domain/ids.js";

function notFound(kind, id) {
  throw new DomainError(ErrorCode.NOT_FOUND, `${kind} not found: ${id}`, { [kind]: id });
}

export function createMemoryRepository() {
  const events = new Map();
  const tiers = new Map();
  const bookings = new Map();
  const waitlistEntries = new Map();
  const waitlistOffers = new Map();
  let waitlistSequence = 0;

  async function findEventByDetails({ title, city, venue, startsAt }) {
    const key = (value) => String(value).trim().toLowerCase();
    const found = [...events.values()].find((e) =>
      key(e.title) === key(title) && key(e.city) === key(city) && key(e.venue) === key(venue) && e.startsAt === startsAt);
    return found ? { ...found } : null;
  }

  // Synchronous check-and-set: no await between the read and the write, so
  // concurrent calls on the same booking cannot both succeed.
  async function markBookingCheckedIn(reference, checkedInAt) {
    const booking = bookings.get(reference);
    if (!booking || booking.status !== BookingState.PAID) return false;
    booking.status = BookingState.CHECKED_IN;
    booking.checkedInAt = checkedInAt;
    return true;
  }

  async function declineWaitlistOffer(offerId) {
    const offer = waitlistOffers.get(offerId);
    if (!offer || offer.status !== "offered") return false;
    offer.status = "expired";
    return true;
  }

  async function createEvent({ title, city, venue, startsAt, organizerId }) {
    const id = newId();
    const event = {
      id,
      title,
      city,
      venue,
      startsAt,
      organizerId,
      status: EventStatus.DRAFT,
      tierIds: [],
    };
    events.set(id, event);
    return { ...event };
  }

  async function getEvent(id) {
    const event = events.get(id);
    if (!event) notFound("Event", id);
    return { ...event };
  }

  async function updateEvent(id, updates) {
    const event = events.get(id);
    if (!event) notFound("Event", id);
    Object.assign(event, updates);
    return { ...event };
  }

  async function listEvents({ publishedOnly = true, organizerId } = {}) {
    const summaries = [];
    for (const event of events.values()) {
      if (publishedOnly && event.status !== EventStatus.PUBLISHED) continue;
      if (organizerId && event.organizerId !== organizerId) continue;
      let minPriceCents = null;
      let seatsAvailable = 0;
      for (const tierId of event.tierIds) {
        const tier = tiers.get(tierId);
        if (tier) {
          if (minPriceCents === null || tier.priceCents < minPriceCents) {
            minPriceCents = tier.priceCents;
          }
          seatsAvailable += tier.capacity - tier.sold;
        }
      }
      summaries.push({
        id: event.id,
        title: event.title,
        city: event.city,
        venue: event.venue,
        startsAt: event.startsAt,
        status: event.status,
        minPriceCents,
        seatsAvailable,
        tierCount: event.tierIds.length,
      });
    }
    return summaries;
  }

  async function createTier(eventId, { name, priceCents, capacity }) {
    const event = events.get(eventId);
    if (!event) notFound("Event", eventId);
    const id = newId();
    const tier = {
      id,
      eventId,
      name,
      priceCents,
      capacity,
      sold: 0,
      waitlist: { entries: [] },
    };
    tiers.set(id, tier);
    event.tierIds.push(id);
    return { ...tier };
  }

  async function getTier(id) {
    const tier = tiers.get(id);
    if (!tier) notFound("Ticket tier", id);
    return { ...tier };
  }

  async function listTiers(eventId) {
    const event = events.get(eventId);
    if (!event) notFound("Event", eventId);
    return event.tierIds
      .map((id) => tiers.get(id))
      .filter(Boolean)
      .map((tier) => ({ ...tier }));
  }

  async function updateTier(id, updates) {
    const tier = tiers.get(id);
    if (!tier) notFound("Ticket tier", id);
    Object.assign(tier, updates);
    return { ...tier };
  }

  async function createBooking({ reference, eventId, tierId, customerName, quantity, totalCents, userId }) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    const activeOfferSeats = [...waitlistOffers.values()]
      .filter((offer) => offer.tierId === tierId && offer.status === "offered")
      .reduce((sum, offer) => sum + offer.quantity, 0);
    const available = tier.capacity - tier.sold - activeOfferSeats;
    if (quantity > available) {
      throw new DomainError(ErrorCode.SOLD_OUT, `Only ${available} ticket(s) remain in tier "${tierId}"`, { tierId, requested: quantity, available });
    }

    const normalizedRef = normalizeReference(reference);
    if (bookings.has(normalizedRef)) {
      throw new DomainError(ErrorCode.CONFLICT, `Booking reference already exists: ${normalizedRef}`, { reference: normalizedRef });
    }

    const createdAt = new Date().toISOString();
    const booking = {
      id: newId(),
      reference: normalizedRef,
      eventId,
      tierId,
      customerName,
      quantity,
      totalCents,
      status: BookingState.PENDING,
      userId,
      createdAt,
      cancelledAt: null,
      paymentInProgress: false,
      paidCents: 0,
      refundedCents: 0,
      paidAt: null, checkedInAt: null,
      expiresAt: new Date(Date.parse(createdAt) + 10 * 60 * 1000).toISOString(),
    };
    bookings.set(normalizedRef, booking);

    tier.sold += quantity;

    return { ...booking };
  }

  async function getBooking(reference) {
    const booking = bookings.get(reference);
    if (!booking) notFound("Booking", reference);
    return { ...booking };
  }

  async function updateBooking(reference, updates, expectedStatus) {
    const booking = bookings.get(reference);
    if (!booking) notFound("Booking", reference);

    // Compare-and-set: only transition if the current status matches.
    if ((expectedStatus !== undefined && booking.status !== expectedStatus) || (booking.paymentInProgress && updates.status)) {
      throw new DomainError(
        ErrorCode.INVALID_TRANSITION,
        `The booking is already ${booking.status}`,
        { reference, from: booking.status, to: updates.status },
      );
    }

    Object.assign(booking, updates);
    return { ...booking };
  }

  // Claim payment before contacting the gateway. Expiry and payment therefore
  // compete on one synchronous compare-and-set in this repository.
  async function claimBookingForPayment(reference, nowMs, holdMs) {
    const booking = bookings.get(reference);
    if (!booking) notFound("Booking", reference);
    if (booking.status !== BookingState.PENDING || booking.paymentInProgress) {
      throw new DomainError(ErrorCode.INVALID_TRANSITION, `The booking is already ${booking.status}`, { reference, status: booking.status });
    }
    if (nowMs >= Date.parse(booking.createdAt) + holdMs) {
      throw new DomainError(ErrorCode.BOOKING_EXPIRED, "This booking has expired. Please book again.", { reference });
    }
    booking.paymentInProgress = true;
    return { ...booking };
  }

  async function completePaymentAttempt(reference, succeeded, paidAt) {
    const booking = bookings.get(reference);
    if (!booking) notFound("Booking", reference);
    if (booking.status !== BookingState.PENDING || !booking.paymentInProgress) {
      throw new DomainError(ErrorCode.INVALID_TRANSITION, "No active payment attempt exists", { reference });
    }
    booking.paymentInProgress = false;
    if (succeeded) {
      booking.status = BookingState.PAID;
      booking.paidCents = booking.totalCents;
      booking.paidAt = paidAt;
    }
    return { ...booking };
  }

  // One atomic operation: transition the booking and release its inventory.
  async function transitionBookingAndReleaseSeats(reference, updates, expectedStatus) {
    const booking = bookings.get(reference);
    if (!booking) notFound("Booking", reference);
    if (booking.status !== expectedStatus || booking.paymentInProgress) {
      throw new DomainError(ErrorCode.INVALID_TRANSITION, `The booking is already ${booking.status}`, { reference, from: booking.status, to: updates.status });
    }
    const tier = tiers.get(booking.tierId);
    if (!tier || tier.sold < booking.quantity) {
      throw new DomainError(ErrorCode.INVALID_STATE, "Booking inventory cannot be released safely", { reference, tierId: booking.tierId });
    }
    tier.sold -= booking.quantity;
    const { refundedCents = 0, ...rest } = updates;
    Object.assign(booking, rest);
    booking.refundedCents += refundedCents;
    return { ...booking };
  }

  async function releaseSeats(tierId, quantity) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    if (tier.sold < quantity) {
      throw new DomainError(
        ErrorCode.INVALID_STATE,
        `Cannot release ${quantity} seats: tier "${tierId}" only has ${tier.sold} sold`,
        { tierId, sold: tier.sold, requested: quantity },
      );
    }
    tier.sold -= quantity;
    return { ...tier };
  }

  async function peekWaitlist(tierId) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    const next = [...waitlistEntries.values()]
      .filter((entry) => entry.tierId === tierId)
      .sort((a, b) => (Date.parse(a.joinedAt) - Date.parse(b.joinedAt)) || (a.sequence - b.sequence))[0];
    if (!next) return undefined;
    const { sequence, ...entry } = next;
    return { ...entry };
  }

  async function getWaitlistEntries(tierId) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    return [...waitlistEntries.values()]
      .filter((e) => e.tierId === tierId)
      .sort((a, b) => (Date.parse(a.joinedAt) - Date.parse(b.joinedAt)) || (a.sequence - b.sequence))
      .map(({ sequence, ...entry }) => ({ ...entry }));
  }

  async function createWaitlistEntry({ tierId, userId, name, quantity }) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    const heldSeats = [...waitlistOffers.values()]
      .filter((offer) => offer.tierId === tierId && offer.status === "offered")
      .reduce((sum, offer) => sum + offer.quantity, 0);
    const available = tier.capacity - tier.sold - heldSeats;
    if (available > 0) {
      throw new DomainError(ErrorCode.NOT_SOLD_OUT, `There are still ${available} ticket(s) available`, { tierId, available });
    }

    const existing = [...waitlistEntries.values()].find((e) => e.tierId === tierId && e.userId === userId);
    if (existing) {
      throw new DomainError(ErrorCode.ALREADY_ON_WAITLIST, `You are already on the waitlist for "${tier.name}"`, { tierId, userId });
    }

    const entry = {
      id: newId(),
      tierId,
      userId,
      name,
      quantity,
      joinedAt: new Date().toISOString(),
      sequence: ++waitlistSequence,
    };
    waitlistEntries.set(entry.id, entry);
    return { ...entry };
  }

  async function getActiveOfferSeats(tierId) {
    let total = 0;
    for (const offer of waitlistOffers.values()) {
      if (offer.tierId === tierId && offer.status === "offered") total += offer.quantity;
    }
    return total;
  }

  async function offerNextWaitlistEntry(tierId, expiresAt) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    const next = [...waitlistEntries.values()]
      .filter((entry) => entry.tierId === tierId)
      .sort((a, b) => (Date.parse(a.joinedAt) - Date.parse(b.joinedAt)) || (a.sequence - b.sequence))[0];
    if (!next) return null;
    const held = [...waitlistOffers.values()].filter((offer) => offer.tierId === tierId && offer.status === "offered").reduce((sum, offer) => sum + offer.quantity, 0);
    if (tier.capacity - tier.sold - held < next.quantity) return null;
    const offer = {
      id: newId(), tierId, userId: next.userId, quantity: next.quantity,
      status: "offered", offeredAt: new Date().toISOString(), expiresAt, acceptedAt: null,
    };
    waitlistOffers.set(offer.id, offer);
    waitlistEntries.delete(next.id);
    const { sequence, ...entry } = next;
    return { offer: { ...offer }, nextInLine: { ...entry } };
  }

  async function acceptWaitlistOfferAndCreateBooking({ offerId, reference, customerName, now }) {
    const offer = waitlistOffers.get(offerId);
    if (!offer || offer.status !== "offered") return null;
    if (Date.parse(offer.expiresAt) <= now) {
      offer.status = "expired";
      return null;
    }
    const tier = tiers.get(offer.tierId);
    if (!tier) notFound("Ticket tier", offer.tierId);
    const normalizedRef = normalizeReference(reference);
    if (bookings.has(normalizedRef)) throw new DomainError(ErrorCode.CONFLICT, `Booking reference already exists: ${normalizedRef}`, { reference: normalizedRef });
    if (tier.sold + offer.quantity > tier.capacity) {
      throw new DomainError(ErrorCode.INVALID_STATE, "The reserved waitlist seats are no longer available", { offerId, tierId: tier.id });
    }
    const createdAt = new Date(now).toISOString();
    const booking = {
      id: newId(), reference: normalizedRef, eventId: tier.eventId, tierId: tier.id,
      customerName, quantity: offer.quantity, totalCents: tier.priceCents * offer.quantity,
      status: BookingState.PENDING, userId: offer.userId, createdAt, cancelledAt: null,
      paymentInProgress: false, paidCents: 0, refundedCents: 0, paidAt: null, checkedInAt: null, expiresAt: new Date(now + 10 * 60 * 1000).toISOString(),
    };
    offer.status = "accepted";
    offer.acceptedAt = createdAt;
    bookings.set(normalizedRef, booking);
    tier.sold += offer.quantity;
    return { booking: { ...booking }, offer: { ...offer } };
  }


  async function getWaitlistOffer(offerId) {
    const offer = waitlistOffers.get(offerId);
    return offer ? { ...offer } : null;
  }

  async function listUserActiveOffers(userId, nowMs) {
    const now = new Date(nowMs).toISOString();
    return [...waitlistOffers.values()]
      .filter((o) => o.userId === userId && o.status === "offered" && o.expiresAt > now)
      .sort((a, b) => new Date(a.offeredAt) - new Date(b.offeredAt))
      .map((o) => ({ ...o }));
  }

  async function listExpiredOffers(nowMs) {
    const now = new Date(nowMs).toISOString();
    return [...waitlistOffers.values()]
      .filter((o) => o.status === "offered" && o.expiresAt <= now)
      .sort((a, b) => new Date(a.offeredAt) - new Date(b.offeredAt))
      .map((o) => ({ ...o }));
  }


  async function expireWaitlistOffer(offerId, nowMs = Date.now()) {
    const offer = waitlistOffers.get(offerId);
    if (!offer || offer.status !== "offered" || Date.parse(offer.expiresAt) > nowMs) return null;
    offer.status = "expired";
    return { ...offer };
  }

  async function listBookingsByUser(userId) {
    const summaries = [];
    for (const booking of bookings.values()) {
      if (booking.userId === userId) {
        summaries.push({ ...booking });
      }
    }
    return summaries;
  }

  async function listAllBookings() {
    return [...bookings.values()].map((booking) => ({ ...booking }));
  }

  return Object.freeze({
    findEventByDetails,
    markBookingCheckedIn,
    declineWaitlistOffer,
    createEvent,
    getEvent,
    updateEvent,
    listEvents,
    createTier,
    getTier,
    listTiers,
    updateTier,
    createBooking,
    getBooking,
    updateBooking,
    claimBookingForPayment,
    completePaymentAttempt,
    transitionBookingAndReleaseSeats,
    peekWaitlist,
    getWaitlistEntries,
    createWaitlistEntry,
    getActiveOfferSeats,
    offerNextWaitlistEntry,
    acceptWaitlistOfferAndCreateBooking,
    getWaitlistOffer,
    listUserActiveOffers,
    listExpiredOffers,
    expireWaitlistOffer,
    listBookingsByUser,
    listAllBookings,
    releaseSeats,
  });
}