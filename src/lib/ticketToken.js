/**
 * Signed ticket tokens for QR codes.
 *
 * A token is "<payload>.<signature>", both parts base64url encoded:
 *   payload   = JSON {"r": booking reference, "i": issued-at ISO time}
 *   signature = HMAC-SHA256(payload, TICKET_SECRET)
 *
 * The payload holds no name, email or other personal data. Anyone can read the
 * reference, but nobody can change it or make up a token without the secret.
 * The secret is separate from the login token secret, so a leaked ticket key
 * cannot forge logins and vice versa.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError, ErrorCode } from "../domain/errors.js";

export const TICKET_SECRET_ENV = "TICKET_SECRET";
export const MIN_TICKET_SECRET_LENGTH = 16;
const MAX_TOKEN_LENGTH = 512;

/** Resolve the ticket signing secret from the environment. Fails fast when it is missing or weak. */
export function resolveTicketSecret(env = process.env) {
  const secret = env[TICKET_SECRET_ENV];
  if (!secret || typeof secret !== "string" || secret.length < MIN_TICKET_SECRET_LENGTH) {
    throw new Error(`${TICKET_SECRET_ENV}: must be set to at least ${MIN_TICKET_SECRET_LENGTH} characters`);
  }
  return secret;
}

function assertSecret(secret) {
  if (typeof secret !== "string" || secret.length < MIN_TICKET_SECRET_LENGTH) {
    throw new Error(`ticket secret must be at least ${MIN_TICKET_SECRET_LENGTH} characters`);
  }
}

function invalid() {
  return new DomainError(ErrorCode.INVALID_TICKET, "This ticket code is not valid");
}

function sign(payloadPart, secret) {
  return createHmac("sha256", secret).update(payloadPart).digest();
}

export function signTicketToken({ reference, issuedAt }, secret) {
  assertSecret(secret);
  const payloadPart = Buffer.from(JSON.stringify({ r: reference, i: issuedAt }), "utf8").toString("base64url");
  return `${payloadPart}.${sign(payloadPart, secret).toString("base64url")}`;
}

/** Returns { reference, issuedAt } or throws INVALID_TICKET. Never reveals why a token failed. */
export function verifyTicketToken(token, secret) {
  assertSecret(secret);
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) throw invalid();

  const parts = token.split(".");
  if (parts.length !== 2) throw invalid();
  const [payloadPart, signaturePart] = parts;

  const expected = sign(payloadPart, secret);
  const given = Buffer.from(signaturePart, "base64url");
  // Constant-time comparison: the time taken must not reveal how much of the signature matched.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid();

  let data;
  try {
    data = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!data || typeof data.r !== "string" || typeof data.i !== "string") throw invalid();
  return { reference: data.r, issuedAt: data.i };
}
