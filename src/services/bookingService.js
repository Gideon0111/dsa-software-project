import { DomainError, ErrorCode } from "../domain/errors.js";
import { BookingState, assertTransition } from "../domain/bookingStateMachine.js";
import { calculateRefund } from "../domain/refundPolicy.js";
import { clock } from "../lib/clock.js";
import { assertOwnership } from "../lib/auth.js";
import { EventStatus } from "../domain/inventory.js";
import { newReference, normalizeReference } from "../domain/ids.js";
import { requireText, requireInteger } from "../domain/validation.js";

export function createBookingService(repository, paymentGateway, { waitlistService } = {}) {
  const MIN_TICKETS = 1;
  const MAX_TICKETS = 10;
  const MAX_REFERENCE_ATTEMPTS = 10;

  const BOOKING_HOLD_MS = 10 * 60 * 1000;

  async function bookTickets({ tierId, quantity, customerName, userId }) {
    const buyer = requireText(customerName, "customerName");
    const count = requireInteger(quantity, "quantity", { min: MIN_TICKETS, max: MAX_TICKETS });

    const tier = await repository.getTier(tierId);

    // Defensive! Checks if the event is already published, if not throws an error. This is to prevent booking tickets for events that are not yet published.
    const event = await repository.getEvent(tier.eventId);
    if (event.status !== EventStatus.PUBLISHED) {
      throw new DomainError(
        ErrorCode.INVALID_STATE,
        "Tickets can only be booked for a published event",
        { eventId: event.id },
      );
    }
    // Tickets cannot be bought once the event has started.
    if (new Date(event.startsAt).getTime() <= clock.now()) {
      throw new DomainError(ErrorCode.EVENT_STARTED, "This event has already started, so tickets can no longer be booked", { eventId: event.id });
    }
    // Seats held by active waitlist offers are not available for purchase.
    const heldSeats = await repository.getActiveOfferSeats(tierId);
    const available = tier.capacity - tier.sold - heldSeats;
    if (count > available) {
      throw new DomainError(
        ErrorCode.SOLD_OUT,
        `Only ${available} ticket(s) left in "${tier.name}", you asked for ${count}`,
        { tierId, requested: count, available },
      );
    }

    const totalCents = tier.priceCents * count;
    if (!Number.isSafeInteger(totalCents)) {
      throw new DomainError(ErrorCode.VALIDATION, "quantity: total price is too large", { field: "quantity" });
    }

    let reference;
    for (let attempt = 0; attempt < MAX_REFERENCE_ATTEMPTS; attempt++) {
      const candidate = normalizeReference(newReference());
      try {
        await repository.getBooking(candidate);
      } catch {
        reference = candidate;
        break;
      }
    }
    if (!reference) {
      throw new DomainError(ErrorCode.CONFLICT, "Could not generate a unique booking reference");
    }

    return repository.createBooking({
      reference,
      eventId: tier.eventId,
      tierId,
      customerName: buyer,
      quantity: count,
      totalCents,
      userId,
    });
  }

  async function payBooking(reference, userId, { shouldDecline = false } = {}) {
    const ref = normalizeReference(reference);
    const booking = await repository.getBooking(ref);
    assertOwnership(booking, userId);

    // A payment taken after the event has started could never be used, so refuse it.
    const payTier = await repository.getTier(booking.tierId);
    const payEvent = await repository.getEvent(payTier.eventId);
    if (new Date(payEvent.startsAt).getTime() <= clock.now()) {
      throw new DomainError(ErrorCode.EVENT_STARTED, "This event has already started, so the booking can no longer be paid", { reference: ref });
    }

    // The repository atomically claims the pending booking before the external
    // gateway call. Maintenance can expire only unclaimed pending bookings.
    await repository.claimBookingForPayment(ref, clock.now(), BOOKING_HOLD_MS);
    try {
      const result = await paymentGateway.charge(booking.totalCents, {
        shouldDecline,
        idempotencyKey: `booking:${ref}:charge`,
      });
      if (!result.ok) {
        await repository.completePaymentAttempt(ref, false);
        throw new DomainError(
          ErrorCode.PAYMENT_DECLINED,
          "Your mock card was declined. The booking stays pending and you can try again.",
          { reference: ref, declineCode: result.declineCode },
        );
      }
      return await repository.completePaymentAttempt(ref, true, new Date(clock.now()).toISOString());
    } catch (error) {
      // A failed/uncertain gateway call releases the claim. The stable gateway
      // idempotency key makes a retry safe if the provider already processed it.
      const current = await repository.getBooking(ref);
      if (current.status === BookingState.PENDING && current.paymentInProgress) {
        await repository.completePaymentAttempt(ref, false);
      }
      throw error;
    }
  }

  async function cancelBooking(reference, userId) {
    const ref = normalizeReference(reference);
    const booking = await repository.getBooking(ref);
    assertOwnership(booking, userId);

    const tier = await repository.getTier(booking.tierId);
    const event = await repository.getEvent(tier.eventId);
    let targetStatus = BookingState.CANCELLED;
    let refundAmountCents = 0;

    if (booking.status === BookingState.PAID) {
      refundAmountCents = calculateRefund({
        amountCents: booking.totalCents,
        startsAt: event.startsAt,
        now: clock.now(),
      });
      if (refundAmountCents > 0) targetStatus = BookingState.REFUNDED;
    }
    assertTransition(booking.status, targetStatus);

    // The payment provider must honour this stable idempotency key. This makes
    // retries safe if the refund succeeds but the local database commit fails.
    if (refundAmountCents > 0) {
      const refundResult = await paymentGateway.refund(refundAmountCents, {
        idempotencyKey: `booking:${ref}:refund`,
      });
      if (!refundResult?.ok) {
        throw new DomainError(ErrorCode.INVALID_STATE, "The refund provider did not confirm the refund", { reference: ref });
      }
    }

    // Status transition and seat release are one repository transaction/CAS.
    const updated = await repository.transitionBookingAndReleaseSeats(
      ref,
      { status: targetStatus, cancelledAt: new Date(clock.now()).toISOString(), refundedCents: refundAmountCents },
      booking.status,
    );
    const updatedTier = await repository.getTier(booking.tierId);
    // A cancellation is also an inventory release: immediately offer the
    // released seats to the FIFO head when the waitlist service is configured.
    const nextOffer = waitlistService
      ? await waitlistService.createOfferForNext(booking.tierId)
      : null;
    const nextInLine = await repository.peekWaitlist(booking.tierId);
    return {
      booking: updated,
      refundAmountCents,
      seatsAvailable: updatedTier.capacity - updatedTier.sold,
      nextInLine: nextInLine ? { ...nextInLine } : null,
      nextOffer: nextOffer ? { offerId: nextOffer.offer.id, userId: nextOffer.offer.userId } : null,
    };
  }

  async function listUserBookings(userId) {
    const bookings = await repository.listBookingsByUser(userId);
    return bookings;
  }

  async function getBooking(reference, userId) {
    const booking = await repository.getBooking(reference);
    assertOwnership(booking, userId);
    return booking;
  }

  async function getBookingEvent(reference, userId) {
    const booking = await getBooking(reference, userId);
    return repository.getEvent(booking.eventId);
  }

  async function getBookingTier(reference, userId) {
    const booking = await getBooking(reference, userId);
    return repository.getTier(booking.tierId);
  }

  async function listAllBookings() {
    return repository.listAllBookings();
  }

  return Object.freeze({
    bookTickets,
    payBooking,
    cancelBooking,
    listUserBookings,
    getBooking,
    getBookingEvent,
    getBookingTier,
    listAllBookings,
  });
}
