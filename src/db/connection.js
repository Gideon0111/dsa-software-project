import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// CHANGED: anchored to the project folder, so `npm start` and `npm run seed` always use the SAME database file wherever the command is run from.
const DEFAULT_DB_PATH = path.resolve(__dirname, "..", "..", "data", "ticketing.sqlite");

export function resolveDbPath(dbPath) {
  return dbPath || process.env.TICKETING_DB_PATH || DEFAULT_DB_PATH;
}

export function openDatabase(dbPath) {
  const target = resolveDbPath(dbPath);

// Ensure the directory exists so a fresh file-based DB can be created.
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });

  const db = new DatabaseSync(target);

  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

export function applySchema(db, schemaSql) {

  const cleaned = schemaSql
    .split("\n")
    .map((line) => {
      const commentIdx = line.indexOf("--");
      return commentIdx === -1 ? line : line.slice(0, commentIdx);
    })
    .join("\n");

  const statements = cleaned
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const statement of statements) {
    db.exec(statement);
  }
}

// ── Schema versioning (PRAGMA user_version) ──────────────────────────────
export function getSchemaVersion(db) {
  const row = db.prepare("PRAGMA user_version").get();
  return row?.user_version ?? 0;
}

export function setSchemaVersion(db, version) {
  db.exec(`PRAGMA user_version = ${version}`);
}

export function applyMigrations(db) {
  const version = getSchemaVersion(db);

  if (version < 1) {
    const eventsCols = db.prepare("PRAGMA table_info(events)").all().map((row) => row.name);
    const usersCols = db.prepare("PRAGMA table_info(users)").all().map((row) => row.name);

    db.exec("BEGIN IMMEDIATE");
    try {
      if (!eventsCols.includes("organizer_id")) {
        db.exec("ALTER TABLE events ADD COLUMN organizer_id TEXT REFERENCES users(id)");
      }
      if (!usersCols.includes("created_at")) {
        db.exec("ALTER TABLE users ADD COLUMN created_at TEXT NOT NULL DEFAULT ''");
      }
      setSchemaVersion(db, 1);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* ignore rollback errors */ }
      throw error;
    }
  }

  // ── Migration 2: waitlist tables (Build 8) ──
  if (version < 2) {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const schemaSql = fs.readFileSync(path.join(__dirname, "..", "db", "schema.sql"), "utf8");

    db.exec("BEGIN IMMEDIATE");
    try {
      const statements = schemaSql
        .split("\n")
        .map((line) => {
          const commentIdx = line.indexOf("--");
          return commentIdx === -1 ? line : line.slice(0, commentIdx);
        })
        .join("\n")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const statement of statements) {
        db.exec(statement);
      }
      setSchemaVersion(db, 2);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* ignore rollback errors */ }
      throw error;
    }
  }

  // Migration 3: durable payment claim prevents maintenance expiry racing a
  // gateway charge. Existing booking data is preserved.
  if (getSchemaVersion(db) < 3) {
    const bookingCols = db.prepare("PRAGMA table_info(bookings)").all().map((row) => row.name);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!bookingCols.includes("payment_in_progress")) {
        db.exec("ALTER TABLE bookings ADD COLUMN payment_in_progress INTEGER NOT NULL DEFAULT 0 CHECK (payment_in_progress IN (0, 1))");
      }
      setSchemaVersion(db, 3);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  // Migration 4: money ledger on bookings. Records what was charged and what
  // was refunded, so revenue stays correct after partial and 0% refunds.
  // Backfill is limited to what the database can prove: bookings that are
  // paid or checked in were charged in full. Older cancelled or refunded
  // bookings have no recorded charge and are left at 0. paid_at for backfilled
  // rows is the booking creation time, an approximation.
  if (getSchemaVersion(db) < 4) {
    const bookingCols = db.prepare("PRAGMA table_info(bookings)").all().map((row) => row.name);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!bookingCols.includes("paid_cents")) {
        db.exec("ALTER TABLE bookings ADD COLUMN paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0)");
      }
      if (!bookingCols.includes("refunded_cents")) {
        db.exec("ALTER TABLE bookings ADD COLUMN refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0)");
      }
      if (!bookingCols.includes("paid_at")) {
        db.exec("ALTER TABLE bookings ADD COLUMN paid_at TEXT");
      }
      db.exec(
        "UPDATE bookings SET paid_cents = total_cents, paid_at = COALESCE(paid_at, created_at) " +
        "WHERE status IN ('paid', 'checked_in') AND paid_cents = 0 AND paid_at IS NULL"
      );
      setSchemaVersion(db, 4);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  // Migration 5: database-level duplicate guard for events. Refuses to run if
  // existing data already contains duplicates, so nothing is silently dropped.
  if (getSchemaVersion(db) < 5) {
    const hasEvents = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'events'").get();
    if (!hasEvents) {
      setSchemaVersion(db, 5);
    } else {
    const duplicates = db.prepare(
      "SELECT COUNT(*) AS n FROM (SELECT 1 FROM events GROUP BY lower(trim(title)), lower(trim(city)), lower(trim(venue)), starts_at HAVING COUNT(*) > 1)"
    ).get();
    if (duplicates.n > 0) {
      throw new Error(`Migration 5 blocked: ${duplicates.n} duplicate event group(s) exist. Resolve them before upgrading.`);
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_events_identity ON events(lower(trim(title)), lower(trim(city)), lower(trim(venue)), starts_at)");
      setSchemaVersion(db, 5);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
    }
  }

  // Migration 6: check-in time. A ticket moves paid -> checked_in exactly once.
  if (getSchemaVersion(db) < 6) {
    const bookingCols = db.prepare("PRAGMA table_info(bookings)").all().map((row) => row.name);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!bookingCols.includes("checked_in_at")) {
        db.exec("ALTER TABLE bookings ADD COLUMN checked_in_at TEXT");
      }
      setSchemaVersion(db, 6);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }
}
//Open the default database and apply the schema. Convenience entry point used by the repository and the seed script.
export function createConnection(dbPath) {
  const db = openDatabase(dbPath);
  return db;
}

export { DEFAULT_DB_PATH };