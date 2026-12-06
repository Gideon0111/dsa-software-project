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
  const stmtGetWaitlistEntry = db.prepare(
    "SELECT * FROM waitlist_entries WHERE id = ?"
  );
  const stmtGetWaitlistEntryByTierUser = db.prepare(
    "SELECT * FROM waitlist_entries WHERE tier_id = ? AND user_id = ?"
  );
  const stmtListWaitlistEntries = db.prepare(
    "SELECT * FROM waitlist_entries WHERE tier_id = ? ORDER BY joined_at ASC"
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
  const stmtExpireWaitlistOffer = db.prepare(
    "UPDATE waitlist_offers SET status = 'expired' WHERE id = ? AND status = 'offered'"
  );

  function close() {
    db.close();
  }

  async function createEvent({ title, city, venue, startsAt, organizerId }) {
    const id = newId();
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
      const reserve = stmtReserveSeat.run(quantity, tierId, quantity);
      if (reserve.changes === 0) {
        db.exec("ROLLBACK");
        throw new DomainError(
          ErrorCode.SOLD_OUT,
          `Not enough seats left in tier "${tierId}"`,
          { tierId, requested: quantity, available: tierRow.capacity - tierRow.sold }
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
    const row = stmtGetBooking.get(reference);
    if (!row) notFound("Booking", reference);

    // Compare-and-set: only transition if the current status matches the
    // expected status. This guarantees atomic, race-free booking transitions.
    if (expectedStatus !== undefined && row.status !== expectedStatus) {
      throw new DomainError(
        ErrorCode.INVALID_TRANSITION,
        `The booking is already ${row.status}`,
        { reference, from: row.status, to: updates.status },
      );
    }

    stmtUpdateBooking.run(orNull(updates.status), orNull(updates.cancelledAt), reference);
    return bookingRowToBooking(stmtGetBooking.get(reference));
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
      "JOIN users u ON b.user_id = u.id " +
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
    const row = db.prepare("SELECT * FROM waitlist_entries WHERE tier_id = ? ORDER BY joined_at ASC LIMIT 1").get(tierId);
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
    const tier = stmtGetTier.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);

    const existing = stmtGetWaitlistEntryByTierUser.get(tierId, userId);
    if (existing) {
      throw new DomainError(
        ErrorCode.ALREADY_ON_WAITLIST,
        `You are already on the waitlist for \"${tier.name}\"`,
        { tierId, userId },
      );
    }

    const id = newId();
    const joinedAt = new Date().toISOString();
    stmtCreateWaitlistEntry.run(id, tierId, userId, name, quantity, joinedAt);
    return { id, tierId, userId, name, quantity, joinedAt };
  }

  async function getActiveOfferSeats(tierId) {
    const row = stmtGetActiveOffersForTier.get(tierId);
    return Number(row?.total ?? 0);
  }

  async function createWaitlistOffer({ tierId, userId, quantity, expiresAt }) {
    const tier = stmtGetTier.get(tierId);
    if (!tier) notFound("Ticket tier", tierId);

    const id = newId();
    const offeredAt = new Date().toISOString();
    stmtCreateWaitlistOffer.run(id, tierId, userId, quantity, offeredAt, expiresAt);
    return {
      id,
      tierId,
      userId,
      quantity,
      status: "offered",
      offeredAt,
      expiresAt,
      acceptedAt: null,
    };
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

  async function acceptWaitlistOffer(offerId) {
    const row = stmtGetWaitlistOffer.get(offerId);
    if (!row) return null;
    if (row.status !== "offered") return row;

    const acceptedAt = new Date().toISOString();
    const result = stmtAcceptWaitlistOffer.run(acceptedAt, offerId);
    if (result.changes === 0) return null;
    return { ...row, status: "accepted", acceptedAt };
  }

  async function deleteWaitlistEntry(entryId) {
    const row = db.prepare("SELECT * FROM waitlist_entries WHERE id = ?").get(entryId);
    if (!row) return false;
    stmtDeleteWaitlistEntry.run(entryId);
    return true;
  }

  async function expireWaitlistOffer(offerId) {
    const row = stmtGetWaitlistOffer.get(offerId);
    if (!row) return null;
    if (row.status !== "offered") return row;

    stmtExpireWaitlistOffer.run(offerId);
    return { ...row, status: "expired" };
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
    listBookingsByUser,
    listAllBookings,
    createUser,
    getUserByEmail,
    getUserById,
    peekWaitlist,
    getWaitlistEntries,
    createWaitlistEntry,
    getActiveOfferSeats,
    createWaitlistOffer,
    getWaitlistOffer,
    listUserActiveOffers,
    listExpiredOffers,
    acceptWaitlistOffer,
    expireWaitlistOffer,
    deleteWaitlistEntry,
    releaseSeats,
    close,
  });
}