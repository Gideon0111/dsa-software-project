import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applySchema, applyMigrations, getSchemaVersion } from "../src/db/connection.js";

function openTempDb(t, suffix) {
  const dbPath = path.join(os.tmpdir(), `test-migration-${suffix}-${Date.now()}.sqlite`);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON");
  t.after(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
    fs.rmSync(dbPath, { force: true });
  });
  return { db, dbPath };
}

describe("Build 7: Database Migration (PRAGMA user_version)", () => {
  test("migration adds organizer_id to existing events table", (t) => {
    const { db } = openTempDb(t, "existing-events");

    db.exec(`
      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        city TEXT NOT NULL,
        venue TEXT NOT NULL,
        starts_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED')),
        tier_ids TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('organizer', 'attendee', 'staff'))
      );
      CREATE TABLE bookings (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL UNIQUE,
        event_id TEXT NOT NULL REFERENCES events(id),
        tier_id TEXT NOT NULL REFERENCES events(id),
        user_id TEXT REFERENCES users(id),
        customer_name TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 10),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled', 'refunded', 'checked_in')),
        created_at TEXT NOT NULL,
        cancelled_at TEXT
      );
    `);

    const eventsColsBefore = db.prepare("PRAGMA table_info(events)").all().map((r) => r.name);
    assert.ok(!eventsColsBefore.includes("organizer_id"), "organizer_id should not exist before migration");

    const versionBefore = getSchemaVersion(db);
    assert.equal(versionBefore, 0, "version should be 0 before migration");

    applySchema(db, fs.readFileSync(path.join("src", "db", "schema.sql"), "utf8"));

    const eventsColsAfterSchema = db.prepare("PRAGMA table_info(events)").all().map((r) => r.name);
    assert.ok(!eventsColsAfterSchema.includes("organizer_id"), "CREATE TABLE IF NOT EXISTS should not add column");

    applyMigrations(db);

    const eventsColsAfter = db.prepare("PRAGMA table_info(events)").all().map((r) => r.name);
    assert.ok(eventsColsAfter.includes("organizer_id"), "organizer_id should exist after migration");

    const versionAfter = getSchemaVersion(db);
    assert.equal(versionAfter, 3, "version should be 3 after migration");
  });

  test("migration adds created_at to existing users table", (t) => {
    const { db } = openTempDb(t, "existing-users");

    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('organizer', 'attendee', 'staff'))
      );
    `);

    const usersColsBefore = db.prepare("PRAGMA table_info(users)").all().map((r) => r.name);
    assert.ok(!usersColsBefore.includes("created_at"), "created_at should not exist before migration");

    applySchema(db, fs.readFileSync(path.join("src", "db", "schema.sql"), "utf8"));
    applyMigrations(db);

    const usersColsAfter = db.prepare("PRAGMA table_info(users)").all().map((r) => r.name);
    assert.ok(usersColsAfter.includes("created_at"), "created_at should exist after migration");

    const versionAfter = getSchemaVersion(db);
    assert.equal(versionAfter, 3, "version should be 3 after migration");
  });

  test("migration is idempotent on already-migrated database", (t) => {
    const { db } = openTempDb(t, "already-migrated");

    applySchema(db, fs.readFileSync(path.join("src", "db", "schema.sql"), "utf8"));
    applyMigrations(db);

    const versionAfterFirst = getSchemaVersion(db);
    assert.equal(versionAfterFirst, 3);

    applyMigrations(db);
    const versionAfterSecond = getSchemaVersion(db);
    assert.equal(versionAfterSecond, 3, "version should remain 3 on re-run");

    const eventsCols = db.prepare("PRAGMA table_info(events)").all().map((r) => r.name);
    assert.ok(eventsCols.includes("organizer_id"), "organizer_id should still exist");
  });

  test("fresh database gets correct schema version", (t) => {
    const { db } = openTempDb(t, "fresh");

    applySchema(db, fs.readFileSync(path.join("src", "db", "schema.sql"), "utf8"));
    applyMigrations(db);

    const version = getSchemaVersion(db);
    assert.equal(version, 3, "fresh DB should have version 3 after migration");

    const eventsCols = db.prepare("PRAGMA table_info(events)").all().map((r) => r.name);
    assert.ok(eventsCols.includes("organizer_id"), "fresh DB should have organizer_id");
    const bookingCols = db.prepare("PRAGMA table_info(bookings)").all().map((r) => r.name);
    assert.ok(bookingCols.includes("payment_in_progress"), "fresh DB should have the payment claim column");

    const usersCols = db.prepare("PRAGMA table_info(users)").all().map((r) => r.name);
    assert.ok(usersCols.includes("created_at"), "fresh DB should have created_at");
  });

  test("migration 3 adds the payment claim column without losing existing bookings", (t) => {
    const { db } = openTempDb(t, "payment-claim-v3");
    db.exec(`
      CREATE TABLE bookings (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL UNIQUE,
        event_id TEXT NOT NULL,
        tier_id TEXT NOT NULL,
        user_id TEXT,
        customer_name TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        total_cents INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        cancelled_at TEXT
      );
      INSERT INTO bookings (id, reference, event_id, tier_id, user_id, customer_name, quantity, total_cents, status, created_at)
      VALUES ('booking-1', 'KEEP-ME', 'event-1', 'tier-1', 'user-1', 'Attendee', 1, 5000, 'pending', '2026-12-01T10:00:00.000Z');
      PRAGMA user_version = 2;
    `);

    applyMigrations(db);
    const columns = db.prepare("PRAGMA table_info(bookings)").all().map((row) => row.name);
    assert.ok(columns.includes("payment_in_progress"));
    const booking = db.prepare("SELECT * FROM bookings WHERE reference = ?").get("KEEP-ME");
    assert.equal(booking.status, "pending");
    assert.equal(booking.customer_name, "Attendee");
    assert.equal(booking.payment_in_progress, 0);
    assert.equal(getSchemaVersion(db), 3);
  });

  test("data is preserved through migration on existing database", (t) => {
    const { db } = openTempDb(t, "data-preserved");

    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('organizer', 'attendee', 'staff'))
      );
      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        city TEXT NOT NULL,
        venue TEXT NOT NULL,
        starts_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED')),
        tier_ids TEXT NOT NULL DEFAULT '[]'
      );
    `);

    db.prepare("INSERT INTO users(id, email, password_hash, role) VALUES (?, ?, ?, ?)").run(
      "user-1", "alice@example.com", "hash123", "organizer"
    );
    db.prepare("INSERT INTO events(id, title, city, venue, starts_at, status, tier_ids) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "evt-1", "Existing Event", "Lagos", "Hall", "2027-06-01T19:00:00Z", "DRAFT", "[]"
    );

    const userBefore = db.prepare("SELECT * FROM users WHERE id = ?").get("user-1");
    assert.equal(userBefore.email, "alice@example.com");

    const eventBefore = db.prepare("SELECT * FROM events WHERE id = ?").get("evt-1");
    assert.equal(eventBefore.title, "Existing Event");

    applySchema(db, fs.readFileSync(path.join("src", "db", "schema.sql"), "utf8"));
    applyMigrations(db);

    const userAfter = db.prepare("SELECT * FROM users WHERE id = ?").get("user-1");
    assert.equal(userAfter.email, "alice@example.com");
    assert.equal(userAfter.role, "organizer");

    const eventAfter = db.prepare("SELECT * FROM events WHERE id = ?").get("evt-1");
    assert.equal(eventAfter.title, "Existing Event");
    assert.equal(eventAfter.status, "DRAFT");

    assert.equal(eventAfter.organizer_id, null, "organizer_id should be null for pre-existing event");
    assert.equal(userAfter.created_at, "", "created_at should default to empty string for pre-existing user");
  });
});
