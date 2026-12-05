# Build 7: Login, roles and a connected app

*Week 10 of the course. Starts from the finished state of Build 6.*

**You deliver:** signup and login with safely stored passwords and signed HS256 tokens, three roles (attendee, organizer, staff), checks that people only see their own data, and a React + Vite frontend talking to the real API through bearer-token authentication. New pages: login, my tickets, organizer dashboard, staff dashboard.

**You practise:** `fetch`, loading and error states, authentication versus authorization, password hashing with scrypt, signed JWT tokens, server-side ownership enforcement, role-based access control.

**Done when**
- You can sign up as an organizer, publish an event, then sign up as an attendee, book and pay, all in the browser.
- One attendee cannot read another attendee's booking, and one organizer cannot edit another organizer's event.
- Staff can view all bookings across the system; organizers can only manage their own events.
- `npm test` includes login, bad-token, wrong-role, and ownership tests.
- The React frontend builds cleanly and communicates with the backend API.

## User stories in this build

S02 to S04 get organizer screens, with the criteria from Build 2.

### S01: As a visitor, I want to sign up and log in, so that my bookings are private

- **Given** a new email and a password of at least 8 characters
  **When** a visitor signs up
  **Then** an account is created with the chosen role, the password is stored only as a scrypt hash with a random salt, and a signed HS256 token is returned.
- **Given** an email that is already registered
  **When** someone signs up with it
  **Then** the request is rejected with `EMAIL_TAKEN`.
- **Given** correct credentials
  **When** the user logs in
  **Then** a signed token is returned.
- **Given** a wrong password or an unknown email
  **When** someone logs in
  **Then** the request is rejected with `INVALID_CREDENTIALS`, and the message is the same for both cases.
- **Given** a missing, edited or expired token
  **When** any protected request is made
  **Then** it is rejected with `UNAUTHENTICATED` and the frontend redirects to `/login`.

### S13: As an attendee, I want to see only my own bookings, so that my data is private

- **Given** attendee A has a booking
  **When** attendee B asks for it
  **Then** the request is rejected with `NOT_FOUND` (does not reveal the booking exists).
- **Given** an attendee
  **When** they ask for the list of bookings
  **Then** only their own bookings are returned, with real-time countdown for pending bookings.
- **Given** organizer A's event
  **When** organizer B tries to edit it
  **Then** the request is rejected with `FORBIDDEN`.
- **Given** an attendee account
  **When** it tries to create an event
  **Then** the request is rejected with `FORBIDDEN`.

### S02: As an organizer, I want to create an event with title, city, venue and date, so that people can find it

Criteria: see [Build 2](build-2.md). They must now also pass on the screen.

### S03: As an organizer, I want to add ticket tiers with a price and capacity, so that I can sell different kinds of ticket

Criteria: see [Build 2](build-2.md). They must now also pass on the screen.

### S04: As an organizer, I want to publish and unpublish an event, so that I control when it goes public

Criteria: see [Build 2](build-2.md). They must now also pass on the screen.

## AI prompt
The Build 7 master prompt specified ten phases. Phases 1-7 were implemented:

1. Password security (`src/lib/password.js`) — scrypt hashing, random salt, timing-safe comparison
2. Signed authentication tokens (`src/lib/token.js`) — HS256 JWT, expiry, algorithm pinning
3. Authentication service and API (`src/services/authService.js`, `src/http/authRoutes.js`)
4. Authentication and authorization guards (`src/http/guards.js`) — requireUser, requireRole
5. Database and persistence — organizer_id on events, users table, versioned migrations
6. Frontend to real API — React + Vite, api.js with bearer token, AuthContext
7. New frontend pages — LoginPage, TicketsPage, OrganizerPage, StaffPage
Phases 8-10: Automated testing, end-to-end verification, documentation and delivery.

Rules: never store, log or return a password; the role is checked on the
server, never only in the page. When you are done, list every file you changed
and any rule from this prompt that you were unsure about.

## Definition of done

The Definition of done in [user-stories.md](user-stories.md) applies to every story in this build.

[All milestones](milestones.md) · [Build 6](build-6.md) · [Build 8](build-8.md)