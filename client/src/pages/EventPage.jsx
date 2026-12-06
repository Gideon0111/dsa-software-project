import { useState, useEffect } from "react";

import { getEvent, createBooking, joinWaitlist, listMyWaitlistOffers, acceptWaitlistOffer, declineWaitlistOffer, ApiError } from "../services/api.js";
import { formatCurrency } from "../utils/formatCurrency.js";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";
import { useAuth } from "../context/AuthContext.jsx";


export default function EventPage({ eventId, navigate }) {
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [bookError, setBookError] = useState(null);
  const { user, isAuthenticated } = useAuth();
  const isAttendee = user?.role === "attendee";

  const [attendeeName, setAttendeeName] = useState("");
  const [selectedTier, setSelectedTier] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [waitlistLoading, setWaitlistLoading] = useState(false);
  const [waitlistError, setWaitlistError] = useState(null);
  const [waitlistSuccess, setWaitlistSuccess] = useState(null);

  useEffect(() => {
    loadEvent();
  }, [eventId]);

  // Reset quantity when the user switches to a different tier.
  useEffect(() => {
    setQuantity(1);
  }, [selectedTier]);

  async function loadEvent() {
    setLoading(true);
    setError(null);
    try {
      const response = await getEvent(eventId);
      setEvent(response.event);
    } catch (err) {
      if (err instanceof ApiError && err.code === "NOT_FOUND") {
        setError("Event not found.");
      } else {
        setError(err.message || "Unable to load event.");
      }
    } finally {
      setLoading(false);
    }
  }

  if (loading) return <Loading message="Loading event…" />;
  if (error) return <ErrorMessage message={error} />;
  if (!event) return <div className="state">Event not found.</div>;

  return (
    <div className="event-page">
      <a href="#" className="back-link" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
        ← Back to events
      </a>

      <section className="detail-header">
        <h1>{event.title}</h1>
        <div className="detail-meta">
          <span>{event.city}</span>
          <span className="divider" aria-hidden="true">·</span>
          <time>{new Date(event.startsAt).toLocaleString(undefined, {
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}</time>
          <span className="divider" aria-hidden="true">·</span>
          <span>{event.venue}</span>
        </div>
        <p className="description">{event.description || "No description available."}</p>
      </section>

      <section className="tiers-section" aria-label="Ticket tiers">
        <h2>Select Tickets</h2>

        {isAttendee && (
          <>
            <div className="field" style={{ maxWidth: "340px", marginBottom: "1rem" }}>
              <label htmlFor="attendeeName">Attendee name</label>
              <input
                id="attendeeName"
                type="text"
                required
                placeholder="Your full name"
                value={attendeeName}
                onChange={(e) => setAttendeeName(e.target.value)}
              />
            </div>

            <div className="tier-list">
              {event.tiers.map((tier) => {
                const available = tier.capacity - tier.sold;
                const soldOut = available <= 0;
                const isSelected = selectedTier === tier.id;

                return (
                  <article key={tier.id} className="tier-card">
                    <div className="tier-info">
                      <h3>{tier.name}</h3>
                      <p>{formatCurrency(tier.priceCents)} per ticket</p>
                    </div>
                    <div className="tier-meta">
                      <div>{`Seats left: ${available}`}</div>
                    </div>
                    <div className="tier-actions">
                      {soldOut ? (
                        <>
                          <span className="tier-soldout">Sold out</span>
                          {isAuthenticated && (
                            <button
                              type="button"
                              className="secondary"
                              style={{ marginLeft: "0.5rem" }}
                              disabled={waitlistLoading}
                              onClick={async () => {
                                setWaitlistError(null);
                                setWaitlistSuccess(null);

                                if (!attendeeName || attendeeName.trim() === "") {
                                  setWaitlistError("Please enter your name before joining the waitlist.");
                                  return;
                                }

                                const qty = 1;
                                if (!Number.isInteger(qty) || qty < 1 || qty > 10) {
                                  setWaitlistError("Invalid quantity.");
                                  return;
                                }

                                setWaitlistLoading(true);
                                try {
                                  await joinWaitlist(tier.id, attendeeName.trim(), qty);
                                  setWaitlistSuccess("Joined the waitlist for " + tier.name + ". You will be offered a seat if one becomes available.");
                                  setSelectedTier(null);
                                } catch (err) {
                                  if (err instanceof ApiError) {
                                    if (err.code === "NOT_SOLD_OUT") {
                                      setWaitlistError("This tier still has seats available — book directly instead.");
                                    } else if (err.code === "ALREADY_ON_WAITLIST") {
                                      setWaitlistError("You are already on the waitlist for this tier.");
                                    } else if (err.code === "UNAUTHENTICATED") {
                                      setWaitlistError("Please log in to join the waitlist.");
                                    } else {
                                      setWaitlistError(err.message || "Unable to join the waitlist. Try again.");
                                    }
                                  } else {
                                    setWaitlistError(err.message || "Unable to join the waitlist. Try again.");
                                  }
                                } finally {
                                  setWaitlistLoading(false);
                                }
                              }}
                            >
                              {waitlistLoading ? "Joining…" : "Join waitlist"}
                            </button>
                            )}
                          </>
                        ) : (
                        <div className="quantity-group">
                          <label htmlFor={`qty-${tier.id}`}>Quantity</label>
                          <input
                            id={`qty-${tier.id}`}
                            type="number"
                            min="1"
                            max={Math.min(10, available)}
                            value={isSelected ? quantity : 1}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (isSelected) setQuantity(Math.min(Math.max(v, 1), available));
                            }}
                          />
                          <button
                            type="button"
                            className="primary"
                            disabled={!isAuthenticated}
                            onClick={() => {
                              setSelectedTier(tier.id);
                              setQuantity(1);
                            }}
                          >
                            {isSelected ? "Selected" : "Book"}
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {bookError && <div className="message error">{bookError}</div>}
            {waitlistError && <div className="message error">{waitlistError}</div>}
            {waitlistSuccess && <div className="message success">{waitlistSuccess}</div>}
            {isAuthenticated && <WaitlistOffers user={user} />}
          </>
        )}
      </section>

      {isAttendee && selectedTier && !soldOut(selectedTier) && isAuthenticated && (
        <div className="booking-actions">
          <button
            type="button"
            className="primary"
            onClick={handleBook}
            disabled={!isAuthenticated}
          >
            Book {quantity} ticket{quantity > 1 ? "s" : ""}
          </button>
        </div>
      )}

      {!isAuthenticated && isAttendee && (
        <div className="state error">
          Please log in to book tickets.
        </div>
      )}
    </div>
  );

  function soldOut(tierId) {
    const tier = event.tiers.find((t) => t.id === tierId);
    return tier ? tier.capacity - tier.sold <= 0 : true;
  }

  async function handleBook() {
    if (!attendeeName) {
      setBookError("Please enter your name before booking.");
      return;
    }
    const tier = event.tiers.find((t) => t.id === selectedTier);
    const available = tier.capacity - tier.sold;
    let qty = quantity;
    if (!Number.isInteger(qty) || qty < 1) qty = 1;
    if (qty > 10) qty = 10;
    if (qty > available) qty = available;

    setBookError(null);

    try {
      const response = await createBooking({
        tierId: selectedTier,
        quantity: qty,
        customerName: attendeeName,
      });

      sessionStorage.setItem(
        "pendingCheckout",
        JSON.stringify({
          reference: response.booking.reference,
          eventTitle: event.title,
          tierName: tier.name,
          quantity: response.booking.quantity,
          totalCents: response.booking.totalCents,
          tierPriceCents: tier.priceCents,
          expiresAt: Date.now() + 10 * 60 * 1000,
        })
      );
      navigate("/checkout");
    } catch (err) {
      setBookError(err.message || "Unable to create booking. Try again.");
    }
  }
}
// WaitlistOffers component for displaying active waitlist offers
function WaitlistOffers({ user }) {
  const [offers, setOffers] = useState([])
  const [loading, setLoading] = useState(true)
  const [offerError, setOfferError] = useState(null)
  const [accepting, setAccepting] = useState(new Set())
  const [declining, setDeclining] = useState(new Set())
  // Each offer has its own name field: the person accepting enters their own name.
  const [names, setNames] = useState({})
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    loadOffers()
  }, [user?.id])

  // Keep the offer countdown current while the component is visible.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  async function loadOffers() {
    setLoading(true)
    setOfferError(null)
    try {
      const response = await listMyWaitlistOffers()
      setOffers(response.offers || [])
    } catch (err) {
      setOfferError(err.message || "Unable to load waitlist offers.")
    } finally {
      setLoading(false)
    }
  }

  function markBusy(setter, offerId, busy) {
    setter((prev) => {
      const next = new Set(prev)
      if (busy) next.add(offerId)
      else next.delete(offerId)
      return next
    })
  }

  async function handleAccept(offerId) {
    const customerName = (names[offerId] || "").trim()
    if (!customerName) {
      setOfferError("Enter the name the ticket should be issued to before accepting.")
      return
    }
    if (accepting.has(offerId)) return
    markBusy(setAccepting, offerId, true)
    try {
      await acceptWaitlistOffer(offerId, customerName)
      setOfferError(null)
      await loadOffers()
    } catch (err) {
      setOfferError(err.message || "Unable to accept offer. Try again.")
    } finally {
      markBusy(setAccepting, offerId, false)
    }
  }

  async function handleDecline(offerId) {
    if (declining.has(offerId)) return
    if (!window.confirm("Decline this seat? It will pass to the next person on the waitlist.")) return
    markBusy(setDeclining, offerId, true)
    try {
      await declineWaitlistOffer(offerId)
      setOfferError(null)
      await loadOffers()
    } catch (err) {
      setOfferError(err.message || "Unable to decline offer. Try again.")
    } finally {
      markBusy(setDeclining, offerId, false)
    }
  }

  if (loading) return <div>Loading waitlist offers…</div>
  if (offerError) return <div className="message error">{offerError}</div>

  const activeOffers = offers.filter((o) => o.status === "offered" && new Date(o.expiresAt).getTime() > now)
  if (activeOffers.length === 0) return null

  return (
    <div className="waitlist-section" style={{ marginTop: "1rem", paddingTop: "1rem", borderTop: "1px solid #e2e8f0" }}>
      <h4>Your waitlist offers</h4>
      {activeOffers.map((offer) => {
        const ms = new Date(offer.expiresAt).getTime() - now
        const mins = Math.ceil(ms / 60000)
        const name = names[offer.id] || ""

        return (
          <div key={offer.id} style={{ marginBottom: "0.75rem" }}>
            <span>Offer for {offer.quantity} ticket{offer.quantity > 1 ? "s" : ""}</span>
            <span style={{ marginLeft: "1rem", fontSize: "0.85rem" }}>{mins} minute{mins === 1 ? "" : "s"} remaining</span>
            <div style={{ marginTop: "0.5rem", display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
              <label htmlFor={`offer-name-${offer.id}`} style={{ fontSize: "0.85rem" }}>Name on ticket</label>
              <input
                id={`offer-name-${offer.id}`}
                type="text"
                value={name}
                placeholder="Full name for this ticket"
                maxLength={120}
                onChange={(e) => setNames((prev) => ({ ...prev, [offer.id]: e.target.value }))}
              />
              <button
                type="button"
                className="primary"
                disabled={accepting.has(offer.id) || name.trim() === ""}
                onClick={() => handleAccept(offer.id)}
              >
                {accepting.has(offer.id) ? "Accepting…" : "Accept"}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={declining.has(offer.id)}
                onClick={() => handleDecline(offer.id)}
              >
                {declining.has(offer.id) ? "Declining…" : "Decline"}
              </button>
            </div>
          </div>
        )
      })}
      <small>Offers are held for 10 minutes. If you decline or the time runs out, the seat passes to the next person in line.</small>
    </div>
  )
}
