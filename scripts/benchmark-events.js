// Times event search, sorting and paging at different sizes. Uses a throw-away database in
// the temp folder, so none of your data is touched.
//
//   npm run benchmark:events              -> 1,000 / 10,000 / 50,000 events
//   npm run benchmark:events -- 100000    -> your own sizes
import { performance } from "node:perf_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection, applySchema, applyMigrations } from "../src/db/connection.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { filterEvents, sortEvents } from "../src/domain/eventSearch.js";
import { paginate } from "../src/domain/pagination.js";
import { addBulkEvents } from "./lib/bulkEvents.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(path.join(__dirname, "..", "src", "db", "schema.sql"), "utf8");
const sizes = process.argv.slice(2).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
const SIZES = sizes.length ? sizes : [1_000, 10_000, 50_000];
const RUNS = 5;

function best(fn, runs = RUNS) {
  let fastest = Infinity;
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    fn();
    fastest = Math.min(fastest, performance.now() - start);
  }
  return fastest;
}
const ms = (n) => `${n.toFixed(n < 10 ? 2 : 1)} ms`;

const results = [];
for (const size of SIZES) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-events-"));
  const dbPath = path.join(dir, "bench.sqlite");
  try {
    const db = createConnection(dbPath);
    applySchema(db, schemaSql);
    applyMigrations(db);
    db.prepare("INSERT INTO users(id, email, password_hash, role, created_at) VALUES ('org', 'o@x.test', 'h', 'organizer', ?)")
      .run(new Date().toISOString());
    addBulkEvents(db, "org", size);
    db.close();

    const repository = createSqliteRepository(dbPath);
    try {
      // Loading every published event with its tier totals from SQLite: what each /api/events call does today.
      await repository.listEvents(); // warm-up
      const loadStart = performance.now();
      const summaries = await repository.listEvents();
      const loadMs = performance.now() - loadStart;

      const sorted = sortEvents(summaries, "date");
      results.push({
        events: size,
        "load from SQLite": ms(loadMs),
        "sort by date": ms(best(() => sortEvents(summaries, "date"))),
        "sort by price": ms(best(() => sortEvents(summaries, "price"))),
        "sort by seats": ms(best(() => sortEvents(summaries, "availability"))),
        "Array.sort (date)": ms(best(() => [...summaries].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)))),
        filter: ms(best(() => filterEvents(summaries, { q: "jazz", city: "Lagos", onlyAvailable: true }))),
        "cut one page": ms(best(() => paginate(sorted, { page: 3, pageSize: 12 }))),
      });
    } finally {
      repository.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log("\nBest of 5 runs (the SQLite load is a single timed run). Lower is better.\n");
console.table(results);
console.log("If 'load from SQLite' dwarfs the sort columns, the database read is the bottleneck, not the sorting.");
