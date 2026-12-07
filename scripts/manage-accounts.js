#!/usr/bin/env node
/**
 * Lists staff and organizer accounts, and demotes an account to attendee.
 *
 * Usage (set TICKETING_DB_PATH the same way the server does):
 *   node scripts/manage-accounts.js list
 *   node scripts/manage-accounts.js demote someone@example.com
 *
 * A demoted person keeps an old login token until it expires (7 days), so also
 * rotate TOKEN_SECRET on the server to end every session at once.
 */
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_DB_PATH } from "../src/db/connection.js";

const [command, email] = process.argv.slice(2);
const db = new DatabaseSync(process.env.TICKETING_DB_PATH || DEFAULT_DB_PATH);

if (command === "list") {
  const rows = db.prepare("SELECT email, role, created_at FROM users WHERE role <> 'attendee' ORDER BY created_at").all();
  if (rows.length === 0) console.log("No staff or organizer accounts.");
  for (const r of rows) console.log(`${r.role.padEnd(10)} ${r.email}  created ${r.created_at}`);
} else if (command === "demote" && email) {
  const result = db.prepare("UPDATE users SET role = 'attendee' WHERE email = ?").run(email.trim().toLowerCase());
  console.log(result.changes === 1 ? `demoted ${email} to attendee` : `no account found for ${email}`);
} else {
  console.error("Usage: node scripts/manage-accounts.js list | demote <email>");
  process.exit(1);
}
db.close();
