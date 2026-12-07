#!/usr/bin/env node
/**
 * Creates staff accounts. Staff cannot sign up themselves: the event team runs this.
 *
 * Usage (on the machine or host that holds the database):
 *   TICKETING_DB_PATH=/path/to/ticketing.sqlite node scripts/create-staff.js tutor1@example.com tutor2@example.com
 *
 * Each account gets a generated password, printed once. Store it somewhere safe.
 * The password is stored only as a hash.
 */
import { randomBytes } from "node:crypto";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createAuthService } from "../src/services/authService.js";
import { DEFAULT_DB_PATH } from "../src/db/connection.js";

const emails = process.argv.slice(2);
if (emails.length === 0) {
  console.error("Usage: node scripts/create-staff.js <email> [<email> ...]");
  process.exit(1);
}

const repository = createSqliteRepository(process.env.TICKETING_DB_PATH || DEFAULT_DB_PATH);
const auth = createAuthService(repository);

let failures = 0;
for (const email of emails) {
  const password = randomBytes(12).toString("base64url");
  try {
    const { user } = await auth.createManagedAccount({ email, password, role: "staff" });
    console.log(`created  ${user.email}  password: ${password}`);
  } catch (error) {
    failures += 1;
    console.log(`FAILED   ${email}  ${error.message}`);
  }
}
if (failures > 0) process.exit(1);
