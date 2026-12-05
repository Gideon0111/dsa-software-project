import { useState, useEffect } from "react";

import { getEvent, createBooking, ApiError } from "../services/api.js";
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
                        <span className="tier-soldout">Sold out</span>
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