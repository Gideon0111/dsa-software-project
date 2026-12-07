# Security checklist

What the app protects, how, and what to check before a demo.

## Secrets

| Secret | Purpose | Where it lives | Rule |
|---|---|---|---|
| `TOKEN_SECRET` | signs login tokens | `.env` only | at least 16 characters; the server refuses to start without it |
| `TICKET_SECRET` | signs ticket QR codes | `.env` only | at least 16 characters, different from `TOKEN_SECRET` |

- Neither secret has a default in production code. Tests use their own throwaway values.
- `.env` is git-ignored. `.env.example` holds placeholders only.
- CI uses throwaway values set in `.github/workflows/ci.yml`. They protect nothing.
- If a secret is ever pushed to GitHub, rotate it. Deleting the commit is not enough.

## Tickets and check-in

- Each paid booking has a QR code containing a signed token: `reference + issued-at`, signed with HMAC-SHA256.
- The payload holds no name, email or other personal data.
- Forged, edited or wrongly signed codes are rejected as `INVALID_TICKET`. Signatures are compared in constant time.
- A code for another event is rejected as `WRONG_EVENT`.
- A cancelled, refunded or unpaid booking is rejected as `TICKET_NOT_VALID`.
- A second scan is rejected as `DUPLICATE_SCAN` and shows the first scan's time.
- Check-in is one conditional `UPDATE` (`paid` to `checked_in`). Two simultaneous scans cannot both be admitted.
- Only staff can scan. Attendees get `FORBIDDEN`.

## Logins and abuse

- Login attempts: 10 per IP per 15 minutes, then `RATE_LIMITED`.
- Check-in attempts: 120 per IP per minute, then `RATE_LIMITED`.
- Rate limits use the socket address, not a header a client can set. They are held in memory, so they reset on restart.
- Passwords are hashed (see `src/lib/password.js`). Login tokens expire after 7 days.

## Browser protections

- Content-Security-Policy: scripts and styles only from this origin. No inline scripts. `frame-ancestors 'none'`.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`.
- Error details are never sent to the browser.

## Known limits (be honest about these in the demo)

- Rate limits are per process. Running several servers needs a shared store.
- Check-in does not stop a refund that is in progress at the same moment (refunds call the gateway before the database update).
- The QR code is a token, not a secret. Anyone who photographs it can admit once. Duplicate scans are stopped, but a screenshot forwarded before the holder arrives can still be used first.
- Camera scanning is not included. Staff paste or type the code.

## Before each demo

- [ ] `npm test` passes locally.
- [ ] CI is green on the latest push.
- [ ] `.env` contains both secrets, and they are different.
- [ ] `git status` shows no `.env` or `data/` files.
- [ ] A forged code is rejected and a second scan is rejected, on screen.
