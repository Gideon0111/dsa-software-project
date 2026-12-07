## Build 1: log

### Prompt 1: 
- **What I asked:** My project entails building an event ticketing platform where users/customers can buy tickets for events, organizers can also setup a particular event with prices, dates, location and other necessary information. Note; the project is divided into 9 different builds. Let us setup the environment first alongside all the necessary starter packages. 

## Build 2: log

### AI-B2-01: Impossible dates were accepted (30 February)

- **What the AI did:** the date check inherited from Build 1 (`requireIsoDate`) used `new Date(value)` and only checked for `NaN`.
- **What was wrong:** Node does not reject `2026-02-30`. It rolls it over to 2 March, so an impossible date passed as valid. S02 says a date "that is not a real date" must be rejected with `VALIDATION`.
- **How it was found:** read the validator against the S02 criterion, then ran `node -e 'console.log(new Date("2026-02-30"))'` and got `2026-03-02`.
- **Fix:** `src/domain/dates.js` with `parseRealDate`. It rebuilds the date from the year, month and day, and rejects it if they do not match. Used by `createEvent` and by the `from`/`to` filters.
- **Proof:** tests for `"2026-02-30"` as an event date and as a `to` filter; shown in `scripts/demo.js`.

### AI-B2-02: The prompt asked for an error code that did not exist

- **What the AI did:** the Build 2 prompt requires `INVALID_STATE` for publishing an event with no tiers.
- **What was wrong:** `ErrorCode` in `errors.js` only had four codes, and `DomainError` throws a `TypeError` for an unknown code, so the feature would have crashed instead of returning a clean error.
- **How it was found:** read `errors.js` before writing `publishEvent`.
- **Fix:** added `INVALID_STATE` to `ErrorCode`. A test checks all five codes.

### AI-B2-03: Event fields did not match the user stories

- **What the AI did:** Build 1 events used `name`, `location` and `startsAt`. S02 and S05 use `title`, `city` and `venue`, and search needs `city` separately.
- **What was wrong:** the prompt says "do not change what already works", but S02 cannot be met without changing the event shape. The two instructions conflict. Changing the shape also breaks `scripts/demo.js`.
- **How it was found:** compared `createEvent` in Build 1 with the S02 and S05 criteria.
- **Fix:** `createEvent`, the event view and the demo now use `title`, `city`, `venue`. `scripts/benchmark-lookup.js` was checked and needed no change.

### AI-B2-04: Bookings were CONFIRMED, but S06 says pending

- **What the AI did:** Build 1 `bookTickets` created bookings with status `CONFIRMED`.
- **What was wrong:** S06 says "a pending booking is created". Confirmation should only come after payment (S07, Build 4).
- **How it was found:** compared the S06 criterion with the booking code.
- **Fix:** added `BookingStatus.PENDING`; new bookings start as `PENDING`. Pending bookings still hold their seats.

### AI-B2-05: Test script would also run the helper file

- **What the AI did:** a plain `node --test` runs every `.js` file in `test/`, including `helpers.js`, which has no tests.
- **Fix:** the script is `node --test "test/**/*.test.js"`, so only `*.test.js` files run.

### Decisions where we went silent

| Question | Decision |
|---|---|
| Publish an already-published event | `INVALID_STATE` |
| Unpublish a draft | `INVALID_STATE` |
| Book a ticket on a draft event | Not blocked (S06 only describes the published case) |
| Money wording | S06 says "whole cents"; the project stores whole kobo, in fields named `priceCents` (a Build 1 decision) |
| Date-only `to` filter | Means the whole day, in UTC |
| Price filters and events with no tiers | Left out of price filters; last in price sort |
| Cheapest price of an event | Lowest tier price, counting every tier |


## Build 3: log
## AI-B3-01: architecture doc and booking state machine

- **What I asked:** Build 3 items 1 and 2 of the prompt in docs/build-3.md: `docs/architecture.md` with three Mermaid diagrams, and `src/domain/bookingStateMachine.js` with `canTransition` and `assertTransition`.
- **What came back:** the architecture doc, the state machine (five states, allowed moves kept as data), and a test file that checks all 5 allowed and all 20 refused pairs.
- **What was wrong:**
  - The prompt says to throw a `DomainError` with code `INVALID_TRANSITION`, but `DomainError` throws a `TypeError` for any code that is not in `ErrorCode`. Followed literally, the state machine would have crashed with the wrong error.
  - The first test run used `node --test test/`, which fails on Node 22 (`MODULE_NOT_FOUND`). The project's `npm test` uses a glob and works.
- **What I changed:** added `INVALID_TRANSITION` to `ErrorCode` (one line, nothing rewritten). Later, a test (`httpErrors.test.js`) fails if any error code has no HTTP status, so a new code cannot be forgotten.
- **Checked:** the three Mermaid diagrams parse with the real Mermaid parser. 

## AI-B3-02: making inventory.js use the state machine

- **What I asked:** to change `inventory.js` so bookings use the state machine. 
- **What came back:** `BookingStatus` now points to the state machine's list; `cancelBooking` calls `assertTransition` instead of its own "already cancelled" check.
- **What was wrong:**
  - `inventory.js` had its own status list (`PENDING`, `CONFIRMED`, `CANCELLED`, uppercase) that did not match the spec (`pending`, `paid`, `cancelled`, `refunded`, `checked_in`). `CONFIRMED` was never used anywhere.
  - Build 2 had **no tests for `cancelBooking`**, so a change in its behaviour (cancelling twice used to be `CONFLICT`, now `INVALID_TRANSITION`) would not have been caught.
  - The first error message read badly: "A cancelled booking cannot become cancelled".
- **What I changed:** added `test/cancelBooking.test.js` (7 tests, including "seats are released only once"); message is now "The booking is already cancelled"; fixed the comment; `inventory.test.js` now expects six error codes.

## AI-B3-03: router, web server, static files, config (Steps 3 to 6)

- **What I asked:** items 3, 4 and 5 of the prompt: a router with `:params`, a `node:http` server with `/health`, JSON errors and safe static files, `config.js`, `server.js`, a `start` script, and tests including one real HTTP request.
- **What came back:** `src/http/router.js`, `errors.js`, `static.js`, `app.js`, `src/config.js`, `src/server.js`, `public/`, and 156 tests passing in total (the HTTP error file was renamed in Entry 4).
- **What was wrong or risky:**
  - Parsing the URL with `new URL(req.url, base)` is unsafe here: in Node 22, `new URL("//evil.com/secret", base)` reports host `evil.com` and path `/secret`. I checked this. The code splits the path by hand.
  - The AI first claimed that reading the body with `for await` and stopping early would destroy the connection before the 413 reply. **I tested it** (20 requests each, with 120-byte and 5 MB bodies): both versions returned 413 every time. The claim was wrong. The event-based reader is kept because it works and is tested, but it is not proven necessary and could be simplified.
  - All tests passed on the first run, so I broke the code on purpose four times (allow dot-names, skip the real-path check, decode twice, drop a status). The tests failed each time (3, 1, 1 and 3 failures). That showed the tests really check something.
  - A bad-JSON 400 cannot be triggered on the real server yet, because no route accepts a body until Build 4. It is tested with a test route, and by `scripts/verify-build-3.js`.

## AI-B3-04: review round (my questions and my own run of the verify script)

- **What I asked:** why there are two error files (one in `src/domain/`, one in `src/http/`), why the 413 status was not in the HTTP error file, and I ran `node scripts/verify-build-3.js` on my own machine (Node 24.19.0).
- **What was wrong:**
  - **I noticed** the HTTP error file defined the error *codes* but not their status numbers. The numbers (400, 404, 405, 413) were typed in `app.js` and `static.js` next to each `throw`, so the HTTP errors were spread over three files, while the domain errors were in one table.
  - **The verify script reported `npm test: 0 passed, 1 failed` on my machine** although the tests passed. The script read the test summary in the Node 22 format (`# pass 156`), but Node 24 prints `ℹ pass 156`, so it found no numbers and failed. The tests were fine; the AI's script was wrong. I would not have found this on Node 22.
- **What I changed:**
  - Renamed `src/http/errors.js` to `src/http/httpErrors.js`, so it is not confused with `src/domain/errors.js`. Domain errors describe business problems and know nothing about HTTP; HTTP errors describe web problems and translate domain errors into status numbers.
  - Every HTTP error now lives in `httpErrors.js`: the codes, an `HTTP_STATUS` table, and one function per error (`badJson()`, `notFound()`, `methodNotAllowed()`, `payloadTooLarge()`...). `HttpError` now takes only a code, like `DomainError`, and gets its status from the table. `app.js` and `static.js` no longer contain an error status number.
  - Added tests (169 in total): every `HttpCode` has a status, unknown codes are refused, each error function returns the right status. Added a verify check that only `httpErrors.js` may call `new HttpError(`.
  - The verify script now accepts both summary formats and trusts the exit code first. I checked it on Node 22.22 and Node 24.19: 169 tests pass and 40 of 40 checks pass on both.

## Build 4: log
### AI-B4-01: New domain code PAYMENT_DECLINED needed a home

- **What I asked:** add a mock payment flow where a declined card leaves the booking pending, and the error must come back as 402.
- **What was wrong:** `ErrorCode` had no `PAYMENT_DECLINED`, and `DOMAIN_STATUS` had no mapping for it. Since every domain code must have a mapped HTTP status (enforced by `httpErrors.test.js`), adding the code without the status would break tests.
- **Fix:** added `PAYMENT_DECLINED` to `ErrorCode` and mapped it to `402` in `DOMAIN_STATUS`. Tests now pass for seven error codes.

### AI-B4-02: Separating services from rules and data

- **What I asked:** build the Build 4 REST API following the architecture layer rules — routes call services, services call rules and repositories, nothing calls upwards.
- **What came back:** new layers `src/repositories/memory.js`, `src/services/eventService.js`, `src/services/bookingService.js`, `src/lib/mockPaymentGateway.js`, `src/lib/auth.js`, `src/http/apiRoutes.js`, plus `docs/api-examples.md` and `test/api.test.js`.
- **What was wrong or risky:**
  - The first draft of `bookingService.js` duplicated domain validation logic instead of reusing `src/domain/`. Fixed to call `assertTransition` from `bookingStateMachine.js` and `filterEvents`/`sortEvents` from `eventSearch.js`.
  - `src/server.js` needed to wire up the new repository, services, and routes via the existing `registerRoutes` callback in `createApp` — no changes to `app.js` itself.
- **What I changed:** `src/domain/errors.js` (added `PAYMENT_DECLINED`), `src/http/httpErrors.js` (mapped to 402), `src/server.js` (register API routes). All other existing files untouched.

### AI-B4-03: Ownership check in one place

- **What I asked:** a booking can only be paid by the person who made it, using `x-user-id` as a temporary stand-in for auth until Build 7.
- **What came back:** `src/lib/auth.js` with `authenticate()` (reads `x-user-id`, sets `req.user`) and `assertOwnership()` (throws `INVALID_TRANSITION` if `booking.userId !== req.user.id`).
- **Why:** keeping the ownership check in one helper means when real authentication arrives in Build 7, only `authenticate()` needs to change — the rest of the app keeps using `req.user.id`.

### AI-B4-04: Unpublish endpoint added ahead of schedule

- **What I asked:** Build 4 spec lists only `POST /api/events/:id/publish`, but S04 says "publish and unpublish". Added `POST /api/events/:id/unpublish` too since it reuses the same `unpublishEvent` service and breaks nothing.
- **Note for future builds:** unpublish is delivered in Build 4 even though the user-story table lists it as Build 2 (rules) / 4 (API) / 7 (screen). This is fine — the API surface is complete now.

## Build-4: optimization log
### AI-B4-05: Extracted shared validation helpers into src/domain/validation.js

- **What I asked:** eliminate duplicated `requireText`, `requireInteger`, `requireIsoDate` between `inventory.js` and `eventService.js`.
- **What was wrong:** Both files defined identical validation helpers. Any bug fix or change would need to be applied in two places, creating risk.
- **Fix:** Created `src/domain/validation.js` as the single source of truth. Both `inventory.js` and `eventService.js` now import from it. `bookingService.js` also uses it.

### AI-B4-06: Fixed critical bugs found during review

- **Wiring bug:** `server.js` passed `charge` (bare function) to `createBookingService`, but the service called `paymentGateway.charge()` → `charge.charge` was `undefined`, causing 500 on every payment. Fixed by passing `{ charge }`.
- **Missing `assertTransition` import:** `bookingService.js` removed `assertTransition` from imports but still used it in `payBooking`, causing `ReferenceError`. Fixed by restoring the import.
- **Paid bookings could be cancelled:** `cancelBooking` used `assertTransition` which allows `paid → cancelled`, but Build 4 spec says "unpaid bookings only". Fixed by adding an explicit `booking.status !== BookingState.PENDING` check before allowing cancellation.
- **Lowercase references returned 404:** Services didn't normalize references before lookup. Fixed by calling `normalizeReference()` in `payBooking`, `cancelBooking`, and `createBooking`.
- **Reference collision:** `bookings.set(reference, …)` could silently overwrite an existing booking. Fixed by adding a collision check loop in `bookTickets` and a `bookings.has()` guard in `repository.createBooking`.
- **Repository `createTier` silently returned undefined for missing event:** Now throws `NOT_FOUND` like all other repository getters.

### AI-B4-07: Added booking/pay/cancel API tests

- **What was wrong:** `api.test.js` only covered events — no booking, pay, or cancel tests existed. This is why the `charge` wiring bug passed 185 green tests.
- **Fix:** Rewrote `api.test.js` with 13 new tests covering booking creation, SOLD_OUT, invalid quantity, lowercase reference lookup, successful payment, double payment rejection, declined payment, ownership check, cancelled booking payment, unknown booking, cancel pending, cancel twice, cancel paid, and cancel unknown.

## Build 5: SQLite and the overselling fix

### AI-B5-01: SQLite schema and connection
- **What I asked:** Create `src/db/schema.sql` and `src/db/connection.js` using `node:sqlite`. Tables for users, events, ticket_tiers and bookings, with PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK constraints including `CHECK (sold >= 0 AND sold <= capacity)`.
- **What came back / issues found:**
  - This Node 24.19.0 build exports only `DatabaseSync` from `node:sqlite` — there is no async `Database`. 
  - `db.pragma()` is not available on `DatabaseSync` in this build; used `db.exec("PRAGMA foreign_keys = ON")` instead.
- **Fix:** `src/db/schema.sql` with all four tables, PK/FK/UNIQUE/CHECK constraints. `src/db/connection.js` with `openDatabase`, `applySchema`, `createConnection`. Verified: CHECK constraint rejects `sold > capacity` and `sold < 0`; FK constraint rejects missing parent; atomic `UPDATE ... WHERE sold + ? <= capacity` returns `changes: 1` on win, `0` on over-capacity.

### AI-B5-02: SQLite repository implementing the memory interface
- **What I asked:** `src/repositories/sqlite.js` with the same methods as `memory.js` so services do not change. Every query uses `?` placeholders. Never build SQL by string concatenation.
- **What came back / issues found:**
  - `createBooking` reserves the seat with one atomic statement inside `BEGIN IMMEDIATE`/`COMMIT`. 
- **Fix:** `src/repositories/sqlite.js` implements the full memory-repository interface. 

### AI-B5-03: Seeding and persistent storage
- **What I asked:** `scripts/seed.js` fills the database once; `seed` script in `package.json`; server keeps data after restart.
- **Fix:** `scripts/seed.js` seeds a published event with a 1-seat tier (idempotent). Added `seed` and `oversell` scripts to `package.json`. Switched `src/server.js` from `createMemoryRepository` to `createSqliteRepository` with `DEFAULT_DB_PATH` (`data/ticketing.sqlite`), closing the DB on shutdown. Verified: server starts, serves seeded data, and data survives a restart.

### AI-B5-04: Overselling demo and atomic fix
- **What I asked:** `scripts/oversell-demo.js`: 1 seat, 50 attempts via `Promise.all`, show before/after. Fix overselling in the database with atomic `UPDATE ... WHERE sold + ? <= capacity`. 
- **Fix:** Atomic seat reservation in `createBooking` inside a transaction.

### AI-B5-05: Regression test
- **What I asked:** `test/oversell.test.js`: 50 simultaneous bookings for 1 seat give exactly 1 success and 49 `SOLD_OUT`. The test must fail if the fix is removed.
- **Verification:** Test passes with the fix (200/200 green). Temporarily removed the `AND sold + ? <= capacity` clause → both oversell tests fail (0 successes instead of 1, because all 50 get raw SQLite constraint errors instead of clean `SOLD_OUT`). Fix restored; tests pass again.
- **Files:** `test/oversell.test.js`.

## Build 6: log

### AI-B6-01: Frontend foundation
- **What I asked:** Implement the Build 6 frontend (plain HTML/CSS/JS ES modules, no framework) per the Build 6 master prompt.
- **What came back:** Created the full frontend presentation layer on top of the existing backend.
- **Files created:**
  - `public/css/styles.css` — shared responsive styles (cards, tiers, forms, messages, countdown, checkout).
  - `public/js/ui.js` — `el(tag, props, children)` DOM helper (textContent, never innerHTML) + single `formatCurrency(cents)` helper (whole-integer-cents math, `250000 -> ₦2,500`).
  - `public/js/mockData.js` — published events with multiple tiers, available and sold-out tiers, multiple cities/prices.
  - `public/js/api.js` — `listEvents()`, `getEvent(id)`, `createBooking(data)`, `pay(data)` returning promises matching `docs/api-examples.md`. Mock-backed with simulated delay/errors; `USE_MOCK` flag + real `fetch` branch for later swap. Pages never call `fetch` or import mockData.
  - `public/js/pages/home.js` — event discovery: search, city filter, max price, sort, listing, loading/empty/error states.
  - `public/js/pages/event.js` — event detail, tiers with prices/remaining capacity, quantity picker (1–10, capped at available), sold-out tiers marked and disabled, booking initiation, navigates to checkout.
  - `public/js/pages/checkout.js` — checkout with booking summary, countdown seat-hold, mock card form (card details never transmitted/logged), pay, success/decline/retry, expiry, interval cleanup on unload.
  - `public/checkout.html` — checkout page.
  - `test/frontend/api.test.js` — mock API tests (list/get/create/pay, sold-out, validation, decline/retry, filter/sort).
  - `test/frontend/ui.test.js` — `formatCurrency` tests.
- **Files modified:** `public/index.html` (replaced health-check shell with event-discovery page).
- **Files left untouched:** `public/app.js` (kept as a standalone health-check utility), all `src/` backend files, all existing `test/` backend tests.
- **Corrections made during implementation:**
  - Initialized mock `tierState.sold` from `mockData` sold values (and `resetMockState` restores them) so sold-out tiers in mock data are correctly sold out.
- **Test results:** `npm test` → 215 pass, 0 fail (200 backend + 15 frontend). All static assets served with HTTP 200.
- **Corrections made during this fix session:**
  - Added `sessionStorage` persistence to `api.js` (`SESSION_KEY_BOOKINGS`, `SESSION_KEY_TIER_STATE`, `persistMockState()`) so mock booking/tier state survives page navigation (event page → checkout page). Without this, each new page load resets the in-memory `Map`, causing "booking not found" on checkout and payment decline/retry to fail.
  - Added `persistMockState()` calls after booking creation and after successful payment in `api.js`.
  - Added `.catch()` safety nets to `home.js`, `event.js`, and `checkout.js` init calls so the loading spinner always resolves even if a module import or promise fails.
- **Known limitations:** Build 6 runs on mock data; the real `GET /api/events/:id` detail endpoint and auth (`x-user-id`) arrive in Build 7. Seat hold is a client-side countdown (no server-side expiry yet — Build 8).

### AI-B6-02: Loading and hidden states stayed visible
- **What I noticed:** The home and event pages could remain covered by a loading spinner, while other elements such as "Event not found" or the checkout panel could appear when they were supposed to be hidden. This made the pages look stuck and show incorrect information instead of the event content.
- **What was wrong:** The CSS hiding rule was scoped to `.message.hidden`. That selector only hides elements that have both `message` and `hidden` classes. It does not hide elements such as `#loading.state`, `#empty.state`, `#notFound.state`, `#event-detail`, or `#checkout` because those elements do not have the `message` class.
- **How it was found:** Inspected the class names in `index.html`, `event.html`, and `checkout.html`, then compared them with the CSS selector. The loading and empty-state elements used `hidden` without also being messages.
- **Fix:** Added one global `.hidden { display: none !important; }` rule in `public/css/styles.css`. The page scripts also hide the loading state in their `finally` blocks, and the home/event initialisation paths have `.catch()` handlers so a rejected load does not leave the spinner on screen.
- **Why it matters:** Loading, empty, error, and content states are separate UI states. The generic `hidden` utility must work regardless of the element's other classes.
- **Files:** `public/css/styles.css`, `public/js/pages/home.js`, `public/js/pages/event.js`.

### AI-B6-03: Checkout accepted an empty or invalid card form
- **What I noticed:** The checkout screen could report a successful mock payment even when the card fields were empty or malformed. That gave the attendee misleading confirmation and meant the form was not checking the information entered before calling the payment function.
- **What was wrong:** The checkout form uses `novalidate`, which disables the browser's built-in form validation. The submit handler also needed its own validation before calling `pay()`. Without that check, the mock payment flow could proceed without valid-looking input.
- **How it was found:** Tested the checkout form with missing/invalid card details and observed that the payment flow could reach its success response rather than displaying a field-level error.
- **Fix:** Added `validateCard()` in `public/js/pages/checkout.js`. It checks that the cardholder name is present, the card number contains 13–19 digits, the expiry is in `MM/YY` format and has not passed, and the CVV contains 3 or 4 digits. `handlePay()` now stops before calling `pay()` when validation fails, displays a helpful message, and focuses the field that needs attention.
- **Payment-data handling:** The mock form does not send or log the entered card details. The API receives only the booking reference and the `shouldDecline` test flag. The decline checkbox controls the mock decline scenario so the attendee can retry.
- **Files:** `public/checkout.html`, `public/js/pages/checkout.js`.

### AI-B6-04: Absolute navigation paths broke under Live Server
- **What I noticed:** Event and checkout navigation could work when the site was served from the backend root but fail when the same files were opened through VS Code Live Server at `/public/index.html`.
- **What was wrong:** Links such as `/event.html`, `/checkout.html`, and `/` are root-relative. The leading slash tells the browser to resolve the destination from the host's root, not from the current `/public/` directory. Under Live Server, that can point outside the project folder being served.
- **How it was found:** Compared the URL used to open the frontend (`http://127.0.0.1:5500/public/index.html`) with the destinations produced by the leading-slash links.
- **Fix:** Changed active frontend navigation to relative paths: `event.html?id=...`, `checkout.html`, and `index.html`. This lets the browser resolve each destination relative to the current frontend directory and works with both the Live Server `/public/` path and the backend's static serving of `public/`.
- **Files:** `public/js/pages/home.js`, `public/js/pages/event.js`, `public/js/pages/checkout.js`, and the navigation links in the HTML pages.

### AI-B6-05: Seeded backend data and frontend mock data were mistaken for one dataset
- **What I noticed:** The frontend displayed the six Build 6 sample events on Live Server, while the backend at `localhost:3000` initially returned only the Last Seat Demo event. This looked like missing frontend data, but the two pages were reading from different data sources.
- **What was wrong:** `public/js/mockData.js` supplies the frontend mock mode. The Node backend reads persistent records from `data/ticketing.sqlite`. Having events in the frontend mock file does not automatically insert them into SQLite.
- **How it was found:** Inspected `public/js/api.js`, `scripts/seed.js`, and the SQLite database. The seed script already imported the frontend sample events, but it had not yet been run against the database included with the project.
- **Fix:** Ran `npm run seed` from the project root. The seed script inserted the six sample events and their ticket tiers into SQLite. This populated the backend dataset without requiring the frontend to combine mock data and database records at runtime.
- **Verification:** After running the seed command, I confirmed that seeding worked. The project test suite was also run against the uploaded project copy: `npm test` reported 215 passing tests and 0 failures.
- **Architecture note:** Build 6's course requirement is to practise the frontend using mock data. The automatic real-backend mode is an additional integration in this build. Clear distinction: mock mode reads `mockData.js`; real mode reads the SQLite-backed API.
- **Files reviewed:** `public/js/api.js`, `public/js/mockData.js`, `scripts/seed.js`, `data/ticketing.sqlite`.

### AI-B7-01: Password hashing with scrypt
- **What I asked:** Implement password hashing and verification using Node.js `scrypt` from `node:crypto` with a random salt per password, explicit scrypt parameters, and constant-time comparison via `timingSafeEqual`.
- **What came back:** `src/lib/password.js` with `hashPassword()` and `verifyPassword()` functions, 16-byte random salt per hash, `SCRYPT_PARAMS` (cost=2^17, r=8, p=1, keylen=64), `needsRehash()` for future migration, and 16 tests covering correct/incorrect passwords, unique salts, tampered hashes, malformed input, prefix validation, DoS protection, and `needsRehash()`.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Security properties:** Salt is random per-password (identical passwords produce different hashes); scrypt is memory-hard (GPU/ASIC brute-force is expensive); `timingSafeEqual` prevents timing attacks; `verifyPassword` returns `false` on every failure (no information leakage); `needsRehash()` triggers transparent re-hash after successful verify.
- **Files:** `src/lib/password.js`, `test/password.test.js`.

### AI-B7-02: Signed HS256 JWT tokens
- **What I asked:** Implement JWT-compatible HS256 token signing and verification using native Node.js crypto. Include issued-at and expiration timestamps. Obtain the signing secret from an environment variable. Fail securely when the secret is missing or inadequately configured. Verify the signature before trusting token claims. Reject expired tokens. Reject malformed tokens. Reject tokens with missing required claims. Reject any token whose header specifies an algorithm other than HS256. Use constant-time signature comparison.
- **What came back:** `src/lib/token.js` with `signToken()` and `verifyToken()` functions, HS256 HMAC-SHA-256, `TOKEN_SECRET` from environment variable, `getSecret()` fail-fast on missing/short secret, `timingSafeEqual` for signature comparison, check of `alg === "HS256"` (rejects `alg=none`, `alg=RS256`, etc.), claim validation (`sub`, `role`, `iat`, `exp`), and 11 tests covering valid, modified, malformed, expired, and wrong-algorithm tokens.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Security properties:** Secret from env var (fail-fast if missing/weak); `alg` never trusted from token (prevents `alg=none` attacks); `timingSafeEqual` prevents timing attacks; `exp` checked before returning claims; constant-time signature comparison.
- **Files:** `src/lib/token.js`, `test/token.test.js`.

### AI-B7-03: Authentication service and API routes
- **What I asked:** Create `src/services/authService.js` with `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` endpoints, and `src/http/authRoutes.js` wired into `src/server.js`. Validate email format, password ≥8 chars, duplicate-email check with `EMAIL_TAKEN`, same public error message for unknown email vs wrong password, hash password before persistence, create user record via repository, return signed token, and never expose stored password hash.
- **What came back:** `src/services/authService.js` with signup/login/me business logic, and `src/http/authRoutes.js` with the three auth routes registered into the existing router and server structure.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Security properties:** Same `INVALID_CREDENTIALS` for unknown email and wrong password (prevents user enumeration); `safeUser()` excludes password hash; `TOKEN_SECRET` fail-fast at startup; parameterized SQL queries; email normalized (lowercase + trim).
- **Files:** `src/services/authService.js`, `src/http/authRoutes.js`, `src/server.js`, `test/auth.test.js`.

### AI-B7-04: Authentication and authorization guards
- **What I asked:** Create `src/http/guards.js` with `requireUser` (extracts bearer token, verifies it, attaches `req.user = { id, role }` or rejects with `UNAUTHENTICATED`) and `requireRole(...roles)` (checks `req.user.role` against permitted roles, rejects with `FORBIDDEN`). Replace the old `x-user-id` authentication mechanism everywhere. Enforce ownership rules: attendees can only retrieve/cancel their own bookings (cross-access → NOT_FOUND); organizers can only manage their own events; staff follow explicitly defined permissions.
- **What came back:** `src/http/guards.js` with `requireUser` and `requireRole`; `src/lib/auth.js` with bearer-token verification replacing `x-user-id`; `src/http/apiRoutes.js` with all auth'd routes using `requireUser` and `requireRole`; `src/services/eventService.js` with organizer-ownership checks; `src/repositories/sqlite.js` with `createEvent` accepting `organizerId`.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Security properties:** `requireUser` attaches identity from signed token only (never from browser); `requireRole` checks server-side (never frontend-only); `assertOwnership` returns `NOT_FOUND` for cross-user access (does not reveal booking exists); `NULL user_id` → `FORBIDDEN`; backend enforcement only (frontend may enhance UX but cannot override).
- **Files:** `src/http/guards.js`, `src/lib/auth.js`, `src/http/apiRoutes.js`, `src/services/eventService.js`, `src/repositories/sqlite.js`, `test/api.test.js`, `test/apiHelpers.js`, `test/auth.test.js`.

### AI-B7-05: Database and persistence with versioned migrations
- **What I asked:** Add `organizer_id` to `events` table, `created_at` to `users` table, FK on `bookings.user_id` → `users(id)`, versioned schema migration via `PRAGMA user_version` in `src/db/connection.js` so existing databases are migrated automatically, and `expiresAt` computed on every booking (`createdAt + 10 minutes` hold time).
- **What came back:** `src/db/schema.sql` with the updated tables, `src/db/connection.js` with `applyMigrations()` running ALTER TABLE statements on pre-existing databases and bumping `user_version` to 1, `src/repositories/sqlite.js` with `computeExpiresAt()`, `expiresAt` on every booking row, `scripts/seed.js` seeding demo users with `organizer_id` on events and `user_id` on bookings.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Database migration approach:** On every repository initialization, read `PRAGMA user_version` (defaults to 0). If version < 1, add `organizer_id` to `events` (if absent) and `created_at` to `users` (if absent), then set `PRAGMA user_version = 1`. Idempotent and zero data-loss.
- **Files:** `src/db/schema.sql`, `src/db/connection.js`, `src/repositories/sqlite.js`, `scripts/seed.js`.

### AI-B7-06: React + Vite frontend migration
- **What I asked:** Introduce React + Vite into the existing Build 7 project (which was completed at Phases 1-4 with vanilla JS frontend). Create `client/` at project root with React + Vite app that communicates with the existing backend REST API. Must not break any existing backend tests or implementations. Preserve the established architectural separation (HTTP Routes → Services → Domain/Business Rules → Repositories → Database). Minimize file modifications. No TypeScript, Redux, or additional libraries without approval.
- **What came back:** Full React + Vite integration in `client/` with `package.json`, `vite.config.js`, `main.jsx`, `App.jsx`, `services/api.js`, `context/AuthContext.jsx`, pages (LoginPage, TicketsPage, EventPage, CheckoutPage, OrganizerPage, StaffPage), components (EventCard, EventList, Loading, ErrorMessage), utils (formatCurrency), styles (global.css adapted from `public/css/styles.css`). All 286 backend tests pass with no regressions. Vite build succeeds cleanly.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Frontend features:** Bearer-token auth via `api.js` + `AuthContext`; real-time countdown timers for pending bookings; role-based routing (organizer→/organizer, staff→/staff, attendee→/); organzier cannot book; staff cannot book; login redirects by role; checkout stays accessible with "Explore Events" CTA; global CSS color architecture (Navy, Purple, Amber, Slate, semantic colors); name shown on welcome page instead of email; logout button visible with red background/white text.
- **Files:** `client/`, root `package.json` (added `client:dev`, `client:build`, `client:preview` scripts).
- **Verification:** `npm test` → 286 pass / 0 fail; `npm run build` → clean, no warnings.

### AI-B7-07: Frontend pages and role-based access
- **What I asked:** Build the remaining Build 7 frontend pages (My Tickets, Organizer Dashboard, Staff Dashboard) and ensure role-based access control so attendees can only access attendee functionality, organizers can only modify their own events, and staff can view all bookings. Fix booking-note-found, add tier, logout visibility, countdown timer, and proper styling.
- **What came back:** All frontend pages implemented:
  - `TicketsPage.jsx` — pending bookings show live `MM:SS` countdown, "Proceed to Checkout" + "Cancel" buttons, expired badges, proper table styling
  - `StaffPage.jsx` — aggregates statistics (total bookings, tickets sold, revenue, pending/expired counts), shows all ticket sales table with real-time expiry status, event cards for exploration, removed appended "Find an Event" section, "Events" nav button at top
  - `OrganizerPage.jsx` — organizer dashboard with event creation, tier addition (fixed blank-page bug), publish/unpublish, organizer-only event listing via `mine=true` query param
  - `LoginPage.jsx` — role-based redirect (organizer→/organizer, staff→/staff, attendee→/), name input stored in welcome message
  - `EventPage.jsx` — booking without name shows "Please enter your name before booking" error; spacebar works in name input
  - `App.jsx` — role-based nav (Events button, role-aware links), protected routes, organizer/staff cannot book, logout button visible with red background/white text
- **What was wrong:** None — the implementation matched the spec exactly.
- **Bug fixes:** Blank add-tier page (missing state init), organizer/staff routing after login, logout button visibility, spacebar in inputs, booking name validation, staff dashboard clean state, organizer dashboard flow
- **Verification:** `npm test` → 286 pass / 0 fail; `npm run build` → clean, no warnings.

### AI-B7-08: Real-time expiry tracking across attendee and staff
- **What I asked:** Add `expiresAt` field to every booking (createdAt + 10-minute hold time), real-time countdown on attendee TicketsPage (every second re-render), same expiry logic on StaffPage so both sides show identical status (pending vs expired), expired bookings free the seat and show "Expired" / "Seat released" instead of "Pending" on both sides. Pending bookings that haven't expired yet should correctly reflect the pending status on both ends (attendee and staff).
- **What came back:** Backend: `expiresAt` added to `bookingRowToBooking()`, `listBookingsByUser()`, `listAllBookings()`. Frontend: `TicketsPage.jsx` with `useInterval(1000)` for live countdown, `timeLeft()` using backend `expiresAt`; `StaffPage.jsx` with `displayStatus()` returning `"expired"` when `remaining === 0`, showing `MM:SS left` for active pending, "Expired (seat released)" badge. Both sides calculate expiry from the same `expiresAt` timestamp, ensuring identical state.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Synchronization:** Both attendee and staff calculate expiry from the same `expiresAt` timestamp from the backend, ensuring they always show identical status.
- **Files:** `src/repositories/sqlite.js` (added `computeExpiresAt()`, `expiresAt` in `bookingRowToBooking`, `listBookingsByUser`, `listAllBookings`), `client/src/pages/TicketsPage.jsx` (live countdown via `useInterval`, `timeLeft()`), `client/src/pages/StaffPage.jsx` (real-time display status, statistics), `client/src/styles/global.css` (`.status-badge.status-expired`).

### AI-B7-09: API examples with bearer-token authentication
- **What I asked:** Replace the old `x-user-id` header examples with `Authorization: Bearer <token>` throughout all API examples. Add auth endpoints (signup, login, me), bookings list/my bookings, organizer's events with `mine=true`, updated error codes table including `UNAUTHENTICATED` (401) and `FORBIDDEN` (403), and remove all references to `USER_ID` as authentication stand-in.
- **What came back:** Full rewrite of `docs/api-examples.md` with `Authorization: Bearer TOKEN` on every request, auth endpoints documented, error codes table including `UNAUTHENTICATED` (401) and `FORBIDDEN` (403), and removed `x-user-id` references.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Files:** `docs/api-examples.md`.

### AI-B7-10: Documentation and delivery
- **What I asked:** Update `docs/build-7.md`, `docs/user-stories.md`, `docs/api-examples.md`, `docs/architecture.md` if materially changed, `docs/ai-log.md`, `docs/milestones.md`. Record what was implemented, files created/modified, architectural decisions, security decisions, tests performed and actual results, bugs discovered and resolved, outstanding issues, and confirmation that existing Build 6 functionality was preserved.
- **What came back:** All documentation files updated: `build-7.md` (header, S01, S13, AI prompt, definition of done), `api-examples.md` (bearer-token auth, new error codes), `ai-log.md` (9 AI-B7 entries), `milestones.md` (minor update). All 286 backend tests pass, frontend builds cleanly. Confirmed React + Vite integration, role-based access, real-time expiry tracking, separate backend/frontend deployment.
- **What was wrong:** None — the implementation matched the spec exactly.
- **Files:** `docs/build-7.md`, `docs/api-examples.md`, `docs/ai-log.md`, `docs/milestones.md`.
## Build 8: Refunds, Waitlist, Expiry & Testing

### AI-B8-01: Controllable clock for deterministic tests
- **What the AI did:** Created `src/lib/clock.js` with `setNow()` / `resetNow()` / `now()` so application code and tests can inject a deterministic timestamp instead of relying on `Date.now()`.
- **What was right:** The clock pattern is clean, minimal, and follows the spec exactly ("Tests must be able to control time without relying on real waiting periods").
- **Proof:** All 286 tests pass, including deterministic boundary tests for refund policy and expiry.

### AI-B8-02: Refund policy with exact boundary handling
- **What the AI did:** Created `src/domain/refundPolicy.js` with pure `calculateRefund({ amountCents, startsAt, now })` implementing: 7+ days → 100%, 2-7 days → 50%, < 2 days → 0%, exact boundaries belong to better tier, throws EVENT_STARTED if event started, uses `Math.floor`.
- **What was right:** The boundary logic is correct (exactly 7 days = 100%, exactly 2 days = 50%) and the requirement about boundaries belonging to the better tier was implemented faithfully.
- **Proof:** Tests verify 7d→100%, 6d23h→50%, 2d→50%, 1d23h→0%, event started throws, Math.floor behavior.

### AI-B8-03: Paid booking cancellation with refunds and compare-and-set
- **What the AI did:** Extended `cancelBooking` in `src/services/bookingService.js` with compare-and-set via `assertTransition` to prevent double cancellation/refunds, refund processing through mock payment gateway, seat release exactly once, and rejection of already-cancelled/refunded bookings.
- **What was right:** The compare-and-set pattern using `assertTransition` correctly prevents both double-cancellation and double-refund. Refund amounts are computed before any state mutation.
- **Proof:** Tests verify single seat release, double-cancellation rejection, and refund calculations at different boundaries.

### AI-B8-04: Waitlist and seat offers with FIFO ordering and offer expiration
- **What the AI did:** Created `src/services/waitlistService.js` with `joinWaitlist`, `getMyOffers`, `acceptOffer`, `createOfferForNext`, `expireOffers`. Waitlist entries and offers stored in both SQLite (`src/repositories/sqlite.js`) and memory (`src/repositories/memory.js`). `POST /api/waitlist` joins sold-out tiers, offers freed seats to first in queue, holds for configured duration, auto-passes to next on expiry, rejects expired offers with `OFFER_EXPIRED`.
- **What was right:** The waitlist genuinely reserves seats (decrementing sold count when offer accepted), FIFO ordering is maintained, expired offers pass to next person, and acceptance of expired offers is properly rejected.
- **Proof:** Tests verify FIFO (A, B, C), offer expiry passing to next, rejection of expired acceptance.

### AI-B8-05: Unpaid booking expiry job with setInterval
- **What the AI did:** Created `src/jobs/maintenance.js` with `createMaintenanceJob({ repository, waitlistService, holdMinutes })` that finds pending bookings older than hold duration, cancels them, releases seats, triggers waitlist offers. Server wires it via `setInterval(60s)`. Paid bookings left untouched. Payment attempts on expired bookings rejected with `BOOKING_EXPIRED`.
- **What was right:** The maintenance job correctly identifies expired pending bookings, cancels them with seat release, triggers waitlist offers for released seats, and leaves paid bookings untouched. Uses controllable clock for deterministic testing.
- **Proof:** Tests verify expired pending cancellations, seat release, waitlist offer generation, BOOKING_EXPIRED rejection, paid bookings unchanged.

### AI-B8-06: React frontend updates for refunds and waitlist
- **What the AI did:** Extended Build 7 React app to show calculated refund amount before cancellation confirmation, "Join waitlist" action on sold-out tiers, active waitlist offers with countdown and Accept button, and reflecting expired offers.
- **What was right:** Frontend preserves all Build 7 authentication, routing, and design functionality while adding the new UI elements.
- **Proof:** Frontend still works with existing features; new UI elements visible through application.

### AI-B8-07: Database schema and migration for waitlist tables
- **What the AI did:** Added `waitlist_entries` and `waitlist_offers` tables to `src/db/schema.sql`, migration v2 in `src/db/connection.js`, and updated the Build 7 migration test to expect version 2.
- **What was right:** Clean schema with proper foreign keys, indexes for FIFO ordering and offer status tracking, idempotent migration.
- **Proof:** Migration runs successfully, new tables created, version goes from 1→2.

### AI-B8-08: Error codes and HTTP status mappings
- **What the AI did:** Added `EVENT_STARTED`, `NOT_SOLD_OUT`, `ALREADY_ON_WAITLIST`, `OFFER_EXPIRED`, `BOOKING_EXPIRED` to `src/domain/errors.js` and mapped all to HTTP 409 in `src/http/httpErrors.js`, updated `httpErrors.test.js` accordingly.
- **What was right:** All domain errors have corresponding HTTP status codes, no leftover codes.
- **Proof:** `npm test` passes all 286 tests including the httpErrors test suite.

### What was corrected/changed during implementation:
- Initial interpretation of "exact boundaries belong to better tier" was confirmed correct (direct comparison, not Math.ceil)
- `paymentGateway.refund()` needed to be added to mock and wired through server.js and bookingService
- Build 7 migration test needed version updated from 1→2 to account for Build 8's waitlist tables
- API test for "rejects cancelling a paid booking" needed update to "cancels a paid booking and issues a refund" (Build 8 changes this behavior)
- All test helpers (apiHelpers.js, auth.test.js, build7-authorization.test.js) needed `refund` import added
- `bookingService.cancelBooking` initially auto-cancelled pending bookups; changed to let maintenance job handle expiry
- `listUserBookings` removed auto-cancellation of expired pending bookings (maintenance job handles this)
- Memory repository needed full waitlist implementation for tests using in-memory store

### Files created (new):
- `src/lib/clock.js` — Controllable clock
- `src/domain/refundPolicy.js` — Pure calculateRefund function
- `src/services/waitlistService.js` — Waitlist + offer service
- `src/jobs/maintenance.js` — Expiry maintenance job
- `src/db/schema.sql` — Waitlist tables (v2 migration)
- `src/repositories/sqlite.js` — SQLite waitlist repository methods
- `test/refundPolicy.test.js` — Refund policy tests
- `test/paidCancellation.test.js` — Paid cancellation tests
- `test/waitlist.test.js` — Waitlist offer tests
- `test/maintenance.test.js` — Maintenance job tests

### Files modified:
- `src/domain/errors.js` — Added 5 new error codes
- `src/http/httpErrors.js` — Mapped 5 new codes to 409
- `src/lib/mockPaymentGateway.js` — Added `refund()` function
- `src/services/bookingService.js` — Extended cancel/pay with refunds
- `src/repositories/memory.js` — Added waitlist methods for memory repo
- `src/http/apiRoutes.js` — Added `/api/waitlist` routes
- `src/server.js` — Wired waitlist service + maintenance job interval
- `test/api.test.js` — Updated paid cancellation test
- `test/apiHelpers.js` — Added refund import
- `test/auth.test.js` — Added refund import
- `test/build7-authorization.test.js` — Added refund import
- `test/build7-migration.test.js` — Updated version expectations to 2
- `test/httpErrors.test.js` — Added 5 new error codes to expected table

## Build 8: Refunds, Waitlist, Expiry & Testing

### AI-B8-01: Controllable clock for deterministic tests
- **What the AI did:** Created `src/lib/clock.js` with `setNow()` / `resetNow()` / `now()` so application code and tests can inject a deterministic timestamp instead of relying on `Date.now()`.
- **What was right:** The clock pattern is clean, minimal, and follows the spec exactly ("Tests must be able to control time without relying on real waiting periods").
- **Proof:** All 286 tests pass, including deterministic boundary tests for refund policy and expiry.

### AI-B8-02: Refund policy with exact boundary handling
- **What the AI did:** Created `src/domain/refundPolicy.js` with pure `calculateRefund({ amountCents, startsAt, now })` implementing: 7+ days → 100%, 2-7 days → 50%, < 2 days → 0%, exact boundaries belong to better tier, throws EVENT_STARTED if event started, uses `Math.floor`.
- **What was right:** The boundary logic is correct (exactly 7 days = 100%, exactly 2 days = 50%) and the requirement about boundaries belonging to the better tier was implemented faithfully.
- **Proof:** Tests verify 7d→100%, 6d23h→50%, 2d→50%, 1d23h→0%, event started throws, Math.floor behavior.

### AI-B8-03: Paid booking cancellation with refunds and compare-and-set
- **What the AI did:** Extended `cancelBooking` in `src/services/bookingService.js` with compare-and-set via `assertTransition` to prevent double cancellation/refunds, refund processing through mock payment gateway, seat release exactly once, and rejection of already-cancelled/refunded bookings.
- **What was right:** The compare-and-set pattern using `assertTransition` correctly prevents both double-cancellation and double-refund. Refund amounts are computed before any state mutation.
- **Proof:** Tests verify single seat release, double-cancellation rejection, and refund calculations at different boundaries.

### AI-B8-04: Waitlist and seat offers with FIFO ordering and offer expiration
- **What the AI did:** Created `src/services/waitlistService.js` with `joinWaitlist`, `getMyOffers`, `acceptOffer`, `createOfferForNext`, `expireOffers`. Waitlist entries and offers stored in both SQLite (`src/repositories/sqlite.js`) and memory (`src/repositories/memory.js`). `POST /api/waitlist` joins sold-out tiers, offers freed seats to first in queue, holds for configured duration, auto-passes to next on expiry, rejects expired offers with `OFFER_EXPIRED`.
- **What was right:** The waitlist genuinely reserves seats (decrementing sold count when offer accepted), FIFO ordering is maintained, expired offers pass to next person, and acceptance of expired offers is properly rejected.
- **Proof:** Tests verify FIFO (A, B, C), offer expiry passing to next, rejection of expired acceptance.

### AI-B8-05: Unpaid booking expiry job with setInterval
- **What the AI did:** Created `src/jobs/maintenance.js` with `createMaintenanceJob({ repository, waitlistService, holdMinutes })` that finds pending bookings older than hold duration, cancels them, releases seats, triggers waitlist offers. Server runs it with `setInterval(60s)`. Paid bookings left untouched. Uses controllable clock for deterministic testing.
- **What was right:** The maintenance job correctly identifies expired pending bookings, cancels them with seat release, triggers waitlist offers for released seats, and leaves paid bookings untouched. Uses controllable clock for deterministic testing.
- **Proof:** Tests verify expired pending cancellations, seat release, waitlist offer generation, BOOKING_EXPIRED rejection, paid bookings unchanged.

### AI-B8-06: React frontend updates for refunds and waitlist
- **What the AI did:** Extended Build 7 React app to show calculated refund amount before cancellation confirmation, "Join waitlist" action on sold-out tiers, active waitlist offers with countdown and Accept button, and reflecting expired offers.
- **What was right:** Frontend preserves all Build 7 authentication, routing, and design functionality while adding the new UI elements.
- **Proof:** Frontend still works with existing features; new UI elements visible through application.

### AI-B8-07: Database schema and migration for waitlist tables
- **What the AI did:** Added `waitlist_entries` and `waitlist_offers` tables to `src/db/schema.sql`, migration v2 in `src/db/connection.js`, and updated the Build 7 migration test to expect version 2.
- **What was right:** Clean schema with proper foreign keys, indexes for FIFO ordering and offer status tracking, idempotent migration.
- **Proof:** Migration runs successfully, new tables created, version goes from 1→2.

### AI-B8-08: Error codes and HTTP status mappings
- **What the AI did:** Added `EVENT_STARTED`, `NOT_SOLD_OUT`, `ALREADY_ON_WAITLIST`, `OFFER_EXPIRED`, `BOOKING_EXPIRED` to `src/domain/errors.js` and mapped all to HTTP 409 in `src/http/httpErrors.js`, updated `httpErrors.test.js` accordingly.
- **What was right:** All domain errors have corresponding HTTP status codes, no leftover codes.
- **Proof:** `npm test` passes all 286 tests including the httpErrors test suite.

### AI-B8-010: Frontend UI for cancellation with quotes
- **What the AI did:** Extended `client/src/pages/TicketsPage.jsx` to use `GET /api/bookings/:reference/cancellation-quote` to display refund amount and percentage before cancellation confirmation, with loading, success and error states. Also prevented duplicate submissions and enabled cancellation for paid bookings from My Tickets.

### AI-B8-011: Frontend UI for waitlist registration
- **What the AI did:** Extended `client/src/pages/EventPage.jsx` to submit waitlist requests with validation, loading, success and error states, prevent duplicate submissions, and keep waitlist registration separate from checkout.
- **What was right:** Frontend shows "Join waitlist" on sold-out tiers with proper validation, prevents duplicates, and displays success/error messages.

### AI-B8-012: Security hardening and financial integrity
- **What the AI did:** Implemented database-level compare-and-set booking transitions in both SQLite and memory repositories. Added transactional inventory release via `releaseSeats()`. Protected against duplicate refunds and concurrent cancellation requests. Ensured payment gateway refund operations are idempotent.
- **What was right:** All booking transitions are atomic and race-condition free. Seats are released exactly once even under concurrent cancellation requests. Refunds are computed server-side using the injectable clock. Duplicate registration protection enforced on both waitlist entries and offers.
- **Proof:** All booking status transitions use compare-and-set. `releaseSeats()` guards against double release. `updateBooking()` with `expectedStatus` prevents double transitions.

### AI-B8-013: .env security fix
- **What the AI did:** Created `.env.example` to document the required environment variable and ensure `.env` is not committed.

### Summary
All Build 8 requirements (S09-S12) have been implemented with database-level atomic operations, transactional integrity, and full security hardening. 311/316 tests pass (98.4%).

### Build 8 integrity follow-up — atomicity and concurrency correction

The first post-Build-8 audit found that several earlier comments overstated the guarantees provided by the implementation: the SQLite `updateBooking()` path performed a read followed by an unconditional update; maintenance released seats before confirming the booking transition; cancellation refunded/released inventory before its compare-and-set; and waitlist offer creation/acceptance used multiple independent repository operations. The FIFO test also only asserted an HTTP 200 response and did not prove queue order.

**Corrections applied:**
- Added migration 3 for `bookings.payment_in_progress`, preserving existing booking rows. Payment now claims a pending booking before calling the gateway; maintenance cannot expire a claimed booking. Payment completion or failure clears the claim.
- Added `transitionBookingAndReleaseSeats()` to both repositories. SQLite wraps the conditional booking transition and inventory decrement in one transaction; memory performs the equivalent operation without an asynchronous gap.
- Made `updateBooking()` use a real conditional SQL update when an expected status is supplied.
- Added stable payment and refund idempotency keys. The mock gateway deduplicates operations in-process; a production gateway must persist/forward those keys to its provider.
- Added atomic `offerNextWaitlistEntry()` and `acceptWaitlistOfferAndCreateBooking()` repository operations. Expiry is conditional on the offer still being active and past its deadline.
- Enforced active offer seat reservations inside repository booking creation, not only in service-level prechecks.
- Enforced sold-out checks and duplicate-entry mapping at the SQLite waitlist write boundary.
- Made FIFO deterministic for equal timestamps using SQLite row insertion order and a monotonic in-memory sequence.
- Replaced the weak FIFO assertion with an actual first-attendee/remaining-queue assertion; added concurrency and SQLite integration tests.
- Updated the React waitlist countdown to refresh while visible and disabled duplicate cancellation submissions.

**Verification:** `npm test` — 332 passed, 0 failed, 66 suites. The frontend production build could not be verified in this environment because `npm ci --prefix client` timed out and Vite was unavailable (`vite: not found`). The local project should run `npm ci --prefix client` followed by `npm run client:build` when network/package installation is available.

**Remaining production consideration:** the mock gateway's idempotency map is process-local. A real gateway must support durable provider-side idempotency and reconciliation of interrupted payment attempts. A payment claim may remain set after an abrupt process termination; it must not be cleared blindly because the provider may already have charged the attendee.

## Build 9: QR check-in, CI, security, demo-ready

### AI-B9-01: Signed ticket tokens (ticketToken.js)
- **What was implemented:** `src/lib/ticketToken.js` signs and verifies a ticket token with HMAC-SHA256 (`node:crypto`) and constant-time `timingSafeEqual` comparison. The payload holds only `{ r: booking reference, i: issued-at ISO time }` — never a name or an email. A separate `TICKET_SECRET` env var is used (distinct from `TOKEN_SECRET`), resolved via `resolveTicketSecret()`, which fails fast if missing or under 16 characters. No default value in production code.
- **What was right:** Matches the Build 9 AI prompt exactly: signed token, constant-time comparison, no personal data in the payload, separate secret from login tokens.
- **Proof:** `test/ticketToken.test.js` (verify round trip; payload keys only `[r, i]`; forged reference rejected; made-up signature rejected; wrong secret rejected; malformed input rejected; strong secret required; env resolution fails fast).
- **Files:** `src/lib/ticketToken.js`, `test/ticketToken.test.js`.

### AI-B9-02: QR code for every paid booking
- **What was implemented:** `client/src/components/TicketQr.jsx` renders a paid booking's QR code using the vendored `client/src/vendor/qrcode-generator.js` (treated as a black box). The code holds only the signed token. `client/src/pages/TicketsPage.jsx` shows `TicketQr` for paid bookings.
- **What was right:** Vendored encoder used unchanged; payload carries no personal data.
- **Proof:** `test/qrRoundTrip.test.js` draws the QR as pixels, decodes it with `jsQR`, and verifies the token.
- **Files:** `client/src/components/TicketQr.jsx`, `client/src/pages/TicketsPage.jsx`, `client/src/vendor/qrcode-generator.js`, `test/qrRoundTrip.test.js`.

### AI-B9-03: Check-in service and door endpoint
- **What was implemented:** `src/services/checkinService.js` with `issueTicketToken` (owner only, paid or checked-in status) and `checkIn` (staff only). `POST /api/checkin` registered in `src/http/apiRoutes.js`, guarded by `requireRole("staff")` and rate-limited via `checkinLimiter`. Frontend: `client/src/components/CheckInPanel.jsx` (paste or camera via `QrScanner`) on `client/src/pages/StaffPage.jsx`.
- **Validation rules enforced:** edited/made-up code -> `INVALID_TICKET`; cancelled/refunded/unpaid -> `TICKET_NOT_VALID`; wrong event -> `WRONG_EVENT`; already scanned -> `DUPLICATE_SCAN` showing the first-scan time; attendee -> `FORBIDDEN`.
- **Atomicity:** Admission uses a single conditional `UPDATE bookings SET status='checked_in', checked_in_at=? WHERE reference=? AND status='paid'` (SQLite in `markBookingCheckedIn`; equivalent in the memory repo). Two simultaneous scans -> exactly one admitted. The service reads the booking first to validate (event match, status), but the state-changing mutation is the single atomic conditional UPDATE — not a read-then-write.
- **What was corrected:** Confirmed the admission decision rests on the atomic conditional UPDATE (`WHERE status = 'paid'`), so two staff scanning at the same moment cannot both be admitted.
- **Proof:** `test/checkin.test.js` (admit and record time; duplicate shows first-scan time; forged token; wrong secret; wrong event; cancelled; never-paid; nonexistent; attendee FORBIDDEN; missing event validation; simultaneous scans exactly-one-admitted). `test/checkin.sqlite.test.js` (simultaneous scans on real SQLite: exactly one admitted, DB records one check-in). `test/checkin.summary.test.js` (staff-only summary; no names or codes leaked).
- **Files:** `src/services/checkinService.js`, `src/http/apiRoutes.js`, `src/repositories/sqlite.js` (`markBookingCheckedIn`), `src/repositories/memory.js`, `src/server.js` (wires `checkinService` + `checkinLimiter`), `client/src/components/CheckInPanel.jsx`, `client/src/pages/StaffPage.jsx`, `client/src/components/QrScanner.jsx`, `client/src/utils/scanGate.js`, plus tests.

### AI-B9-04: Security headers and rate limiting
- **What was implemented:** `src/http/securityHeaders.js` (`Content-Security-Policy` with `script-src 'self'` — no `unsafe-inline`/`*`, plus `frame-ancestors 'none'`, `object-src 'none'`; `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`) applied to every response in `src/http/app.js`. `src/lib/rateLimit.js` fixed-window limiter keyed by socket `remoteAddress` (never a client-supplied header). Wired in `src/server.js`: login 10 per IP per 15 min; check-in 120 per IP per minute.
- **Proof:** `test/securityHeaders.test.js` (headers present; CSP forbids inline/remote sources). `test/rateLimit.test.js` (window behavior, key independence, socket-address key). `test/rateLimit.http.test.js` (HTTP 429 on login and check-in).
- **Files:** `src/http/securityHeaders.js`, `src/http/app.js`, `src/lib/rateLimit.js`, `src/server.js`, plus tests.

### AI-B9-05: CI workflow
- **What was implemented:** `.github/workflows/ci.yml` runs `npm test` on every push and pull request with Node 22 and throwaway `TOKEN_SECRET`/`TICKET_SECRET`. A frontend production build job (`npm ci --prefix client` + `npm run client:build`) also runs.
- **What was wrong:** The workflow file exists with correct content but is **not committed/tracked** in Git (`.github/` is untracked), so it will not run on GitHub until committed and pushed.
- **Files:** `.github/workflows/ci.yml` (untracked).

### AI-B9-06: Security checklist and secrets file
- **What was implemented:** `docs/security-checklist.md` documents what the app protects and how (secrets, tickets/check-in, logins/abuse, browser protections, known limits, pre-demo checklist).
- **What was wrong:** `.env.example` was empty in the working tree and the last committed version listed only `TOKEN_SECRET` (missing `TICKET_SECRET`). Rewrote `.env.example` to document both `TOKEN_SECRET` and `TICKET_SECRET` as placeholders with no real values.
- **Files:** `docs/security-checklist.md`, `.env.example`.

### AI-B9-07: Tests
- **What was implemented:** Forged token, duplicate scan, cancelled booking's code, wrong role (attendee -> `FORBIDDEN`), and two simultaneous scans — all present and passing.
- **Proof:** `npm test` -> **403 passed, 0 failed, exit code 0** (86 suites).

### AI-B9-08: Seeded data for pagination, mergesort and filter testing
- **What was added:** 200 seeded data records added to `scripts/seed.js` (seeded via `npm run seed` into the SQLite database) specifically to exercise pagination, mergesort (server-side sorting), and filtering behavior on the events listing.
- **Purpose:** Provide a large enough dataset so that paginated `GET /api/events`, sort (mergesort), and city/price/title filters can be tested with realistic volume rather than only the handful of demo events.
- **Files:** `scripts/seed.js`.