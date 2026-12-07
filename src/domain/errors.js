export const ErrorCode = Object.freeze({
  VALIDATION: "VALIDATION", // input is malformed or out of range
  NOT_FOUND: "NOT_FOUND", // the thing you referred to does not exist
  SOLD_OUT: "SOLD_OUT", // not enough seats left
  CONFLICT: "CONFLICT", // the action clashes with current state (e.g. a duplicate tier name)
  INVALID_STATE: "INVALID_STATE",
  INVALID_TRANSITION: "INVALID_TRANSITION", // a booking was asked to make a move the state machine does not allow
  PAYMENT_DECLINED: "PAYMENT_DECLINED", // the mock payment card was declined
  UNAUTHENTICATED: "UNAUTHENTICATED", // missing, invalid, expired, or malformed token
  FORBIDDEN: "FORBIDDEN", // authenticated but not allowed to perform this action
  EMAIL_TAKEN: "EMAIL_TAKEN", // email address is already registered
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS", // email or password is incorrect
  EVENT_STARTED: "EVENT_STARTED", // the event has already started; no refund possible
  NOT_SOLD_OUT: "NOT_SOLD_OUT", // the tier still has seats; cannot join waitlist
  ALREADY_ON_WAITLIST: "ALREADY_ON_WAITLIST", // the user is already on this tier's waitlist
  OFFER_EXPIRED: "OFFER_EXPIRED", // the waitlist offer has expired and cannot be accepted
  BOOKING_EXPIRED: "BOOKING_EXPIRED", // the unpaid booking's hold has expired; payment rejected
  INVALID_TICKET: "INVALID_TICKET", // the QR code is forged, edited or malformed
  WRONG_EVENT: "WRONG_EVENT", // a valid ticket for a different event
  TICKET_NOT_VALID: "TICKET_NOT_VALID", // valid code, but the booking is unpaid, cancelled or refunded
  DUPLICATE_SCAN: "DUPLICATE_SCAN", // the ticket was already checked in
  RATE_LIMITED: "RATE_LIMITED", // too many attempts from this address
});

export class DomainError extends Error {
  constructor(code, message, details = {}) {
    if (!Object.values(ErrorCode).includes(code)) {
      throw new TypeError(`Unknown DomainError code: ${code}`);
    }
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}