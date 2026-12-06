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

    const normalizedRef = normalizeReference(reference);
    if (bookings.has(normalizedRef)) {
      throw new DomainError(ErrorCode.CONFLICT, `Booking reference already exists: ${normalizedRef}`, { reference: normalizedRef });
    }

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
      createdAt: new Date().toISOString(),
      cancelledAt: null,
      expiresAt: new Date().toISOString(),  // 10-minute hold from creation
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
    if (expectedStatus !== undefined && booking.status !== expectedStatus) {
      throw new DomainError(
        ErrorCode.INVALID_TRANSITION,
        `The booking is already ${booking.status}`,
        { reference, from: booking.status, to: updates.status },
      );
    }

    Object.assign(booking, updates);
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
    if (!tier || !tier.waitlist || tier.waitlist.entries.length === 0) return undefined;
    return tier.waitlist.entries[0];
  }

  async function getWaitlistEntries(tierId) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    return [...waitlistEntries.values()].filter((e) => e.tierId === tierId).sort((a, b) => new Date(a.joinedAt) - new Date(b.joinedAt));
  }

  async function createWaitlistEntry({ tierId, userId, name, quantity }) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);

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

  async function createWaitlistOffer({ tierId, userId, quantity, expiresAt }) {
    const tier = tiers.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);

    const offer = {
      id: newId(),
      tierId,
      userId,
      quantity,
      status: "offered",
      offeredAt: new Date().toISOString(),
      expiresAt,
      acceptedAt: null,
    };
    waitlistOffers.set(offer.id, offer);
    return { ...offer };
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

  async function acceptWaitlistOffer(offerId) {
    const offer = waitlistOffers.get(offerId);
    if (!offer) return null;
    if (offer.status !== "offered") return { ...offer };

    offer.status = "accepted";
    offer.acceptedAt = new Date().toISOString();
    return { ...offer };
  }

  async function expireWaitlistOffer(offerId) {
    const offer = waitlistOffers.get(offerId);
    if (!offer) return null;
    if (offer.status !== "offered") return { ...offer };

    offer.status = "expired";
    return { ...offer };
  }

  async function deleteWaitlistEntry(entryId) {
    if (!waitlistEntries.has(entryId)) return false;
    waitlistEntries.delete(entryId);
    return true;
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
    peekWaitlist,
    getWaitlistEntries,
    createWaitlistEntry,
    getActiveOfferSeats,
    createWaitlistOffer,
    getWaitlistOffer,
    listUserActiveOffers,
    listExpiredOffers,
    acceptWaitlistOffer,
    expireWaitlistOffer,
    deleteWaitlistEntry,
    listBookingsByUser,
    listAllBookings,
    releaseSeats,
  });
}