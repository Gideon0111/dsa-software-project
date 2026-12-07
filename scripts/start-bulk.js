// Starts the normal server on the throw-away test database made by `npm run seed:bulk`,
// so your real database stays untouched. Same server, same login accounts (copied).
import fs from "node:fs";
import { DEFAULT_DB_PATH } from "../src/db/connection.js";
import { bulkDbPathFor } from "./lib/bulkEvents.js";

const bulkDb = bulkDbPathFor(process.env.TICKETING_DB_PATH || DEFAULT_DB_PATH);
if (!fs.existsSync(bulkDb)) {
  console.error(`No test database at ${bulkDb}. Run: npm run seed:bulk`);
  process.exit(1);
}
process.env.TICKETING_DB_PATH = bulkDb; // src/server.js reads this when it is imported below
console.log(`Using the TEST database: ${bulkDb}`);
await import("../src/server.js");
