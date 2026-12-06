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