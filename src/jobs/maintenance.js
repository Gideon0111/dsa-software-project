import { BookingState } from "../domain/bookingStateMachine.js";
import { clock } from "../lib/clock.js";
import { ErrorCode } from "../domain/errors.js";

/**
 * Maintenance job for Build 8.
 *
 * Finds pending bookings older than the configured hold duration, cancels them,
 * releases their seats exactly once, and triggers waitlist offers for released
 * seats. Paid bookings are left untouched.
 *
 * The job is designed to be invoked directly from tests (deterministic, via the
 * controllable clock) and periodically by the server via setInterval.
 */
export function createMaintenanceJob({ repository, waitlistService, holdMinutes = 10 }) {
  const HOLD_MS = holdMinutes * 60 * 1000;

  async function run() {
    const now = clock.now();
    const cutoff = new Date(now - HOLD_MS).toISOString();

    // Find all pending bookings created before the cutoff.
    const allBookings = await repository.listAllBookings();
    const expired = allBookings.filter(
      (b) => b.status === BookingState.PENDING && b.createdAt <= cutoff
    );

    const results = [];

    for (const booking of expired) {
      // Release seats exactly once: atomic compare-and-set decrement.
      // releaseSeats guards against double release (sold < quantity throws).
      await repository.releaseSeats(booking.tierId, booking.quantity);

      // Cancel the booking with compare-and-set: only if still pending.
      // Under concurrency, only one caller succeeds in transitioning pending->cancelled.
      try {
        await repository.updateBooking(booking.reference, {
          status: BookingState.CANCELLED,
          cancelledAt: new Date(now).toISOString(),
        }, BookingState.PENDING);
      } catch (error) {
        if (error.code === ErrorCode.INVALID_TRANSITION) {
          // Another process already cancelled this booking; skip.
          continue;
        }
        throw error;
      }

      // Trigger waitlist offers for the released seats.
      const nextOffer = await waitlistService.createOfferForNext(booking.tierId);

      results.push({
        reference: booking.reference,
        tierId: booking.tierId,
        quantity: booking.quantity,
        releasedSeats: booking.quantity,
        nextOffer: nextOffer ? { offerId: nextOffer.offer.id, userId: nextOffer.offer.userId } : null,
      });
    }

    // Expire any waitlist offers whose offer duration has passed, and pass
    // seats to the next person in line for each expired offer.
    const expiredOffers = await repository.listExpiredOffers(now);
    const expiredResults = [];
    for (const offer of expiredOffers) {
      // Conditional transition: only expire if still "offered".
      const expiredOffer = await repository.expireWaitlistOffer(offer.id);
      if (!expiredOffer || expiredOffer.status !== "expired") continue;
      // Try to pass the seat to the next person on the waitlist for this tier.
      const nextOffer = await waitlistService.createOfferForNext(offer.tierId);
      expiredResults.push({
        offerId: offer.id,
        tierId: offer.tierId,
        expired: true,
        nextOffer: nextOffer ? { offerId: nextOffer.offer.id, userId: nextOffer.offer.userId } : null,
      });
    }

    return {
      cancelledBookings: results.length,
      expiredOffers: expiredResults.length,
      results,
      expiredOfferResults: expiredResults,
    };
  }

  return Object.freeze({ run });
}