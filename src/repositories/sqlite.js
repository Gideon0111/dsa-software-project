import { DomainError, ErrorCode } from "../domain/errors.js";
import { EventStatus } from "../domain/inventory.js";
import { BookingState } from "../domain/bookingStateMachine.js";
import { newId, normalizeReference } from "../domain/ids.js";
import { openDatabase, applySchema, applyMigrations, DEFAULT_DB_PATH, } from "../db/connection.js";

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(path.join(__dirname, "..", "db", "schema.sql"), "utf8");

const orNull = (value) => (value === undefined ? null : value);

// Hold time for pending bookings before they expire and release seats.
const HOLD_MINUTES = 10;
const HOLD_MS = HOLD_MINUTES * 60 * 1000;

function computeExpiresAt(createdAt) {
  return new Date(createdAt).getTime() + HOLD_MS;
}

function notFound(kind, id) {
  throw new DomainError(ErrorCode.NOT_FOUND, `${kind} not found: ${id}`, { [kind]: id });
}

function eventRowToEvent(row) {
  return {
    id: row.id,
    title: row.title,
    city: row.city,
    venue: row.venue,
    startsAt: row.starts_at,
    status: row.status,
    tierIds: JSON.parse(row.tier_ids || "[]"),
    organizerId: row.organizer_id ?? undefined,
  };
}

function tierRowToTier(row) {
  return {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    priceCents: row.price_cents,
    capacity: row.capacity,
    sold: row.sold,
    waitlist: { entries: [] },
  };
}

function bookingRowToBooking(row) {
  return {
    id: row.id,
    reference: row.reference,
    eventId: row.event_id,
    tierId: row.tier_id,
    customerName: row.customer_name,
    quantity: row.quantity,
    totalCents: row.total_cents,
    status: row.status,
    userId: row.user_id,
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at,
    expiresAt: computeExpiresAt(row.created_at),
    paymentInProgress: Boolean(row.payment_in_progress),
    paidCents: row.paid_cents ?? 0,
    refundedCents: row.refunded_cents ?? 0,
    paidAt: row.paid_at ?? null,
    checkedInAt: row.checked_in_at ?? null,
  };
}

function userRowToUser(row) {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
  };
}

export function createSqliteRepository(dbPath) {
  const target = dbPath || DEFAULT_DB_PATH;
  const db = openDatabase(target);
  applySchema(db, schemaSql);
  applyMigrations(db);

  // ── Prepared statements (parameterised, never string-concatenated) ──
  const stmtCreateEvent = db.prepare(
    "INSERT INTO events(id, title, city, venue, starts_at, status, organizer_id, tier_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const stmtGetEvent = db.prepare("SELECT * FROM events WHERE id = ?");
  const stmtUpdateEvent = db.prepare(
    "UPDATE events SET title = COALESCE(?, title), city = COALESCE(?, city), venue = COALESCE(?, venue), starts_at = COALESCE(?, starts_at), status = COALESCE(?, status) WHERE id = ?"
  );
  const stmtListEvents = db.prepare("SELECT * FROM events");
  const stmtCreateTier = db.prepare(
    "INSERT INTO ticket_tiers(id, event_id, name, price_cents, capacity, sold) VALUES (?, ?, ?, ?, ?, 0)"
  );
  const stmtGetTier = db.prepare("SELECT * FROM ticket_tiers WHERE id = ?");

  const stmtUpdateTier = db.prepare(
    "UPDATE ticket_tiers SET name = COALESCE(?, name), price_cents = COALESCE(?, price_cents), capacity = COALESCE(?, capacity), sold = COALESCE(?, sold) WHERE id = ?"
  );
  const stmtListTiers = db.prepare("SELECT * FROM ticket_tiers WHERE event_id = ?");
  const stmtGetBooking = db.prepare("SELECT * FROM bookings WHERE reference = ?");
  const stmtFindBookingByRef = db.prepare("SELECT * FROM bookings WHERE reference = ?");
  const stmtCreateBooking = db.prepare(
    "INSERT INTO bookings(id, reference, event_id, tier_id, user_id, customer_name, quantity, total_cents, status, created_at, cancelled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)"
  );
  const stmtUpdateBooking = db.prepare(
    "UPDATE bookings SET status = COALESCE(?, status), cancelled_at = COALESCE(?, cancelled_at) WHERE reference = ?"
  );
  const stmtReserveSeat = db.prepare(
    "UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity"
  );
  const stmtAppendTierId = db.prepare(
    "UPDATE events SET tier_ids = json_insert(tier_ids, '$[#]', ?) WHERE id = ?"
  );
  const stmtCreateUser = db.prepare(
    "INSERT INTO users(id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)"
  );
  const stmtGetUserByEmail = db.prepare(
    "SELECT * FROM users WHERE email = ?"
  );
  const stmtGetUserById = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  );

  // ── Waitlist entries ──
  const stmtCreateWaitlistEntry = db.prepare(
    "INSERT INTO waitlist_entries(id, tier_id, user_id, name, quantity, joined_at) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const stmtGetWaitlistEntryByTierUser = db.prepare(
    "SELECT * FROM waitlist_entries WHERE tier_id = ? AND user_id = ?"
  );
  const stmtListWaitlistEntries = db.prepare(
    "SELECT * FROM waitlist_entries WHERE tier_id = ? ORDER BY joined_at ASC, rowid ASC"
  );
  const stmtDeleteWaitlistEntry = db.prepare(
    "DELETE FROM waitlist_entries WHERE id = ?"
  );

  // ── Waitlist offers ──
  const stmtCreateWaitlistOffer = db.prepare(
    "INSERT INTO waitlist_offers(id, tier_id, user_id, quantity, status, offered_at, expires_at, accepted_at) VALUES (?, ?, ?, ?, 'offered', ?, ?, NULL)"
  );
  const stmtGetWaitlistOffer = db.prepare(
    "SELECT * FROM waitlist_offers WHERE id = ?"
  );
  const stmtGetActiveOffersForTier = db.prepare(
    "SELECT COALESCE(SUM(quantity), 0) AS total FROM waitlist_offers WHERE tier_id = ? AND status = 'offered'"
  );
  const stmtListUserActiveOffers = db.prepare(
    "SELECT * FROM waitlist_offers WHERE user_id = ? AND status = 'offered' AND expires_at > ? ORDER BY offered_at ASC"
  );
  const stmtListExpiredOffers = db.prepare(
    "SELECT * FROM waitlist_offers WHERE status = 'offered' AND expires_at <= ? ORDER BY offered_at ASC"
  );
  const stmtAcceptWaitlistOffer = db.prepare(
    "UPDATE waitlist_offers SET status = 'accepted', accepted_at = ? WHERE id = ? AND status = 'offered'"
  );

  function close() {
    db.close();
  }

  async function findEventByDetails({ title, city, venue, startsAt }) {
    const row = db.prepare(
      "SELECT * FROM events WHERE lower(trim(title)) = ? AND lower(trim(city)) = ? AND lower(trim(venue)) = ? AND starts_at = ? LIMIT 1"
    ).get(
      String(title).trim().toLowerCase(),
      String(city).trim().toLowerCase(),
      String(venue).trim().toLowerCase(),
      startsAt,
    );
    return row ? eventRowToEvent(row) : null;
  }

  async function createEvent({ title, city, venue, startsAt, organizerId }) {
    const id = newId();
    try {
      stmtCreateEvent.run(
        id,
        title,
        city,
        venue,
        startsAt,
        EventStatus.DRAFT,
        orNull(organizerId),
        "[]"
      );
    } catch (error) {
      // The database's unique index is the final guard against concurrent duplicates.
      if (/UNIQUE constraint failed/.test(error.message)) {
        throw new DomainError(ErrorCode.CONFLICT, "An event with the same title, city, venue and start time already exists", { field: "title" });
      }
      throw error;
    }
    return eventRowToEvent(stmtGetEvent.get(id));
  }

  async function getEvent(id) {
    const row = stmtGetEvent.get(id);
    if (!row) notFound("Event", id);
    return eventRowToEvent(row);
  }

  async function updateEvent(id, updates) {
    const row = stmtGetEvent.get(id);
    if (!row) notFound("Event", id);

    stmtUpdateEvent.run(
      orNull(updates.title), orNull(updates.city), orNull(updates.venue),
      orNull(updates.startsAt), orNull(updates.status), id
    );
    return eventRowToEvent(stmtGetEvent.get(id));
  }

  async function listEvents({ publishedOnly = true, organizerId } = {}) {
    let sql = "SELECT * FROM events";
    const params = [];
    const conditions = [];

    if (organizerId) {
      conditions.push("organizer_id = ?");
      params.push(organizerId);
    }

    if (publishedOnly) {
      conditions.push("status = ?");
      params.push(EventStatus.PUBLISHED);
    }

    if (conditions.length > 0) {
      sql += " WHERE " + conditions.join(" AND ");
    }

    sql += " ORDER BY starts_at ASC";

    const rows = db.prepare(sql).all(...params);
    const summaries = [];
    for (const row of rows) {
      const event = eventRowToEvent(row);
      let minPriceCents = null;
      let seatsAvailable = 0;
      for (const tierId of event.tierIds) {
        const tier = stmtGetTier.get(tierId);
        if (tier) {
          if (minPriceCents === null || tier.price_cents < minPriceCents) {
            minPriceCents = tier.price_cents;
          }
          seatsAvailable += tier.capacity - tier.sold;
        }
      }
      summaries.push({
        id: event.id,
        title: event.title,
        city: event.city,
        venue: event.venue,
        startsAt: event.startsAt,
        status: event.status,
        minPriceCents,
        seatsAvailable,
        tierCount: event.tierIds.length,
        organizerId: event.organizerId,
      });
    }
    return summaries;
  }

  async function createTier(eventId, { name, priceCents, capacity }) {
    const event = stmtGetEvent.get(eventId);
    if (!event) notFound("Event", eventId);
    const id = newId();
    stmtCreateTier.run(id, eventId, name, priceCents, capacity);
    stmtAppendTierId.run(id, eventId);
    return tierRowToTier(stmtGetTier.get(id));
  }

  async function getTier(id) {
    const row = stmtGetTier.get(id);
    if (!row) notFound("Ticket tier", id);
    return tierRowToTier(row);
  }

  async function listTiers(eventId) {
    const event = stmtGetEvent.get(eventId);
    if (!event) notFound("Event", eventId);
    const rows = stmtListTiers.all(eventId);
    return rows.map(tierRowToTier);
  }

  async function updateTier(id, updates) {
    const row = stmtGetTier.get(id);
    if (!row) notFound("Ticket tier", id);

    stmtUpdateTier.run(
      orNull(updates.name), orNull(updates.priceCents), orNull(updates.capacity), orNull(updates.sold), id
    );
    return tierRowToTier(stmtGetTier.get(id));
  }

  async function createBooking({
    reference,
    eventId,
    tierId,
    customerName,
    quantity,
    totalCents,
    userId,
  }) {
    const tierRow = stmtGetTier.get(tierId);
    if (!tierRow) notFound("Ticket tier", tierId);

    const normalizedRef = normalizeReference(reference);
    if (stmtFindBookingByRef.get(normalizedRef)) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        `Booking reference already exists: ${normalizedRef}`,
        { reference: normalizedRef }
      );
    }

    const id = newId();
    const createdAt = new Date().toISOString();

    // Transactionally reserve the seat and create the booking.
    db.exec("BEGIN IMMEDIATE");
    try {
      const currentTier = stmtGetTier.get(tierId);
      if (!currentTier) notFound("Ticket tier", tierId);
      const heldSeats = Number(db.prepare("SELECT COALESCE(SUM(quantity), 0) AS total FROM waitlist_offers WHERE tier_id = ? AND status = 'offered'").get(tierId)?.total ?? 0);
      const available = currentTier.capacity - currentTier.sold - heldSeats;
      if (quantity > available) {
        throw new DomainError(
          ErrorCode.SOLD_OUT,
          `Not enough unreserved seats left in tier "${tierId}"`,
          { tierId, requested: quantity, available }
        );
      }
      const reserve = stmtReserveSeat.run(quantity, tierId, quantity);
      if (reserve.changes === 0) {
        throw new DomainError(
          ErrorCode.SOLD_OUT,
          `Not enough seats left in tier "${tierId}"`,
          { tierId, requested: quantity, available: currentTier.capacity - currentTier.sold - heldSeats }
        );
      }

      stmtCreateBooking.run(
        id,
        normalizedRef,
        eventId,
        tierId,
        userId,
        customerName,
        quantity,
        totalCents,
        BookingState.PENDING,
        createdAt
      );
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) {
        try { db.exec("ROLLBACK"); } catch { /* ignore rollback errors */ }
      }
      if (error instanceof DomainError) throw error;
      throw error;
    }

    return bookingRowToBooking(stmtGetBooking.get(normalizedRef));
  }

  async function getBooking(reference) {
    const row = stmtGetBooking.get(reference);
    if (!row) notFound("Booking", reference);
    return bookingRowToBooking(row);
  }

  async function updateBooking(reference, updates, expectedStatus) {
    const result = expectedStatus === undefined
      ? (updates.status
          ? db.prepare("UPDATE bookings SET status = ?, cancelled_at = COALESCE(?, cancelled_at) WHERE reference = ? AND payment_in_progress = 0")
              .run(updates.status, orNull(updates.cancelledAt), reference)
          : stmtUpdateBooking.run(orNull(updates.status), orNull(updates.cancelledAt), reference))
      : db.prepare(
          "UPDATE bookings SET status = COALESCE(?, status), cancelled_at = COALESCE(?, cancelled_at) WHERE reference = ? AND status = ? AND payment_in_progress = 0"
        ).run(orNull(updates.status), orNull(updates.cancelledAt), reference, expectedStatus);
    if (result.changes !== 1) {
      const current = stmtGetBooking.get(reference);
      if (!current) notFound("Booking", reference);
      throw new DomainError(
        ErrorCode.INVALID_TRANSITION,
        `The booking is already ${current.status}`,
        { reference, from: current.status, to: updates.status },
      );
    }
    return bookingRowToBooking(stmtGetBooking.get(reference));
  }

  // Single conditional UPDATE: only a paid booking can move to checked_in, and
  // only one caller can succeed. Returns true for the one admitted scan.
  async function markBookingCheckedIn(reference, checkedInAt) {
    const result = db.prepare("UPDATE bookings SET status = ?, checked_in_at = ? WHERE reference = ? AND status = ?")
      .run(BookingState.CHECKED_IN, checkedInAt, reference, BookingState.PAID);
    return result.changes === 1;
  }

  // Releases an offer that was held but not yet accepted. Only an "offered" offer can be released.
  async function declineWaitlistOffer(offerId) {
    const result = db.prepare("UPDATE waitlist_offers SET status = 'expired' WHERE id = ? AND status = 'offered'").run(offerId);
    return result.changes === 1;
  }

  async function claimBookingForPayment(reference, nowMs, holdMs) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = stmtGetBooking.get(reference);
      if (!row) notFound("Booking", reference);
      if (row.status !== BookingState.PENDING || Boolean(row.payment_in_progress)) {
        throw new DomainError(ErrorCode.INVALID_TRANSITION, `The booking is already ${row.status}`, { reference, status: row.status });
      }
      if (nowMs >= computeExpiresAt(row.created_at)) {
        throw new DomainError(ErrorCode.BOOKING_EXPIRED, "This booking has expired. Please book again.", { reference });
      }
      const result = db.prepare("UPDATE bookings SET payment_in_progress = 1 WHERE reference = ? AND status = ? AND payment_in_progress = 0").run(reference, BookingState.PENDING);
      if (result.changes !== 1) throw new DomainError(ErrorCode.INVALID_TRANSITION, "The booking is no longer available for payment", { reference });
      db.exec("COMMIT");
      return bookingRowToBooking(stmtGetBooking.get(reference));
    } catch (error) {
      if (db.isTransaction) { try { db.exec("ROLLBACK"); } catch {} }
      throw error;
    }
  }

  async function completePaymentAttempt(reference, succeeded, paidAt) {
    const result = succeeded
      ? db.prepare("UPDATE bookings SET status = ?, payment_in_progress = 0, paid_cents = total_cents, paid_at = ? WHERE reference = ? AND status = ? AND payment_in_progress = 1").run(BookingState.PAID, orNull(paidAt), reference, BookingState.PENDING)
      : db.prepare("UPDATE bookings SET payment_in_progress = 0 WHERE reference = ? AND status = ? AND payment_in_progress = 1").run(reference, BookingState.PENDING);
    if (result.changes !== 1) throw new DomainError(ErrorCode.INVALID_TRANSITION, "No active payment attempt exists", { reference });
    return bookingRowToBooking(stmtGetBooking.get(reference));
  }

  async function transitionBookingAndReleaseSeats(reference, updates, expectedStatus) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = stmtGetBooking.get(reference);
      if (!row) notFound("Booking", reference);
      if (row.status !== expectedStatus || Boolean(row.payment_in_progress)) {
        throw new DomainError(ErrorCode.INVALID_TRANSITION, `The booking is already ${row.status}`, { reference, from: row.status, to: updates.status });
      }
      const changed = db.prepare("UPDATE bookings SET status = ?, cancelled_at = ?, refunded_cents = refunded_cents + ? WHERE reference = ? AND status = ? AND payment_in_progress = 0")
        .run(updates.status, orNull(updates.cancelledAt), updates.refundedCents ?? 0, reference, expectedStatus);
      if (changed.changes !== 1) throw new DomainError(ErrorCode.INVALID_TRANSITION, "Booking state changed concurrently", { reference });
      const released = db.prepare("UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?")
        .run(row.quantity, row.tier_id, row.quantity);
      if (released.changes !== 1) throw new DomainError(ErrorCode.INVALID_STATE, "Booking inventory cannot be released safely", { reference, tierId: row.tier_id });
      db.exec("COMMIT");
      return bookingRowToBooking(stmtGetBooking.get(reference));
    } catch (error) {
      if (db.isTransaction) { try { db.exec("ROLLBACK"); } catch {} }
      throw error;
    }
  }

  async function createUser({ email, passwordHash, role }) {
    const existing = stmtGetUserByEmail.get(email);
    if (existing) {
      throw new DomainError(
        ErrorCode.EMAIL_TAKEN,
        `An account with email "${email}" already exists`,
        { email }
      );
    }
    const id = newId();
    const createdAt = new Date().toISOString();
    stmtCreateUser.run(id, email, passwordHash, role, createdAt);
    return userRowToUser(stmtGetUserById.get(id));
  }

  async function getUserByEmail(email) {
    const row = stmtGetUserByEmail.get(email);
    if (!row) return null;
    return userRowToUser(row);
  }

  async function getUserById(id) {
    const row = stmtGetUserById.get(id);
    if (!row) return null;
    return userRowToUser(row);
  }

  async function listBookingsByUser(userId) {
    const rows = db.prepare(
      "SELECT b.*, e.title AS event_title, e.city AS event_city, e.venue AS event_venue, e.starts_at AS event_starts_at, e.status AS event_status " +
      "FROM bookings b " +
      "JOIN events e ON b.event_id = e.id " +
      "WHERE b.user_id = ? " +
      "ORDER BY b.created_at DESC"
    ).all(userId);
    return rows.map((row) => ({
      id: row.id,
      reference: row.reference,
      eventId: row.event_id,
      tierId: row.tier_id,
      customerName: row.customer_name,
      quantity: row.quantity,
      totalCents: row.total_cents,
      status: row.status,
      userId: row.user_id,
      createdAt: row.created_at,
      cancelledAt: row.cancelled_at,
      expiresAt: computeExpiresAt(row.created_at),
      paymentInProgress: Boolean(row.payment_in_progress),
      eventTitle: row.event_title,
      eventCity: row.event_city,
      eventVenue: row.event_venue,
      eventStartsAt: row.event_starts_at,
      eventStatus: row.event_status,
    }));
  }

  async function listAllBookings() {
    const rows = db.prepare(
      "SELECT b.*, u.email AS user_email, u.role AS user_role, " +
      "e.title AS event_title, e.city AS event_city, e.venue AS event_venue, e.starts_at AS event_starts_at, e.status AS event_status " +
      "FROM bookings b " +
      "LEFT JOIN users u ON b.user_id = u.id " +
      "JOIN events e ON b.event_id = e.id " +
      "ORDER BY b.created_at DESC"
    ).all();
    return rows.map((row) => ({
      id: row.id,
      reference: row.reference,
      eventId: row.event_id,
      tierId: row.tier_id,
      customerName: row.customer_name,
      quantity: row.quantity,
      totalCents: row.total_cents,
      status: row.status,
      userId: row.user_id,
      userEmail: row.user_email,
      userRole: row.user_role,
      createdAt: row.created_at,
      cancelledAt: row.cancelled_at,
      expiresAt: computeExpiresAt(row.created_at),
      paymentInProgress: Boolean(row.payment_in_progress),
    paidCents: row.paid_cents ?? 0,
    refundedCents: row.refunded_cents ?? 0,
    paidAt: row.paid_at ?? null,
    checkedInAt: row.checked_in_at ?? null,
      eventTitle: row.event_title,
      eventCity: row.event_city,
      eventVenue: row.event_venue,
      eventStartsAt: row.event_starts_at,
      eventStatus: row.event_status,
    }));
  }

  // Atomically release seats: decrement sold by quantity, but never below zero.
  // Returns the number of rows actually changed (0 if the tier didn't have enough
  // sold seats, which means the release already happened or was never applied).
  async function releaseSeats(tierId, quantity) {
    const tierRow = stmtGetTier.get(tierId);
    if (!tierRow) notFound("Ticket tier", tierId);
    if (tierRow.sold < quantity) {
      throw new DomainError(
        ErrorCode.INVALID_STATE,
        `Cannot release ${quantity} seats: tier "${tierId}" only has ${tierRow.sold} sold`,
        { tierId, sold: tierRow.sold, requested: quantity },
      );
    }
    const result = db.prepare(
      "UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?",
    ).run(quantity, tierId, quantity);
    return result.changes;
  }

  async function peekWaitlist(tierId) {
    const tier = stmtGetTier.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    const row = db.prepare("SELECT * FROM waitlist_entries WHERE tier_id = ? ORDER BY joined_at ASC, rowid ASC LIMIT 1").get(tierId);
    return row ? { id: row.id, tierId: row.tier_id, userId: row.user_id, name: row.name, quantity: row.quantity, joinedAt: row.joined_at } : undefined;
  }

  async function getWaitlistEntries(tierId) {
    const tier = stmtGetTier.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);
    const rows = stmtListWaitlistEntries.all(tierId);
    return rows.map((row) => ({
      id: row.id,
      tierId: row.tier_id,
      userId: row.user_id,
      name: row.name,
      quantity: row.quantity,
      joinedAt: row.joined_at,
    }));
  }

  async function createWaitlistEntry({ tierId, userId, name, quantity }) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const tier = stmtGetTier.get(tierId);
      if (!tier) notFound("Ticket tier", tierId);
      const heldSeats = Number(db.prepare("SELECT COALESCE(SUM(quantity), 0) AS total FROM waitlist_offers WHERE tier_id = ? AND status = 'offered'").get(tierId)?.total ?? 0);
      const available = tier.capacity - tier.sold - heldSeats;
      if (available > 0) {
        throw new DomainError(ErrorCode.NOT_SOLD_OUT, `There are still ${available} ticket(s) available`, { tierId, available });
      }
      const existing = stmtGetWaitlistEntryByTierUser.get(tierId, userId);
      if (existing) {
        throw new DomainError(ErrorCode.ALREADY_ON_WAITLIST, `You are already on the waitlist for "${tier.name}"`, { tierId, userId });
      }
      const id = newId();
      const joinedAt = new Date().toISOString();
      stmtCreateWaitlistEntry.run(id, tierId, userId, name, quantity, joinedAt);
      db.exec("COMMIT");
      return { id, tierId, userId, name, quantity, joinedAt };
    } catch (error) {
      if (db.isTransaction) { try { db.exec("ROLLBACK"); } catch {} }
      if (error?.message?.includes("UNIQUE constraint failed: waitlist_entries.tier_id, waitlist_entries.user_id")) {
        throw new DomainError(ErrorCode.ALREADY_ON_WAITLIST, "You are already on this waitlist", { tierId, userId });
      }
      throw error;
    }
  }

  async function getActiveOfferSeats(tierId) {
    const row = stmtGetActiveOffersForTier.get(tierId);
    return Number(row?.total ?? 0);
  }

  async function offerNextWaitlistEntry(tierId, expiresAt) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const tier = stmtGetTier.get(tierId);
      if (!tier) notFound("Ticket tier", tierId);
      const next = db.prepare("SELECT * FROM waitlist_entries WHERE tier_id = ? ORDER BY joined_at ASC, rowid ASC LIMIT 1").get(tierId);
      if (!next) { db.exec("COMMIT"); return null; }
      const held = Number(db.prepare("SELECT COALESCE(SUM(quantity), 0) AS total FROM waitlist_offers WHERE tier_id = ? AND status = 'offered'").get(tierId)?.total ?? 0);
      if (tier.capacity - tier.sold - held < next.quantity) { db.exec("COMMIT"); return null; }
      const id = newId();
      const offeredAt = new Date().toISOString();
      stmtCreateWaitlistOffer.run(id, tierId, next.user_id, next.quantity, offeredAt, expiresAt);
      stmtDeleteWaitlistEntry.run(next.id);
      db.exec("COMMIT");
      return {
        offer: { id, tierId, userId: next.user_id, quantity: next.quantity, status: "offered", offeredAt, expiresAt, acceptedAt: null },
        nextInLine: { id: next.id, tierId, userId: next.user_id, name: next.name, quantity: next.quantity, joinedAt: next.joined_at },
      };
    } catch (error) {
      if (db.isTransaction) { try { db.exec("ROLLBACK"); } catch {} }
      throw error;
    }
  }

  async function acceptWaitlistOfferAndCreateBooking({ offerId, reference, customerName, now }) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const offer = stmtGetWaitlistOffer.get(offerId);
      if (!offer || offer.status !== "offered") { db.exec("ROLLBACK"); return null; }
      const nowIso = new Date(now).toISOString();
      if (offer.expires_at <= nowIso) {
        db.prepare("UPDATE waitlist_offers SET status = 'expired' WHERE id = ? AND status = 'offered'").run(offerId);
        db.exec("COMMIT");
        return null;
      }
      const tier = stmtGetTier.get(offer.tier_id);
      if (!tier) notFound("Ticket tier", offer.tier_id);
      const normalizedRef = normalizeReference(reference);
      if (stmtFindBookingByRef.get(normalizedRef)) throw new DomainError(ErrorCode.CONFLICT, `Booking reference already exists: ${normalizedRef}`, { reference: normalizedRef });
      const accepted = stmtAcceptWaitlistOffer.run(nowIso, offerId);
      if (accepted.changes !== 1) { db.exec("ROLLBACK"); return null; }
      const reserved = stmtReserveSeat.run(offer.quantity, offer.tier_id, offer.quantity);
      if (reserved.changes !== 1) throw new DomainError(ErrorCode.INVALID_STATE, "Reserved waitlist seats are no longer available", { offerId, tierId: offer.tier_id });
      const bookingId = newId();
      const totalCents = tier.price_cents * offer.quantity;
      if (!Number.isSafeInteger(totalCents)) throw new DomainError(ErrorCode.VALIDATION, "Waitlist booking total is too large");
      stmtCreateBooking.run(bookingId, normalizedRef, tier.event_id, offer.tier_id, offer.user_id, customerName, offer.quantity, totalCents, BookingState.PENDING, nowIso);
      db.exec("COMMIT");
      return {
        booking: bookingRowToBooking(stmtGetBooking.get(normalizedRef)),
        offer: { id: offer.id, tierId: offer.tier_id, userId: offer.user_id, quantity: offer.quantity, status: "accepted", offeredAt: offer.offered_at, expiresAt: offer.expires_at, acceptedAt: nowIso },
      };
    } catch (error) {
      if (db.isTransaction) { try { db.exec("ROLLBACK"); } catch {} }
      throw error;
    }
  }


  async function getWaitlistOffer(offerId) {
    const row = stmtGetWaitlistOffer.get(offerId);
    if (!row) return null;
    return {
      id: row.id,
      tierId: row.tier_id,
      userId: row.user_id,
      quantity: row.quantity,
      status: row.status,
      offeredAt: row.offered_at,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at,
    };
  }

  async function listUserActiveOffers(userId, nowMs) {
    const rows = stmtListUserActiveOffers.all(userId, new Date(nowMs).toISOString());
    return rows.map((row) => ({
      id: row.id,
      tierId: row.tier_id,
      userId: row.user_id,
      quantity: row.quantity,
      status: row.status,
      offeredAt: row.offered_at,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at,
    }));
  }

  async function listExpiredOffers(nowMs) {
    const rows = stmtListExpiredOffers.all(new Date(nowMs).toISOString());
    return rows.map((row) => ({
      id: row.id,
      tierId: row.tier_id,
      userId: row.user_id,
      quantity: row.quantity,
      status: row.status,
      offeredAt: row.offered_at,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at,
    }));
  }


  async function expireWaitlistOffer(offerId, nowMs = Date.now()) {
    const result = db.prepare("UPDATE waitlist_offers SET status = 'expired' WHERE id = ? AND status = 'offered' AND expires_at <= ?")
      .run(offerId, new Date(nowMs).toISOString());
    if (result.changes !== 1) return null;
    const row = stmtGetWaitlistOffer.get(offerId);
    return { id: row.id, tierId: row.tier_id, userId: row.user_id, quantity: row.quantity, status: row.status, offeredAt: row.offered_at, expiresAt: row.expires_at, acceptedAt: row.accepted_at };
  }

  return Object.freeze({
    createEvent,
    getEvent,
    updateEvent,
    listEvents,
    createTier,
    getTier,
    listTiers,
    updateTier,
    createBooking,
    getBooking,
    updateBooking,
    findEventByDetails,
    markBookingCheckedIn,
    declineWaitlistOffer,
    claimBookingForPayment,
    completePaymentAttempt,
    transitionBookingAndReleaseSeats,
    listBookingsByUser,
    listAllBookings,
    createUser,
    getUserByEmail,
    getUserById,
    peekWaitlist,
    getWaitlistEntries,
    createWaitlistEntry,
    getActiveOfferSeats,
    offerNextWaitlistEntry,
    acceptWaitlistOfferAndCreateBooking,
    getWaitlistOffer,
    listUserActiveOffers,
    listExpiredOffers,
    expireWaitlistOffer,
    releaseSeats,
    close,
  });
}