/**
 * Money and seat totals for the staff dashboard, computed from the booking
 * ledger fields (paidCents, refundedCents, paidAt).
 *
 * Net revenue = what was charged minus what was refunded. A 0% cancellation
 * keeps its revenue; a 50% refund keeps half; a full refund keeps none.
 *
 * Tickets sold = seats that were charged and not fully refunded. Pending
 * bookings (never charged) are not sold. Free tickets count once paid.
 */
export function summarizeLedger(bookings) {
  let revenueCents = 0;
  let ticketsSold = 0;

  for (const booking of bookings) {
    const paid = booking.paidCents ?? 0;
    const refunded = booking.refundedCents ?? 0;
    revenueCents += paid - refunded;

    const wasCharged = paid > 0 || Boolean(booking.paidAt);
    const fullyRefunded = paid > 0 && refunded >= paid;
    if (wasCharged && !fullyRefunded) ticketsSold += booking.quantity;
  }

  return { revenueCents, ticketsSold };
}
