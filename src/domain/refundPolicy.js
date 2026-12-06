/**
 * Rules:
 *   - 7 days or more before the event: 100% refund
 *   - 2 days or more before the event: 50% refund
 *   - Less than 2 days: 0% refund
 *   - Exact boundaries belong to the better tier (exactly 7 days → 100%,
 *     exactly 2 days → 50%).
 *   - If the event has started, throws a DomainError with code EVENT_STARTED.
 *   - Invalid input (non-integer or negative amount, unparseable dates) throws
 *     a DomainError with code VALIDATION. It never falls through to a tier.
 *   - All monetary calculations use whole cents (Math.floor).
 */
import { DomainError, ErrorCode } from "./errors.js";

export const ERROR_EVENT_STARTED = "EVENT_STARTED";

const DAY_MS = 24 * 60 * 60 * 1000;

function toMs(value, field) {
  let ms;
  if (typeof value === "number") ms = value;
  else if (typeof value === "string") ms = Date.parse(value);
  else if (value instanceof Date) ms = value.getTime();
  else ms = NaN;

  if (!Number.isFinite(ms)) {
    throw new DomainError(ErrorCode.VALIDATION, `${field} is not a valid date`, { field });
  }
  return ms;
}

/**
 * Returns { refundAmountCents, percentage } where percentage is the policy
 * tier (100, 50 or 0), taken from the same branch that decides the amount.
 */
export function calculateRefundDetails({ amountCents, startsAt, now }) {
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    throw new DomainError(ErrorCode.VALIDATION, "amountCents must be a non-negative integer", {
      field: "amountCents",
    });
  }

  const startsAtMs = toMs(startsAt, "startsAt");
  const nowMs = toMs(now, "now");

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
    percentage = 100;
  } else if (daysRemaining >= 2) {
    percentage = 50;
  } else {
    percentage = 0;
  }

  return {
    refundAmountCents: Math.floor((amountCents * percentage) / 100),
    percentage,
  };
}

export function calculateRefund(args) {
  return calculateRefundDetails(args).refundAmountCents;
}
