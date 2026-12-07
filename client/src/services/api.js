/**
 * Centralized API client for the Event Ticketing frontend.
 *
 * All HTTP requests go through this module. Pages never call fetch directly.
 * Uses the Vite dev proxy (/api -> http://localhost:3000) in development
 * and relative paths in production (served from the same origin).
 *
 * Attaches Authorization: Bearer <token> to protected requests when a token
 * is available in auth state. Token is provided via setToken().
 */

let token = null;
let onUnauthorized = null;

/**
 * Set the bearer token (called by AuthContext after login/signup).
 */
export function setToken(newToken) {
  token = newToken;
}

/**
 * Clear the bearer token (called on logout).
 */
export function clearToken() {
  token = null;
}

/**
 * Register a callback invoked when a 401 response is received.
 * AuthContext uses this to redirect unauthenticated users to login.
 */
export function onAuthRequired(callback) {
  onUnauthorized = callback;
}

/**
 * Build headers for a request, including the bearer token when present.
 */
function headers(extra = {}) {
  const h = { "Content-Type": "application/json", ...extra };
  if (token) {
    h["Authorization"] = `Bearer ${token}`;
  }
  return h;
}

/**
 * Base API error. Carries code, message, and HTTP status from the backend.
 */
export class ApiError extends Error {
  constructor({ code, message, status }) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Make a fetch request to the API and parse the JSON response.
 * Throws ApiError on non-2xx responses.
 * Throws a NetworkError on network failures (fetch rejects).
 */
async function request(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: headers(),
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    // fetch rejects on network failure (DNS, CORS, offline, etc.)
    throw new ApiError({
      code: "NETWORK_ERROR",
      message: "Unable to reach the server. Check your connection and try again.",
      status: null,
    });
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 401) {
      clearToken();
      if (onUnauthorized) onUnauthorized();
    }
    throw new ApiError({
      code: (data && data.error && data.error.code) || "INTERNAL",
      message: (data && data.error && data.error.message) || "Request failed",
      status: res.status,
    });
  }

  return data;
}

/**
 * GET /api/events — search, filter, sort published events.
 */
export function listEvents(criteria = {}) {
  const qs = new URLSearchParams();
  if (criteria.q) qs.set("q", criteria.q);
  if (criteria.city) qs.set("city", criteria.city);
  if (criteria.maxPriceCents != null) qs.set("maxPriceCents", String(criteria.maxPriceCents));
  if (criteria.sortBy) qs.set("sortBy", criteria.sortBy);
  if (criteria.onlyAvailable) qs.set("onlyAvailable", "true");
  if (criteria.mine) qs.set("mine", "true");
  if (criteria.page != null) qs.set("page", String(criteria.page));
  if (criteria.pageSize != null) qs.set("pageSize", String(criteria.pageSize));
  return request(`/api/events?${qs}`);
}

/**
 * GET /api/events/:id — get a single event with its tiers.
 */
export function getEvent(id) {
  return request(`/api/events/${encodeURIComponent(id)}`);
}

/**
 * POST /api/bookings — create a booking (requires authentication).
 */
export function createBooking(data) {
  return request("/api/bookings", { method: "POST", body: data });
}

/**
 * POST /api/bookings/:reference/pay — pay for a booking (requires authentication).
 */
export function pay(data) {
  return request(`/api/bookings/${encodeURIComponent(data.reference)}/pay`, {
    method: "POST",
    body: { shouldDecline: data.shouldDecline === true },
  });
}

/**
 * POST /api/bookings/:reference/cancel — cancel a booking (requires authentication).
 */
export function cancelBooking(reference) {
  return request(`/api/bookings/${encodeURIComponent(reference)}/cancel`, {
    method: "POST",
  });
}

/** GET /api/bookings/:reference/cancellation-quote — read-only refund quote. */
export function getCancellationQuote(reference) {
  return request(`/api/bookings/${encodeURIComponent(reference)}/cancellation-quote`);
}

/**
 * POST /api/auth/login — authenticate and return { user, token }.
 */
export function login({ email, password }) {
  return request("/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
}

/**
 * POST /api/auth/signup — register and return { user, token }.
 */
export function signup({ email, password, role }) {
  return request("/api/auth/signup", {
    method: "POST",
    body: { email, password, role },
  });
}

/**
 * GET /api/auth/me — return the authenticated user's profile.
 */
export function me() {
  return request("/api/auth/me");
}

/**
 * GET /api/bookings — list the authenticated user's bookings.
 */
export function listBookings() {
  return request("/api/bookings");
}

/**
 * GET /api/bookings/all — staff-only: list all bookings across the system.
 */
export function listAllBookings() {
  return request("/api/bookings/all");
}

/**
 * GET /api/bookings/:reference — get a single booking's status.
 */
export function getBooking(reference) {
  return request(`/api/bookings/${encodeURIComponent(reference)}`);
}

/**
 * POST /api/events — create a new event (organizer only).
 */
export function createEvent(data) {
  return request("/api/events", { method: "POST", body: data });
}

/**
 * POST /api/events/:id/tiers — add a ticket tier (organizer only).
 */
export function addTier(eventId, data) {
  return request(`/api/events/${encodeURIComponent(eventId)}/tiers`, {
    method: "POST",
    body: data,
  });
}

/**
 * POST /api/events/:id/publish — publish an event (organizer only).
 */
export function publishEvent(eventId) {
  return request(`/api/events/${encodeURIComponent(eventId)}/publish`, {
    method: "POST",
  });
}

/**
 * POST /api/events/:id/unpublish — unpublish an event (organizer only).
 */
export function unpublishEvent(eventId) {
  return request(`/api/events/${encodeURIComponent(eventId)}/unpublish`, {
    method: "POST",
  });
}
/** GET /api/refund/calculate — calculate refund for a booking. */
export function calculateRefund(reference) {
  return request(`/api/refund/calculate?reference=${encodeURIComponent(reference)}`);
}

/** POST /api/waitlist — join waitlist for a sold-out tier. */
export function joinWaitlist(tierId, name, quantity) {
  return request("/api/waitlist", {
    method: "POST",
    body: { tierId, name, quantity },
  });
}

/** GET /api/waitlist/offers — get active waitlist offers for the authenticated user. */
export function getTicketToken(reference) {
  return request(`/api/bookings/${encodeURIComponent(reference)}/ticket`);
}

export function getCheckinSummary(eventId) {
  return request(`/api/checkin/summary?eventId=${encodeURIComponent(eventId)}`);
}

export function checkInTicket(token, eventId) {
  return request("/api/checkin", { method: "POST", body: { token, eventId } });
}

export function listMyWaitlistOffers() {
  return request("/api/waitlist/offers");
}

/** POST /api/waitlist/offers/:offerId/accept — accept a waitlist offer. */
export function acceptWaitlistOffer(offerId, customerName) {
  return request(`/api/waitlist/offers/${encodeURIComponent(offerId)}/accept`, {
    method: "POST",
    body: { customerName },
  });
}

export function declineWaitlistOffer(offerId) {
  return request(`/api/waitlist/offers/${encodeURIComponent(offerId)}/decline`, {
    method: "POST",
  });
}
