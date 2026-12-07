// Adds lots of made-up events so you can test search, sorting and paging.
//
// By default your real database is NOT touched. The script makes a throw-away copy
// next to it (data/ticketing.bulk.sqlite, with your accounts) and adds the events there.
// Run the app against the copy with:  npm run start:bulk
//
//   npm run seed:bulk                -> copy (if needed) + add 5,000 events
//   npm run seed:bulk -- 20000       -> add 20,000 events
//   npm run seed:bulk -- --fresh     -> throw the copy away and start again from your real data
//   npm run seed:bulk -- --clear     -> delete the copy
//   npm run seed:bulk -- --main      -> add the events to your REAL database instead
//   npm run seed:bulk -- --main --clear -> remove generated events from your real database
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection, applySchema, applyMigrations, DEFAULT_DB_PATH } from "../src/db/connection.js";
import { addBulkEvents, countBulkEvents, removeBulkEvents, bulkDbPathFor } from "./lib/bulkEvents.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN_DB = process.env.TICKETING_DB_PATH || DEFAULT_DB_PATH;
const BULK_DB = bulkDbPathFor(MAIN_DB);
const KNOWN_FLAGS = new Set(["--fresh", "--clear", "--main", "--help"]);

const args = process.argv.slice(2);
const unknown = args.filter((a) => !KNOWN_FLAGS.has(a) && !/^\d+$/.test(a));
if (unknown.length > 0 || args.includes("--help")) {
  if (unknown.length > 0) console.error(`Unknown option: ${unknown.join(", ")}`);
  console.error("Usage: npm run seed:bulk -- [count] [--fresh | --clear] [--main]   (see the top of scripts/seed-bulk.js)");
  process.exit(unknown.length > 0 ? 1 : 0);
}
const useMain = args.includes("--main");

function removeFiles(file) {
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
}

if (args.includes("--clear")) {
  if (useMain) {
    const db = createConnection(MAIN_DB);
    console.log(`Removed ${removeBulkEvents(db)} generated event(s) from your real database (${MAIN_DB}).`);
    db.close();
  } else {
    removeFiles(BULK_DB);
    console.log(`Deleted the test copy (${BULK_DB}). Your real database was not touched.`);
  }
  process.exit(0);
}

const count = Number(args.find((a) => /^\d+$/.test(a)) ?? 5000);
if (!Number.isSafeInteger(count) || count < 1 || count > 200_000) {
  console.error("Give a number of events between 1 and 200000, e.g. npm run seed:bulk -- 10000");
  process.exit(1);
}

const target = useMain ? MAIN_DB : BULK_DB;
if (!useMain && (args.includes("--fresh") || !fs.existsSync(BULK_DB))) {
  removeFiles(BULK_DB);
  fs.mkdirSync(path.dirname(BULK_DB), { recursive: true });
  if (fs.existsSync(MAIN_DB)) {
    // A consistent snapshot; the real database is opened read-only and never changed.
    const source = new DatabaseSync(MAIN_DB, { readOnly: true });
    source.exec(`VACUUM INTO '${BULK_DB.replaceAll("'", "''")}'`);
    source.close();
    console.log(`Made a test copy of your database: ${BULK_DB}`);
  }
}

const db = createConnection(target);
applySchema(db, fs.readFileSync(path.join(__dirname, "..", "src", "db", "schema.sql"), "utf8"));
applyMigrations(db);

// The generated events need an organizer: the demo one if it exists, otherwise any organizer.
let organizer = db.prepare("SELECT id FROM users WHERE id = 'org-001'").get()
  ?? db.prepare("SELECT id FROM users WHERE role = 'organizer' ORDER BY created_at LIMIT 1").get();
if (!organizer) {
  db.prepare("INSERT INTO users(id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
    .run("org-001", "org@example.com", "$dummy-hash-placeholder", "organizer", new Date().toISOString());
  organizer = { id: "org-001" };
}

const first = countBulkEvents(db) + 1;
const started = performance.now();
const tiers = addBulkEvents(db, organizer.id, count, first);
const seconds = ((performance.now() - started) / 1000).toFixed(2);
console.log(`Added ${count} events (#${first} to #${first + count - 1}) and ${tiers} tiers in ${seconds}s.`);
console.log(`Generated events in ${useMain ? "your REAL database" : "the test copy"}: ${countBulkEvents(db)}`);
db.close();
if (!useMain) console.log("Run the app on the test copy with: npm run start:bulk");
