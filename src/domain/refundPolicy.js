/**
 * Refund policy for cancelling a paid booking.
 *
 * Pure function: given the amount paid, the event start time and the current
 * time, it returns the refund amount in whole cents. It performs no I/O and
 * depends on no external clock — the caller supplies `now`.
 *
 * Rules:
 *   - 7 days or more before the event: 100% refund
 *   - 2 days or more before the event: 50% refund
 *   - Less than 2 days: 0% refund
 *   - Exact boundaries belong to the better tier (exactly 7 days → 100%,
 *     exactly 2 days → 50%).
 *   - If the event has started, throws a DomainError with code EVENT_STARTED.
 *   - All monetary calculations use whole cents (Math.floor).
 */
import { DomainError, ErrorCode } from "./errors.js";

export const ERROR_EVENT_STARTED = "EVENT_STARTED";

const DAY_MS = 24 * 60 * 60 * 1000;

function toMs(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value);
  return value.getTime();
}

export function calculateRefund({ amountCents, startsAt, now }) {
  const startsAtMs = toMs(startsAt);
  const nowMs = typeof now === "number" ? now : toMs(now);

  const daysRemaining = (startsAtMs - nowMs) / DAY_MS;

  // The event has already started: no refund is possible.
  if (daysRemaining < 0) {
    throw new DomainError(
      ErrorCode.EVENT_STARTED,
      "The event has started, so no refund is available",
    );
  }

  let percentage;
  if (daysRemaining >= 7) {
    percentage = 1;
  } else if (daysRemaining >= 2) {
    percentage = 0.5;
  } else {
    percentage = 0;
  }

  return Math.floor(amountCents * percentage);
}