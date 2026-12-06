import { DomainError, ErrorCode } from "../domain/errors.js";
import { clock } from "../lib/clock.js";
import { newReference, normalizeReference } from "../domain/ids.js";
import { requireText, requireInteger } from "../domain/validation.js";

// Offer duration in milliseconds (10 minutes).
const OFFER_DURATION_MS = 10 * 60 * 1000;

export function createWaitlistService(repository) {
  // Tickets cannot be joined, offered or accepted once the event has started.
  async function assertEventNotStarted(eventId) {
    const event = await repository.getEvent(eventId);
    if (new Date(event.startsAt).getTime() <= clock.now()) {
      throw new DomainError(
        ErrorCode.EVENT_STARTED,
        "This event has already started, so tickets can no longer be booked",
        { eventId },
      );
    }
  }

  async function joinWaitlist({ tierId, userId, name, quantity }) {
    const validTierId = requireText(tierId, "tierId");
    const validName = requireText(name, "name");
    const validQuantity = requireInteger(quantity, "quantity", { min: 1, max: 10 });
    const validUserId = requireText(userId, "userId");
    const tier = await repository.getTier(validTierId);
    await assertEventNotStarted(tier.eventId);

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

  async function acceptOffer(offerId, userId, { customerName } = {}) {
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
      await repository.expireWaitlistOffer(offerId, now);
      throw new DomainError(
        ErrorCode.OFFER_EXPIRED,
        "This offer has expired and cannot be accepted",
        { offerId },
      );
    }

    const tier = await repository.getTier(offer.tierId);
    await assertEventNotStarted(tier.eventId);

    // The person accepting is the attendee: they must enter their own name.
    // It is never copied from the waitlist entry or from another user.
    const validName = requireText(customerName, "customerName");
    const reference = normalizeReference(newReference());
    const accepted = await repository.acceptWaitlistOfferAndCreateBooking({
      offerId,
      reference,
      customerName: validName,
      now,
    });
    if (!accepted) {
      throw new DomainError(
        ErrorCode.OFFER_EXPIRED,
        "This offer has already been accepted or expired",
        { offerId },
      );
    }
    return accepted;
  }

  // The attendee gives up the held seat. The seat passes to the next person.
  async function declineOffer(offerId, userId) {
    const offer = await repository.getWaitlistOffer(offerId);
    if (!offer || offer.userId !== userId) {
      throw new DomainError(ErrorCode.NOT_FOUND, "Waitlist offer not found", { offerId });
    }
    // Conditional transition: only an offer still in "offered" can be declined.
    const released = await repository.declineWaitlistOffer(offerId);
    if (!released) {
      throw new DomainError(ErrorCode.OFFER_EXPIRED, "This offer is no longer available", { offerId });
    }
    const nextOffer = await createOfferForNext(offer.tierId);
    return {
      declined: true,
      nextOffer: nextOffer ? { offerId: nextOffer.offer.id, userId: nextOffer.offer.userId } : null,
    };
  }

  async function createOfferForNext(tierId) {
    const now = clock.now();
    const expiresAt = new Date(now + OFFER_DURATION_MS).toISOString();
    // Selection, reservation and queue removal happen in one repository
    // transaction so concurrent maintenance workers cannot offer the same entry.
    return repository.offerNextWaitlistEntry(tierId, expiresAt);
  }

  async function expireOffers(tierId) {
    const now = clock.now();
    const expired = await repository.listExpiredOffers(now);

    const results = [];
    for (const offer of expired) {
      if (offer.tierId !== tierId) continue;

      // Conditional status transition: expireWaitlistOffer only succeeds if
      // the offer is still "offered". Under concurrency, only one caller wins.
      const expiredOffer = await repository.expireWaitlistOffer(offer.id, now);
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
    declineOffer,
    createOfferForNext,
    expireOffers,
  });
}