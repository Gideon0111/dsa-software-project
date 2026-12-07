import TicketQr from "../components/TicketQr.jsx";
import { useState, useEffect } from "react";
import {
  listBookings,
  cancelBooking,
  getCancellationQuote,
  ApiError,
} from "../services/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { formatCurrency } from "../utils/formatCurrency.js";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";


const HOLD_MINUTES = 10;
const HOLD_MS = HOLD_MINUTES * 60 * 1000;

export default function TicketsPage({ navigate }) {
  const { isAuthenticated } = useAuth();
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const [cancelling, setCancelling] = useState(new Set());

  useEffect(() => {
    loadBookings();
  }, []);

  // Re-render every second so pending-booking countdowns stay live.
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  async function loadBookings() {
    setLoading(true);
    setError(null);
    try {
      const response = await listBookings();
      setBookings(response.bookings || []);
    } catch (err) {
      setError(err.message || "Unable to load your bookings. Try again.");
    } finally {
      setLoading(false);
    }
  }

  // Restores the checkout session the event page would normally create, so the
  // checkout page can take payment for this pending booking (for example one
  // created by accepting a waitlist offer).
  function completeBooking(booking) {
    const quantity = booking.quantity || 1;
    sessionStorage.setItem(
      "pendingCheckout",
      JSON.stringify({
        reference: booking.reference,
        eventTitle: booking.eventTitle,
        tierName: booking.tierName ?? "",
        quantity,
        totalCents: booking.totalCents,
        tierPriceCents: Math.round(booking.totalCents / quantity),
        expiresAt: booking.expiresAt ? Date.parse(booking.expiresAt) : Date.now() + 10 * 60 * 1000,
      }),
    );
    navigate("/checkout");
  }

  async function handleCancel(reference) {
    // Prevent duplicate submissions for the same booking.
    if (cancelling.has(reference)) return;
    setCancelling((prev) => new Set(prev).add(reference));

    try {
      // Fetch the read-only cancellation quote from the backend.
      // The backend independently enforces the refund policy and ownership.
      const quote = await getCancellationQuote(reference);
      const amountCents = quote.refundAmountCents;
      const totalCents = quote.totalCents;
      const percentage = quote.percentage;

      if (!quote.canCancel) {
        setError(quote.reason || "This booking cannot be cancelled.");
        return;
      }

      if (quote.status === "pending") {
        // Unpaid hold: nothing was charged, so nothing is refunded.
        if (!window.confirm("Release your held seat? You have not paid, so nothing is charged or refunded.")) return;
      } else if (amountCents === totalCents) {
        if (!window.confirm(`You will receive a 100% refund (${formatCurrency(totalCents)}). Cancel this booking?`)) return;
      } else if (amountCents > 0) {
        if (!window.confirm(`You will receive a ${percentage}% refund (${formatCurrency(amountCents)} of ${formatCurrency(totalCents)}). Cancel this booking?`)) return;
      } else {
        if (!window.confirm("No refund is available for cancellation less than 2 days before the event. Cancel this booking anyway?")) return;
      }

      try {
        await cancelBooking(reference);
        await loadBookings();
      } catch (err) {
        setError(err.message || "Unable to cancel booking. Try again.");
      }
    } catch (err) {
      setError(err.message || "Unable to calculate refund. Try again.");
    } finally {
      setCancelling((prev) => { const next = new Set(prev); next.delete(reference); return next; });
    }
  }

  function timeLeft(createdAt, expiresAt) {
    const holdUntil = expiresAt ? new Date(expiresAt).getTime() : new Date(createdAt).getTime() + HOLD_MS;
    const remaining = Math.max(0, Math.ceil((holdUntil - Date.now()) / 1000));
    const m = Math.floor(remaining / 60);
    const s = remaining % 60;
    return { remaining, m, s };
  }

  if (!isAuthenticated) {
    return (
      <div className="state error">
        Please <a href="#" onClick={(e) => { e.preventDefault(); navigate("/login"); }}>log in</a> to view your tickets.
      </div>
    );
  }

  if (loading) return <Loading message="Loading your tickets…" />;
  if (error) return <ErrorMessage message={error} />;

  if (bookings.length === 0) {
    return (
      <div className="state">
        <h2>No bookings yet</h2>
        <p>You haven't booked any tickets. Browse events and book your first ticket.</p>
        <button className="primary" onClick={() => navigate("/")}>
          Browse Events
        </button>
      </div>
    );
  }

  return (
    <div className="tickets-page">
      <h2>My Tickets</h2>

      <table className="tickets-table">
        <thead>
          <tr>
            <th>Event</th>
            <th>Date &amp; Venue</th>
            <th>Ticket</th>
            <th>Qty</th>
            <th>Total</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {bookings.map((booking) => {
            const isPending = booking.status === "pending";
            const { remaining, m, s } = isPending ? timeLeft(booking.createdAt, booking.expiresAt) : { remaining: 0, m: 0, s: 0 };
            const expired = isPending && remaining === 0;
            return (
              <tr key={booking.reference}>
                <td>{booking.eventTitle}</td>
                <td>
                  {new Date(booking.eventStartsAt).toLocaleDateString(undefined, {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}
                  <br />
                  {booking.eventVenue}
                </td>
                <td>{booking.customerName}</td>
                <td>{booking.quantity}</td>
                <td>{formatCurrency(booking.totalCents)}</td>
                <td>
                  {expired && <span className="status-badge status-expired">Expired</span>}
                  {!expired && (
                    <span className={`status-badge status-${booking.status}`}>
                      {booking.status.charAt(0).toUpperCase() + booking.status.slice(1)}
                    </span>
                  )}
                </td>
                <td>
                  {expired && <span className="timer-expired">Seat released</span>}
                  {!expired && isPending && (
                    <>
                      <div className="timer-held">
                        Seat held: {m}:{String(s).padStart(2, "0")}
                      </div>
                      <button
                        type="button"
                        className="primary"
                        style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem" }}
                        onClick={() => completeBooking(booking)}
                      >
                        Complete Booking
                      </button>
                      <button
                        type="button"
                        className="danger"
                        style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem", marginLeft: "0.25rem" }}
                        disabled={cancelling.has(booking.reference)}
                        onClick={() => handleCancel(booking.reference)}
                      >
                        {cancelling.has(booking.reference) ? "Cancelling…" : "Cancel"}
                      </button>
                    </>
                  )}
                  {!isPending && booking.status === "paid" && <TicketQr reference={booking.reference} />}
                  {!isPending && booking.status === "paid" && (
                    <button
                      type="button"
                      className="danger"
                      style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem" }}
                      disabled={cancelling.has(booking.reference)}
                      onClick={() => handleCancel(booking.reference)}
                    >
                      {cancelling.has(booking.reference) ? "Cancelling…" : "Cancel"}
                    </button>
                  )}
                  {!isPending && booking.status !== "paid" && (
                    <button
                      type="button"
                      className="danger"
                      style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem" }}
                      disabled
                    >
                      {booking.status}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
