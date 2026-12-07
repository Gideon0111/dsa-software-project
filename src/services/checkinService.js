import { DomainError, ErrorCode } from "../domain/errors.js";
import { BookingState } from "../domain/bookingStateMachine.js";
import { requireText } from "../domain/validation.js";
import { signTicketToken, verifyTicketToken } from "../lib/ticketToken.js";
import { clock } from "../lib/clock.js";

export function createCheckinService(repository, { secret } = {}) {
  if (typeof secret !== "string") throw new TypeError("createCheckinService needs a ticket secret");

  async function findBooking(reference) {
    try {
      return await repository.getBooking(reference);
    } catch (error) {
      if (error instanceof DomainError && error.code === ErrorCode.NOT_FOUND) return null;
      throw error;
    }
  }

  // The attendee's own QR code. Only paid or checked-in tickets have one.
  async function issueTicketToken(reference, userId) {
    const booking = await findBooking(reference);
    if (!booking || booking.userId !== userId) {
      throw new DomainError(ErrorCode.NOT_FOUND, `Booking not found: ${reference}`, { reference });
    }
    if (booking.status !== BookingState.PAID && booking.status !== BookingState.CHECKED_IN) {
      throw new DomainError(ErrorCode.INVALID_STATE, "Only paid tickets have a QR code", { reference });
    }
    const token = signTicketToken(
      { reference: booking.reference, issuedAt: new Date(clock.now()).toISOString() },
      secret,
    );
    return { token };
  }

  function summarize(booking) {
    return {
      reference: booking.reference,
      eventId: booking.eventId,
      customerName: booking.customerName,
      quantity: booking.quantity,
      checkedInAt: booking.checkedInAt,
    };
  }

  function duplicate(booking) {
    // The first scan time goes in the message: error details are never sent to clients.
    return new DomainError(
      ErrorCode.DUPLICATE_SCAN,
      `This ticket was already checked in at ${booking.checkedInAt}`,
      { reference: booking.reference, checkedInAt: booking.checkedInAt },
    );
  }

  function notValid(booking) {
    const reason =
      booking.status === BookingState.CANCELLED || booking.status === BookingState.REFUNDED
        ? "This ticket was cancelled or refunded"
        : "This ticket has not been paid for";
    return new DomainError(ErrorCode.TICKET_NOT_VALID, reason, { reference: booking.reference, status: booking.status });
  }

  /**
   * Admits a ticket at the door. Exactly one scan of a paid ticket can succeed:
   * the status change is a single conditional UPDATE in the repository, so two
   * staff scanning at the same moment cannot both win.
   */
  async function checkIn({ token, eventId }) {
    const validEventId = requireText(eventId, "eventId");
    const { reference } = verifyTicketToken(token, secret);

    let booking = await findBooking(reference);
    if (!booking) throw new DomainError(ErrorCode.INVALID_TICKET, "This ticket code is not valid");
    if (booking.eventId !== validEventId) {
      throw new DomainError(ErrorCode.WRONG_EVENT, "This ticket is for a different event", { reference });
    }
    if (booking.status === BookingState.CHECKED_IN) throw duplicate(booking);
    if (booking.status !== BookingState.PAID) throw notValid(booking);

    const admitted = await repository.markBookingCheckedIn(reference, new Date(clock.now()).toISOString());
    booking = await findBooking(reference);
    if (admitted) return { admitted: true, booking: summarize(booking) };

    // Lost the race to another scan: report what actually happened.
    if (booking.status === BookingState.CHECKED_IN) throw duplicate(booking);
    throw notValid(booking);
  }

  // Counts for one event, for the check-in tab. Tickets, not bookings: a booking for
  // 3 people counts as 3. Cancelled and refunded bookings are not counted.
  async function eventSummary(eventId) {
    const validEventId = requireText(eventId, "eventId");
    const all = await repository.listAllBookings();
    const forEvent = all.filter((b) => b.eventId === validEventId);
    const paid = forEvent.filter((b) => b.status === BookingState.PAID || b.status === BookingState.CHECKED_IN);
    const checkedIn = forEvent.filter((b) => b.status === BookingState.CHECKED_IN);
    return {
      eventId: validEventId,
      paidTickets: paid.reduce((sum, b) => sum + b.quantity, 0),
      checkedInTickets: checkedIn.reduce((sum, b) => sum + b.quantity, 0),
    };
  }

  return Object.freeze({ issueTicketToken, checkIn, eventSummary });
}
