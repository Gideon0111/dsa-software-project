import { createCheckinService } from "./services/checkinService.js";
import { resolveTicketSecret } from "./lib/ticketToken.js";
import { createRateLimiter } from "./lib/rateLimit.js";
import { loadConfig } from "./config.js";
import { createApp } from "./http/app.js";
import { createSqliteRepository } from "./repositories/sqlite.js";
import { DEFAULT_DB_PATH } from "./db/connection.js";
import { createEventService } from "./services/eventService.js";
import { createBookingService } from "./services/bookingService.js";
import { createWaitlistService } from "./services/waitlistService.js";
import { createMaintenanceJob } from "./jobs/maintenance.js";
import { createAuthService } from "./services/authService.js";
import { charge, refund } from "./lib/mockPaymentGateway.js";
import { registerApiRoutes } from "./http/apiRoutes.js";
import { registerAuthRoutes } from "./http/authRoutes.js";

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

// Fail fast if the token signing secret is not configured. Without it,
// every token is forgeable, so the server must not start.
if (!process.env.TOKEN_SECRET || process.env.TOKEN_SECRET.length < 16) {
  console.error(
    "TOKEN_SECRET: must be set to at least 16 characters before starting the server"
  );
  process.exit(1);
}

const repository = createSqliteRepository(process.env.TICKETING_DB_PATH || DEFAULT_DB_PATH);
const eventService = createEventService(repository);
const waitlistService = createWaitlistService(repository);
const bookingService = createBookingService(repository, { charge, refund }, { waitlistService });
const authService = createAuthService(repository);

const maintenanceJob = createMaintenanceJob({ repository, waitlistService });
// Run maintenance every 60 seconds.
const maintenanceInterval = setInterval(() => {
  maintenanceJob.run().catch((error) => {
    console.error("Maintenance job error:", error);
  });
}, 60 * 1000);
maintenanceInterval.unref(); // don't keep the process alive

// Build 9 wiring. Startup fails if TICKET_SECRET is missing or too short.
const checkinService = createCheckinService(repository, { secret: resolveTicketSecret(process.env) });
const loginLimiter = createRateLimiter({ max: 10, windowMs: 15 * 60 * 1000 });
const checkinLimiter = createRateLimiter({ max: 120, windowMs: 60 * 1000 });

const server = createApp({
  publicDir: config.publicDir,
  maxBodyBytes: config.maxBodyBytes,
  registerRoutes(router) {
    registerAuthRoutes(router, authService, { loginLimiter });
    registerApiRoutes(router, eventService, bookingService, waitlistService, { checkinService, checkinLimiter });
  },
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${config.port} is already in use. Try another one, for example: PORT=3001 npm start`);
  } else {
    console.error("Server error:", error);
  }
  process.exit(1);
});

server.listen(config.port, () => {
  console.log(`Event Ticketing server running at http://localhost:${server.address().port}`);
});

function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`);
  repository.close();
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 10_000).unref(); // give up waiting after 10 seconds
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
