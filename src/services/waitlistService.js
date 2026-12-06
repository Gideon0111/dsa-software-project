import { DomainError, ErrorCode } from "../domain/errors.js";
import { BookingState } from "../domain/bookingStateMachine.js";
import { clock } from "../lib/clock.js";
import { newId, newReference, normalizeReference } from "../domain/ids.js";
import { requireText, requireInteger } from "../domain/validation.js";

// Offer duration in milliseconds (10 minutes).
const OFFER_DURATION_MS = 10 * 60 * 1000;

export function createWaitlistService(repository) {
  async function joinWaitlist({ tierId, userId, name, quantity }) {
    const validTierId = requireText(tierId, "tierId");
    const validName = requireText(name, "name");
    const validQuantity = requireInteger(quantity, "quantity", { min: 1, max: 10 });
    const validUserId = requireText(userId, "userId");
    const tier = await repository.getTier(validTierId);

    // If seats are still available, the attendee should book directly instead.
    // Reject whenever any inventory is available, regardless of requested quantity.
    const heldSeats = await repository.getActiveOfferSeats(validTierId);
    const available = tier.capacity - tier.sold - heldSeats;
    if (available > 0) {
      throw new DomainError(
        ErrorCode.NOT_SOLD_OUT,
        `${available} ticket(s) are still available in "${tier.name}", so book them directly`,
        { tierId: validTierId, requested: validQuantity, available },
      );
    }

    // Check for an existing entry on this tier for this user.
    const existingEntries = await repository.getWaitlistEntries(validTierId);
    const alreadyOn = existingEntries.some((e) => e.userId === validUserId);
    if (alreadyOn) {
      throw new DomainError(
        ErrorCode.ALREADY_ON_WAITLIST,
        `You are already on the waitlist for "${tier.name}"`,
        { tierId: validTierId, userId: validUserId },
      );
    }

    return repository.createWaitlistEntry({
      tierId: validTierId,
      userId: validUserId,
      name: validName,
      quantity: validQuantity,
    });
  }

  async function getMyOffers(userId) {
    const now = clock.now();
    return repository.listUserActiveOffers(userId, now);
  }

  async function acceptOffer(offerId, userId) {
    const offer = await repository.getWaitlistOffer(offerId);
    if (!offer) {
      throw new DomainError(ErrorCode.NOT_FOUND, `Waitlist offer not found: ${offerId}`, { offerId });
    }

    // Ownership check: only the person the offer was made to can accept it.
    if (offer.userId !== userId) {
      throw new DomainError(
        ErrorCode.NOT_FOUND,
        "You can only accept your own offers",
        { offerId, userId },
      );
    }

    // The offer must still be in "offered" status.
    if (offer.status !== "offered") {
      throw new DomainError(
        ErrorCode.OFFER_EXPIRED,
        "This offer is no longer available",
        { offerId },
      );
    }

    // Check expiry using the controllable clock.
    const now = clock.now();
    if (new Date(offer.expiresAt).getTime() <= now) {
      await repository.expireWaitlistOffer(offerId);
      throw new DomainError(
        ErrorCode.OFFER_EXPIRED,
        "This offer has expired and cannot be accepted",
        { offerId },
      );
    }

    // Accept the offer: create the booking FIRST, then mark the offer accepted.
    // If booking creation fails, the offer stays "offered" and can be retried.
    const tier = await repository.getTier(offer.tierId);
    const entries = await repository.getWaitlistEntries(offer.tierId);
    const entry = entries.find((e) => e.userId === userId);

    const customerName = entry ? entry.name : "Waitlist attendee";
    const reference = normalizeReference(newReference());

    const booking = await repository.createBooking({
      reference,
      eventId: tier.eventId,
      tierId: offer.tierId,
      customerName,
      quantity: offer.quantity,
      totalCents: tier.priceCents * offer.quantity,
      userId,
    });

    // Booking created successfully: now accept the offer.
    const accepted = await repository.acceptWaitlistOffer(offerId);
    if (!accepted) {
      // The offer was already accepted or expired. We still created a booking,
      // which is a duplicate seat allocation. Clean up by cancelling the booking.
      try {
        await repository.updateBooking(reference, { status: BookingState.CANCELLED });
      } catch { /* ignore cleanup errors */ }
      throw new DomainError(
        ErrorCode.OFFER_EXPIRED,
        "This offer has already been accepted or expired",
        { offerId },
      );
    }

    // Remove the waitlist entry since the attendee now has a booking.
    if (entry && repository.deleteWaitlistEntry) {
      await repository.deleteWaitlistEntry(entry.id);
    }

    return { booking, offer: accepted };
  }

  async function createOfferForNext(tierId) {
    const entries = await repository.getWaitlistEntries(tierId);
    if (entries.length === 0) return null;

    const tier = await repository.getTier(tierId);

    // Check if seats are actually available before making an offer.
    // Active offers already hold seats; only offer if there's real availability.
    const heldSeats = await repository.getActiveOfferSeats(tierId);
    const available = tier.capacity - tier.sold - heldSeats;
    if (available <= 0) return null;

    const next = entries[0];
    const now = clock.now();
    const expiresAt = new Date(now + OFFER_DURATION_MS).toISOString();

    // Create the offer FIRST, then remove the waitlist entry.
    // If offer creation fails, the entry is preserved and can be retried.
    const offer = await repository.createWaitlistOffer({
      tierId,
      userId: next.userId,
      quantity: next.quantity,
      expiresAt,
    });

    // Only remove the entry after the offer is guaranteed to exist.
    if (repository.deleteWaitlistEntry) {
      await repository.deleteWaitlistEntry(next.id);
    }

    return { offer, nextInLine: next };
  }

  async function expireOffers(tierId) {
    const now = clock.now();
    const expired = await repository.listExpiredOffers(now);

    const results = [];
    for (const offer of expired) {
      if (offer.tierId !== tierId) continue;

      // Conditional status transition: expireWaitlistOffer only succeeds if
      // the offer is still "offered". Under concurrency, only one caller wins.
      const expiredOffer = await repository.expireWaitlistOffer(offer.id);
      if (!expiredOffer || expiredOffer.status !== "expired") continue;

      results.push(offer);
    }

    // For each expired offer, try to pass the seat to the next person on the waitlist.
    // createOfferForNext checks seat availability to prevent duplicate allocation.
    for (const expiredOffer of results) {
      await createOfferForNext(tierId);
    }

    return results;
  }

  return Object.freeze({
    joinWaitlist,
    getMyOffers,
    acceptOffer,
    createOfferForNext,
    expireOffers,
  });
}