import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createConnection, applySchema, applyMigrations } from "../src/db/connection.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { addBulkEvents, countBulkEvents, removeBulkEvents, bulkDbPathFor } from "../scripts/lib/bulkEvents.js";

const PINNED_START = "2027-01-15T00:00:00.000Z";

function makeDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bulk-events-"));
  const dbPath = path.join(dir, "t.sqlite");
  const db = createConnection(dbPath);
  applySchema(db, fs.readFileSync(path.join("src", "db", "schema.sql"), "utf8"));
  applyMigrations(db);
  db.prepare("INSERT INTO users(id,email,password_hash,role,created_at) VALUES ('org','o@x.test','h','organizer','2026-12-01T00:00:00Z')").run();
  t.after(() => { try { db.close(); } catch { /* already closed */ } fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, dbPath, dir };
}

describe("bulk event generator", () => {
  test("creates events the app can list: valid statuses, tiers found, prices and seats worked out", async (t) => {
    const { db, dbPath } = makeDb(t);
    assert.ok(addBulkEvents(db, "org", 200) >= 200);
    assert.equal(countBulkEvents(db), 200);
    db.close();

    const repo = createSqliteRepository(dbPath);
    t.after(() => repo.close());
    const all = await repo.listEvents({ publishedOnly: false });
    assert.equal(all.length, 200);
    assert.ok(all.every((e) => e.tierCount >= 1 && e.minPriceCents !== null), "every event must see its tiers");
    assert.ok(all.every((e) => ["PUBLISHED", "DRAFT"].includes(e.status)));
    assert.ok(all.every((e) => e.seatsAvailable >= 0));
    const published = await repo.listEvents();
    assert.ok(published.length > 150 && published.length < 200, "about 8% are drafts");
  });

  test("every generated event starts in the future, whenever the script is run", (t) => {
    const { db } = makeDb(t);
    addBulkEvents(db, "org", 300);
    const earliest = db.prepare("SELECT MIN(starts_at) AS first FROM events").get().first;
    assert.ok(Date.parse(earliest) > Date.now());
  });

  test("is repeatable, continues numbering, and can be cleared", (t) => {
    const a = makeDb(t);
    const b = makeDb(t);
    addBulkEvents(a.db, "org", 20, 1, { startDate: PINNED_START });
    addBulkEvents(b.db, "org", 20, 1, { startDate: PINNED_START });
    const rows = (db) => db.prepare("SELECT title, city, venue, starts_at FROM events ORDER BY title").all();
    assert.deepEqual(rows(a.db), rows(b.db), "the same call gives the same events");

    addBulkEvents(a.db, "org", 5, countBulkEvents(a.db) + 1);
    assert.equal(countBulkEvents(a.db), 25);
    assert.ok(a.db.prepare("SELECT 1 FROM events WHERE title LIKE '% #25'").get());
    assert.equal(removeBulkEvents(a.db), 25);
    assert.equal(countBulkEvents(a.db), 0);
  });

  test("removeBulkEvents keeps generated events that already have bookings", (t) => {
    const { db } = makeDb(t);
    addBulkEvents(db, "org", 3);
    const tier = db.prepare("SELECT id, event_id FROM ticket_tiers LIMIT 1").get();
    db.prepare(
      "INSERT INTO bookings(id,reference,event_id,tier_id,user_id,customer_name,quantity,total_cents,status,created_at) VALUES ('b','REF-1',?,?,'org','N',1,100,'pending','2026-12-01T00:00:00Z')",
    ).run(tier.event_id, tier.id);
    assert.equal(removeBulkEvents(db), 2);
    assert.equal(countBulkEvents(db), 1);
  });

  test("the test database lives next to the real one", () => {
    assert.equal(bulkDbPathFor(path.join("data", "ticketing.sqlite")), path.join("data", "ticketing.bulk.sqlite"));
  });
});

describe("scripts/seed-bulk.js keeps your real database safe", () => {
  function run(script, args, env) {
    return spawnSync(process.execPath, ["--no-warnings", script, ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
  }
  const snapshot = (file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    const out = JSON.stringify([
      db.prepare("SELECT id, title, status FROM events ORDER BY id").all(),
      db.prepare("SELECT id, email, role FROM users ORDER BY id").all(),
    ]);
    db.close();
    return out;
  };

  test("default run copies the database and adds events to the copy only; --clear deletes the copy", (t) => {
    const { db, dbPath, dir } = makeDb(t);
    db.prepare("INSERT INTO events(id,title,city,venue,starts_at,status,organizer_id,tier_ids) VALUES ('e1','My Real Event','Lagos','Hall','2030-01-01T10:00:00.000Z','PUBLISHED','org','[]')").run();
    db.close();
    const before = snapshot(dbPath);
    const copy = bulkDbPathFor(dbPath);

    const seeded = run("scripts/seed-bulk.js", ["150"], { TICKETING_DB_PATH: dbPath });
    assert.equal(seeded.status, 0, seeded.stderr);
    assert.equal(snapshot(dbPath), before, "the real database must be unchanged");
    const c = new DatabaseSync(copy, { readOnly: true });
    assert.equal(c.prepare("SELECT COUNT(*) AS n FROM events").get().n, 151, "your event plus 150 generated ones");
    assert.ok(c.prepare("SELECT 1 FROM events WHERE title = 'My Real Event'").get());
    assert.equal(c.prepare("PRAGMA user_version").get().user_version >= 4, true);
    c.close();

    const more = run("scripts/seed-bulk.js", ["50"], { TICKETING_DB_PATH: dbPath });
    assert.equal(more.status, 0, more.stderr);
    const c2 = new DatabaseSync(copy, { readOnly: true });
    assert.equal(c2.prepare("SELECT COUNT(*) AS n FROM events WHERE title LIKE '% #%'").get().n, 200, "a second run adds to the copy");
    c2.close();

    const cleared = run("scripts/seed-bulk.js", ["--clear"], { TICKETING_DB_PATH: dbPath });
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.equal(fs.existsSync(copy), false);
    assert.equal(snapshot(dbPath), before, "the real database is still unchanged");
  });

  test("--main writes to the real database, and --main --clear removes only the generated events", (t) => {
    const { db, dbPath } = makeDb(t);
    db.close();
    assert.equal(run("scripts/seed-bulk.js", ["40", "--main"], { TICKETING_DB_PATH: dbPath }).status, 0);
    assert.equal(fs.existsSync(bulkDbPathFor(dbPath)), false, "no copy is made with --main");
    let d = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(d.prepare("SELECT COUNT(*) AS n FROM events").get().n, 40);
    d.close();
    assert.equal(run("scripts/seed-bulk.js", ["--main", "--clear"], { TICKETING_DB_PATH: dbPath }).status, 0);
    d = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(d.prepare("SELECT COUNT(*) AS n FROM events").get().n, 0);
    d.close();
  });

  test("rejects unknown options and silly counts without touching anything", (t) => {
    const { db, dbPath } = makeDb(t);
    db.close();
    assert.equal(run("scripts/seed-bulk.js", ["--wipe"], { TICKETING_DB_PATH: dbPath }).status, 1);
    assert.equal(run("scripts/seed-bulk.js", ["999999"], { TICKETING_DB_PATH: dbPath }).status, 1);
    assert.equal(fs.existsSync(bulkDbPathFor(dbPath)), false);
  });

  test("start-bulk refuses to start when there is no test copy yet", (t) => {
    const { db, dbPath } = makeDb(t);
    db.close();
    const res = run("scripts/start-bulk.js", [], { TICKETING_DB_PATH: dbPath });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /npm run seed:bulk/);
  });
});
